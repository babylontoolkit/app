/**
 * Deleting an account deletes the account (SPEC §4.5.1).
 *
 * Two halves, because this path fails in two unrelated ways:
 *
 * 1. **The decision** — pure and exhaustive. It is the only thing standing between a stray click and
 *    an irreversible purge, so it is tested the way `auto-repair` and `restore-target` are: every
 *    input, including the ones a caller "could not" send.
 * 2. **The execution** — a property, not a call list. After a deletion, storage holds nothing
 *    belonging to that user. Asserting "we called `deleteMessages`" would pass forever the day a new
 *    kind of byte is added and nobody reaps it, which is exactly how the orphaned `messages/` payload
 *    that `delete-leaves-nothing.spec.ts` exists for got in.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsObjectStore } from '~/lib/.server/storage/store';
import { setObjectStore } from '~/lib/.server/storage';
import { FsChatIndex, setChatIndex } from '~/lib/.server/projects/chat-index';
import { FsProjectStore, setProjectStore } from '~/lib/.server/projects/store';
import { buildObjectKey, buildPrefix } from '~/lib/.server/share/publish';
import { FsPublishedGameStore, setPublishedGameStore } from '~/lib/.server/share/published-games';
import { FsGitTokenStore, setGitTokenStore } from '~/lib/.server/git/token-store';
import { FsPaymentsStore, setPaymentsStore } from '~/lib/.server/payments/store';
import { decideAccountDeletion, deleteAccount } from './delete-account';
import type { AuthUser } from '~/lib/.server/supabase/auth';

const USER: AuthUser = {
  id: 'user-1',
  email: 'Builder@Example.com',
  emailVerified: true,
  displayName: 'Builder',
  isAdmin: false,
  isLocal: false,
};

/** As in `delete-leaves-nothing.spec.ts`: unmocked, this drags the CodeSandbox SDK into the test. */
vi.mock('~/lib/.server/sandbox/service', () => ({
  deleteSandbox: vi.fn(async () => undefined),
}));

describe('decideAccountDeletion — the wall in front of an irreversible purge', () => {
  const base = { email: 'builder@example.com', accountsEnabled: true };

  it('accepts the exact email', () => {
    expect(decideAccountDeletion({ ...base, confirmation: 'builder@example.com' })).toEqual({ ok: true });
  });

  /*
   * An address pasted from a password manager arrives with a trailing space or a capital letter. It is
   * not a different person, and refusing it teaches the user to retype rather than to reconsider.
   */
  it('accepts it case-insensitively and ignores surrounding whitespace', () => {
    expect(decideAccountDeletion({ ...base, confirmation: '  BUILDER@Example.com  ' })).toEqual({ ok: true });
  });

  it('refuses a different address', () => {
    const decision = decideAccountDeletion({ ...base, confirmation: 'someone@else.com' });

    expect(decision.ok).toBe(false);
    expect(decision).toMatchObject({ status: 400 });
  });

  /*
   * The dangerous near-miss: an empty confirmation against an empty session email would compare equal
   * under a naive `typed === actual`, and delete an account nobody named.
   */
  it('refuses when we cannot tell which account this is, even against an empty confirmation', () => {
    expect(decideAccountDeletion({ email: '', accountsEnabled: true, confirmation: '' }).ok).toBe(false);
    expect(decideAccountDeletion({ email: '', accountsEnabled: true, confirmation: '   ' }).ok).toBe(false);
  });

  it.each([undefined, null, '', '   ', 42, {}, [], true])('refuses the non-answer %p', (confirmation) => {
    expect(decideAccountDeletion({ ...base, confirmation }).ok).toBe(false);
  });

  /*
   * Local mode has no accounts (§4.5) — there is nothing to delete, and the alternative reading
   * ("delete the local developer") would wipe the operator's own workspace on a typed email.
   */
  it('refuses in local mode, whatever was typed', () => {
    const decision = decideAccountDeletion({
      email: 'local@localhost',
      accountsEnabled: false,
      confirmation: 'local@localhost',
    });

    expect(decision.ok).toBe(false);
    expect(decision).toMatchObject({ status: 503 });
  });

  it('never throws, for any input', () => {
    const inputs: unknown[] = [undefined, null, 0, '', 'x', {}, [], Symbol('s')];

    for (const confirmation of inputs) {
      for (const email of ['builder@example.com', '', undefined as unknown as string]) {
        for (const accountsEnabled of [true, false]) {
          expect(() => decideAccountDeletion({ confirmation, email, accountsEnabled })).not.toThrow();
        }
      }
    }
  });
});

describe('deleteAccount — the property: nothing of theirs is left', () => {
  let tmp: string;
  let objects: FsObjectStore;
  let projects: FsProjectStore;
  let tokens: FsGitTokenStore;
  let games: FsPublishedGameStore;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'account-delete-'));
    objects = new FsObjectStore(path.join(tmp, 'objects'));
    projects = new FsProjectStore(path.join(tmp, 'projects'));

    /*
     * 🔴 TWO arguments, and the first is the CONTEXT, not the root.
     *
     * `FsGitTokenStore(context, root?)` falls back to `platformDataDir()/git-tokens` when `root` is
     * absent — so `new FsGitTokenStore(path.join(tmp, 'tokens'))` passed a filesystem path as the
     * `context` and left the root undefined, writing this test's fixture rows into the DEVELOPER'S
     * REAL `.data/git-tokens/` on every run. It typechecked because `context` is `unknown`, and the
     * comment four lines below already named the hazard it was walking into.
     *
     * Same shape as `toSandboxStoreKey`: a parameter whose NAME states a contract, and a call site
     * that does not satisfy it. Nothing but reading the signature catches this one.
     */
    tokens = new FsGitTokenStore({}, path.join(tmp, 'tokens'));

    games = new FsPublishedGameStore(path.join(tmp, 'games'));

    // All of them, or this writes into the developer's real `.data/` — the stores fall back to it.
    setObjectStore(objects);
    setChatIndex(new FsChatIndex(path.join(tmp, 'index')));
    setProjectStore(projects);
    setGitTokenStore(tokens);
    setPublishedGameStore(games);
    setPaymentsStore(new FsPaymentsStore(path.join(tmp, 'payments')));
  });

  afterEach(async () => {
    setObjectStore(undefined);
    setChatIndex(undefined);
    setProjectStore(undefined);
    setGitTokenStore(null);
    setPublishedGameStore(undefined);
    setPaymentsStore(undefined);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  /** Everything the platform may hold for one project, including what an older version stored. */
  const keysOf = (projectId: string) => [
    `media/tasks/${projectId}/one.json`,
    `messages/${projectId}/${crypto.randomUUID()}.json`,
    `seeds/${projectId}.json`,
    `working/${projectId}.json`,
  ];

  const keysNaming = async (text: string) => (await objects.list('')).filter(({ key }) => key.includes(text));

  const givenAFullProject = async (userId = USER.id) => {
    const project = await projects.create({ userId, templateId: 'racing' });

    for (const key of keysOf(project.id)) {
      await objects.put(key, new TextEncoder().encode('{}'));
    }

    return project;
  };

  /*
   * A user with ONE project cannot tell "reaps every project" from "reaps the first". The account-scale
   * version of the many-chats argument in `delete-leaves-nothing.spec.ts`.
   */
  it('reaps every project, not merely the first', async () => {
    const a = await givenAFullProject();
    const b = await givenAFullProject();
    const c = await givenAFullProject();

    const result = await deleteAccount(USER, {});

    expect(result.projectsDeleted).toBe(3);
    expect(await projects.listByUser(USER.id)).toEqual([]);

    for (const project of [a, b, c]) {
      expect(await keysNaming(project.id)).toEqual([]);
    }
  });

  // Nothing else names that folder once the identity is gone, and other folders sit right beside it.
  it('deletes the reference pictures an older version kept, and nothing beside them', async () => {
    for (const key of [`assets/${USER.id}/kart.png`, 'assets/someone-else/ship.png', 'assets/shared/index.json']) {
      await objects.put(key, new TextEncoder().encode('x'));
    }

    await deleteAccount(USER, {});

    expect((await objects.list('assets/')).map(({ key }) => key).sort()).toEqual([
      'assets/shared/index.json',
      'assets/someone-else/ship.png',
    ]);
  });

  /** A published game with two files, where a real publish puts them. */
  const givenAGame = async (shareId: string, userId = USER.id) => {
    await games.create({ shareId, userId, title: shareId, soloLaunch: false, galleryStatus: 'none', buildBytes: 4 });
    await objects.put(buildObjectKey(shareId, 'index.html'), new TextEncoder().encode('<html></html>'));
    await objects.put(buildObjectKey(shareId, 'assets/game.js'), new TextEncoder().encode('game'));
  };

  // A game belongs to the account, not to a project, so deleting the projects alone would leave it online.
  it('deletes every published game and its files, including one staff had removed', async () => {
    await givenAGame('share-one');
    await givenAGame('share-two');
    await givenAGame('share-removed');
    await games.markRemoved('share-removed');

    expect(await objects.list(buildPrefix('share-one'))).toHaveLength(2);

    await deleteAccount(USER, {});

    expect(await objects.list('builds/')).toEqual([]);
    expect(await games.listByOwner(USER.id)).toEqual([]);
  });

  /*
   * The credential is the one item here whose survival is a security problem rather than an untidiness
   * one: an encrypted OAuth token for somebody's GitHub, held by a platform they have just left.
   */
  it('deletes every git credential, on every provider', async () => {
    await tokens.put({
      userId: USER.id,
      provider: 'github',
      accessToken: 'gh-token',
      providerLogin: 'octocat',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await tokens.put({
      userId: USER.id,
      provider: 'gitlab',
      accessToken: 'gl-token',
      providerLogin: 'octocat',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await deleteAccount(USER, {});

    expect(await tokens.listByUser(USER.id)).toEqual([]);
    expect(await tokens.get(USER.id, 'github')).toBeNull();
    expect(await tokens.get(USER.id, 'gitlab')).toBeNull();
  });

  /*
   * 🔴 CONTROL, and the most important test in this file: a reaper that works by user id is one typo
   * away from working by no id at all. Deleting one account must not touch another's projects, bytes,
   * or credentials — and nothing in the assertions above would notice if it did.
   */
  it('CONTROL — touches nothing belonging to anybody else', async () => {
    await givenAFullProject();

    const theirs = await givenAFullProject('someone-else');
    await tokens.put({
      userId: 'someone-else',
      provider: 'github',
      accessToken: 'their-token',
      providerLogin: 'them',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await givenAGame('share-mine');
    await givenAGame('share-theirs', 'someone-else');

    await deleteAccount(USER, {});

    expect(await objects.list(buildPrefix('share-theirs'))).toHaveLength(2);
    expect(await games.listByOwner('someone-else')).toHaveLength(1);
    expect(await projects.listByUser('someone-else')).toHaveLength(1);
    expect(await keysNaming(theirs.id)).toHaveLength(4);
    expect(await tokens.get('someone-else', 'github')).not.toBeNull();
  });

  it('is idempotent — a retry after a partial failure completes rather than throwing', async () => {
    await givenAFullProject();

    await deleteAccount(USER, {});

    await expect(deleteAccount(USER, {})).resolves.toEqual({ projectsDeleted: 0 });
  });

  it('handles an account with nothing in it', async () => {
    await expect(deleteAccount(USER, {})).resolves.toEqual({ projectsDeleted: 0 });
  });
});
