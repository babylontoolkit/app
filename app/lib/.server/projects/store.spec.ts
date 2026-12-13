/**
 * The plain project POINTERS round-trip through BOTH store backends: `gameBackendRef` (§4.15) and
 * `sandboxId` (`spec/sandbox-codesandbox.md`).
 *
 * Each is a plain pointer, never a credential. A store backend that
 * silently drops one is the exact failure this test guards: the FS backend round-trips the whole
 * domain object, the Supabase backend maps camelCase ⇄ snake_case by hand in
 * `rowToProject`/`projectToRow`, and a missing entry in either map is a silent data loss with no
 * error and no failing build. So both directions of the Supabase mapping are asserted, not just one.
 *
 * For `sandboxId` a dropped field is worse than a lost setting: the project's VM becomes an orphan
 * that nothing can address, still running and still billing, while the next session forks a fresh
 * one over the user's workspace.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreationHandoff } from './types';
import { newCreationPlan } from '~/lib/agent/creation-plan';

/*
 * A minimal fluent stub of the Supabase query builder. Every chainable method returns `this`; the
 * terminal `.single()`/`.maybeSingle()` resolve to `{ data, error }`. `insert`/`update` capture the
 * row they were handed so the test can assert `projectToRow`'s output; the row returned from the
 * terminal is what `rowToProject` will parse, so it carries `game_backend_ref`.
 */
let captured: { insert?: Record<string, any>; update?: Record<string, any> };
let returnRow: Record<string, any>;

function makeDb() {
  const builder: any = {
    from() {
      return builder;
    },
    insert(row: Record<string, any>) {
      captured.insert = row;
      return builder;
    },
    update(row: Record<string, any>) {
      captured.update = row;
      return builder;
    },
    select() {
      return builder;
    },
    eq() {
      return builder;
    },
    single() {
      return Promise.resolve({ data: returnRow, error: null });
    },
    maybeSingle() {
      return Promise.resolve({ data: returnRow, error: null });
    },
  };

  return builder;
}

vi.mock('~/lib/.server/supabase/client', () => ({
  isSupabaseConfigured: () => true,
  createAdminClient: async () => makeDb(),
}));

// Imported after the mock is registered.
// eslint-disable-next-line @typescript-eslint/naming-convention -- destructured class constructors keep their PascalCase names
const { FsProjectStore, projectToRow, rowToProject, SupabaseProjectStore } = await import('./store');

/**
 * A project made before its content moved to the user's computer. The local store must behave like the database
 * after migration 0035: the old fields are not read, and the next write leaves them out.
 */
describe('a project file written by an older version', () => {
  const PLAN = newCreationPlan();

  const OLD_FILE = {
    id: 'prj_old',
    userId: 'user-1',
    name: 'My secret kart',
    templateId: 'racing',
    sandboxId: 'csb_1',
    provider: 'github',
    linkedRepo: 'octocat/kart',
    linkedBranch: 'main',
    lastSyncedCommitSha: 'abc',
    autoPush: true,
    shareId: 'share1234',
    shareTitle: 'Kart',
    sharedAt: '2026-01-02T00:00:00.000Z',
    galleryStatus: 'approved',
    remixSeedAt: '2026-01-02T00:00:00.000Z',
    creationHandoff: { userPrompt: 'a secret kart racer', brief: 'BRIEF', plan: PLAN },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const KEPT = {
    id: 'prj_old',
    userId: 'user-1',
    templateId: 'racing',
    platform: 'babylonjs',
    sandboxId: 'csb_1',
    creationHandoff: { plan: PLAN },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'store-spec-old-'));
    await fs.writeFile(path.join(tmp, 'prj_old.json'), JSON.stringify(OLD_FILE));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('still loads, without its name, its link, its share fields or the words of its first request', async () => {
    const store = new FsProjectStore(tmp);

    expect(await store.get('prj_old')).toEqual(KEPT);
    expect(await store.listByUser('user-1')).toEqual([KEPT]);
  });

  it('is written back without them, and a read alone changes nothing', async () => {
    const file = path.join(tmp, 'prj_old.json');
    const store = new FsProjectStore(tmp);

    await store.get('prj_old');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(OLD_FILE);

    const updated = await store.update('prj_old', { sandboxId: 'csb_2' });

    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(updated);
    expect(updated).toEqual({ ...KEPT, sandboxId: 'csb_2', updatedAt: updated.updatedAt });
  });

  it('a remix from before imports were recorded reads as an import, as migration 0035 makes it', async () => {
    await fs.writeFile(
      path.join(tmp, 'prj_remix.json'),
      JSON.stringify({ ...OLD_FILE, id: 'prj_remix', remixedFrom: 'prj_1' }),
    );

    const remix = await new FsProjectStore(tmp).get('prj_remix');

    expect(remix).toEqual({ ...KEPT, id: 'prj_remix', origin: 'import' });
  });

  /* Only this file says which game was published from it, so the game must have its own record first. */
  it('runs the given step before the file is rewritten or deleted, while the old fields are still there', async () => {
    const seen: string[] = [];
    const readShareId = async () => {
      seen.push(JSON.parse(await fs.readFile(path.join(tmp, 'prj_old.json'), 'utf8')).shareId);
    };

    await new FsProjectStore(tmp, readShareId).update('prj_old', { sandboxId: 'csb_2' });
    await fs.writeFile(path.join(tmp, 'prj_old.json'), JSON.stringify(OLD_FILE));
    await new FsProjectStore(tmp, readShareId).delete('prj_old');

    expect(seen).toEqual(['share1234', 'share1234']);
  });

  it('the database mapping names no column that migration 0035 dropped, and drops old words too', () => {
    expect(
      Object.keys(
        projectToRow({ ...OLD_FILE, platform: 'threejs', origin: 'import', gameBackendRef: 'gb' } as never),
      ).sort(),
    ).toEqual([
      'created_at',
      'creation_handoff',
      'game_backend_ref',
      'id',
      'origin',
      'platform',
      'sandbox_id',
      'template_id',
      'updated_at',
      'user_id',
    ]);

    const row = {
      id: 'prj_1',
      user_id: 'user-1',
      creation_handoff: { userPrompt: 'a secret kart', blankCanvas: true },
    };

    expect(rowToProject(row).creationHandoff).toEqual({ blankCanvas: true });
  });
});

describe('FsProjectStore round-trips gameBackendRef', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'store-spec-'));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('persists the field on create and reads it back through a fresh store instance', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({
      userId: 'user-1',
      templateId: 'racing',
      gameBackendRef: 'gb_aaa',
    });

    expect(created.gameBackendRef).toBe('gb_aaa');

    // A separate instance proves it survived the write to disk, not just the in-memory object.
    const read = await new FsProjectStore(tmp).get(created.id);
    expect(read?.gameBackendRef).toBe('gb_aaa');
  });

  it('a project created without the field reads back without it', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({ userId: 'user-1', templateId: 'racing' });

    expect(created.gameBackendRef).toBeUndefined();
    expect((await new FsProjectStore(tmp).get(created.id))?.gameBackendRef).toBeUndefined();
  });

  it('update sets, changes, and clears the field', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({ userId: 'user-1', templateId: 'racing' });

    const set = await store.update(created.id, { gameBackendRef: 'gb_bbb' });
    expect(set.gameBackendRef).toBe('gb_bbb');
    expect((await new FsProjectStore(tmp).get(created.id))?.gameBackendRef).toBe('gb_bbb');

    const changed = await store.update(created.id, { gameBackendRef: 'gb_ccc' });
    expect(changed.gameBackendRef).toBe('gb_ccc');

    const cleared = await store.update(created.id, { gameBackendRef: undefined });
    expect(cleared.gameBackendRef).toBeUndefined();
    expect((await new FsProjectStore(tmp).get(created.id))?.gameBackendRef).toBeUndefined();
  });
});

describe('SupabaseProjectStore maps gameBackendRef in both directions', () => {
  beforeEach(() => {
    captured = {};
    returnRow = {};
  });

  it('projectToRow emits game_backend_ref on create (camelCase → snake_case)', async () => {
    // rowToProject needs a well-formed row to return; the assertion is on `captured.insert`.
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    await new SupabaseProjectStore().create({
      userId: 'user-1',
      templateId: 'racing',
      gameBackendRef: 'gb_ddd',
    });

    expect(captured.insert).toHaveProperty('game_backend_ref', 'gb_ddd');
  });

  it('rowToProject maps game_backend_ref back to gameBackendRef (snake_case → camelCase)', async () => {
    returnRow = {
      id: 'prj_1',
      user_id: 'user-1',
      game_backend_ref: 'gb_eee',
      created_at: 'now',
      updated_at: 'now',
    };

    const project = await new SupabaseProjectStore().get('prj_1');
    expect(project?.gameBackendRef).toBe('gb_eee');
  });

  it('a row without the column reads back with the field undefined', async () => {
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    const project = await new SupabaseProjectStore().get('prj_1');
    expect(project?.gameBackendRef).toBeUndefined();
  });

  it('update writes the column through projectToRow, and clearing it emits null', async () => {
    returnRow = {
      id: 'prj_1',
      user_id: 'user-1',
      game_backend_ref: 'gb_fff',
      created_at: 'now',
      updated_at: 'now',
    };

    await new SupabaseProjectStore().update('prj_1', { gameBackendRef: 'gb_fff' });
    expect(captured.update).toHaveProperty('game_backend_ref', 'gb_fff');

    // Clearing: `projectToRow` maps an explicit `undefined` to `null` so the DB column is nulled.
    await new SupabaseProjectStore().update('prj_1', { gameBackendRef: undefined });
    expect(captured.update).toHaveProperty('game_backend_ref', null);
  });
});

describe('FsProjectStore round-trips sandboxId', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'store-spec-sandbox-'));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('survives create → update → get through a fresh store instance', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({ userId: 'user-1', templateId: 'racing' });

    // A brand-new project has no VM yet, and `undefined` is the correct reading of that.
    expect(created.sandboxId).toBeUndefined();

    const recorded = await store.update(created.id, { sandboxId: 'csb_abc123' });
    expect(recorded.sandboxId).toBe('csb_abc123');

    // A separate instance proves it survived the write to disk, not just the in-memory object.
    expect((await new FsProjectStore(tmp).get(created.id))?.sandboxId).toBe('csb_abc123');
  });

  it('is set at create time when a VM is known up front', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({
      userId: 'user-1',
      templateId: 'racing',
      sandboxId: 'csb_seed',
    });

    expect((await new FsProjectStore(tmp).get(created.id))?.sandboxId).toBe('csb_seed');
  });

  it('re-pointing at a new VM replaces the id, and clearing it removes the pointer', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({
      userId: 'user-1',
      templateId: 'racing',
      sandboxId: 'csb_old',
    });

    // The resume→create fallback re-points the row; the OLD id must not linger anywhere.
    const repointed = await store.update(created.id, { sandboxId: 'csb_new' });
    expect(repointed.sandboxId).toBe('csb_new');

    const cleared = await store.update(created.id, { sandboxId: undefined });
    expect(cleared.sandboxId).toBeUndefined();
    expect((await new FsProjectStore(tmp).get(created.id))?.sandboxId).toBeUndefined();
  });

  it('listByUser carries the pointer — the row IS the registry the per-user file used to be', async () => {
    const store = new FsProjectStore(tmp);
    await store.create({ userId: 'user-1', templateId: 'racing', sandboxId: 'csb_a' });
    await store.create({ userId: 'user-1', templateId: 'racing', sandboxId: 'csb_b' });
    await store.create({ userId: 'user-2', templateId: 'racing', sandboxId: 'csb_c' });

    const mine = await new FsProjectStore(tmp).listByUser('user-1');
    expect(mine.map((p) => p.sandboxId).sort()).toEqual(['csb_a', 'csb_b']);
  });
});

describe('SupabaseProjectStore maps sandboxId in both directions', () => {
  beforeEach(() => {
    captured = {};
    returnRow = {};
  });

  it('projectToRow emits sandbox_id on create (camelCase → snake_case)', async () => {
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    await new SupabaseProjectStore().create({
      userId: 'user-1',
      templateId: 'racing',
      sandboxId: 'csb_abc123',
    });

    expect(captured.insert).toHaveProperty('sandbox_id', 'csb_abc123');
  });

  it('rowToProject maps sandbox_id back to sandboxId (snake_case → camelCase)', async () => {
    returnRow = {
      id: 'prj_1',
      user_id: 'user-1',
      sandbox_id: 'csb_abc123',
      created_at: 'now',
      updated_at: 'now',
    };

    expect((await new SupabaseProjectStore().get('prj_1'))?.sandboxId).toBe('csb_abc123');
  });

  it('a row written before migration 0013 reads back with no pointer, not an empty string', async () => {
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    expect((await new SupabaseProjectStore().get('prj_1'))?.sandboxId).toBeUndefined();
  });

  it('update writes the column, and clearing it emits null so the DB column is nulled', async () => {
    returnRow = {
      id: 'prj_1',
      user_id: 'user-1',
      sandbox_id: 'csb_new',
      created_at: 'now',
      updated_at: 'now',
    };

    await new SupabaseProjectStore().update('prj_1', { sandboxId: 'csb_new' });
    expect(captured.update).toHaveProperty('sandbox_id', 'csb_new');

    await new SupabaseProjectStore().update('prj_1', { sandboxId: undefined });
    expect(captured.update).toHaveProperty('sandbox_id', null);
  });

  it('a patch that does not mention sandboxId leaves the column alone', async () => {
    /*
     * `projectToRow` is key-presence-driven, and that is load-bearing here: an unrelated update (a
     * rename, a publish) must never null a live VM pointer, which would orphan the running sandbox.
     */
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    await new SupabaseProjectStore().update('prj_1', { gameBackendRef: 'gb_new' });
    expect(captured.update).not.toHaveProperty('sandbox_id');
  });
});

/**
 * The creation handoff (§4.4a, migration 0016) — the first build's steps, the only OBJECT-valued field
 * on the row, which is what makes it worth its own round trip here.
 *
 * A dropped mapping is not a lost setting: the plan is the only record of which steps of the first build are
 * still owed, and whether a failed one is refunded.
 */
describe('FsProjectStore round-trips creationHandoff', () => {
  let tmp: string;

  const HANDOFF: CreationHandoff = { plan: newCreationPlan() };

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'store-spec-handoff-'));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('survives create → get through a fresh store instance, nested fields and all', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({
      userId: 'user-1',
      templateId: 'racing',
      creationHandoff: HANDOFF,
    });

    // A separate instance proves it survived the write to disk, not just the in-memory object.
    expect((await new FsProjectStore(tmp).get(created.id))?.creationHandoff).toEqual(HANDOFF);
  });

  it('clears on update — the end state, set when the first build turn is SENT', async () => {
    const store = new FsProjectStore(tmp);
    const created = await store.create({
      userId: 'user-1',
      templateId: 'racing',
      creationHandoff: HANDOFF,
    });

    const cleared = await store.update(created.id, { creationHandoff: undefined });
    expect(cleared.creationHandoff).toBeUndefined();
    expect((await new FsProjectStore(tmp).get(created.id))?.creationHandoff).toBeUndefined();
  });
});

describe('SupabaseProjectStore maps creationHandoff in both directions', () => {
  const HANDOFF: CreationHandoff = { plan: newCreationPlan() };

  beforeEach(() => {
    captured = {};
    returnRow = {};
  });

  it('projectToRow emits creation_handoff on create (camelCase → snake_case)', async () => {
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    await new SupabaseProjectStore().create({
      userId: 'user-1',
      templateId: 'racing',
      creationHandoff: HANDOFF,
    });

    expect(captured.insert).toHaveProperty('creation_handoff', HANDOFF);
  });

  it('rowToProject maps creation_handoff back (snake_case → camelCase)', async () => {
    returnRow = {
      id: 'prj_1',
      user_id: 'user-1',
      creation_handoff: HANDOFF,
      created_at: 'now',
      updated_at: 'now',
    };

    expect((await new SupabaseProjectStore().get('prj_1'))?.creationHandoff).toEqual(HANDOFF);
  });

  it('a project that has already been built reads back with no handoff', async () => {
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    expect((await new SupabaseProjectStore().get('prj_1'))?.creationHandoff).toBeUndefined();
  });

  it('clearing it emits null so the DB column is actually nulled', async () => {
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    await new SupabaseProjectStore().update('prj_1', { creationHandoff: undefined });
    expect(captured.update).toHaveProperty('creation_handoff', null);
  });

  it('a patch that does not mention it leaves the column alone', async () => {
    /*
     * Key-presence-driven, and load-bearing: a rename or a publish must never wipe the plan out from
     * under an unbuilt project, which would silently downgrade its first build turn.
     */
    returnRow = { id: 'prj_1', user_id: 'user-1', created_at: 'now', updated_at: 'now' };

    await new SupabaseProjectStore().update('prj_1', { sandboxId: 'csb_new' });
    expect(captured.update).not.toHaveProperty('creation_handoff');
  });
});

describe('the client wire type', () => {
  /**
   * `sandboxId` is not part of the wire CONTRACT (§4.5.3, §5): the client supplies a PROJECT id it
   * owns, and the server resolves the VM and mints every scoped session itself.
   *
   * ⚠️ This scan proves the TYPE does not declare it — a TypeScript type strips nothing at runtime. The strip
   * itself is `toWireProject`, pinned by `wire.spec.ts`.
   */
  it('does not declare sandboxId — it is not part of the wire contract', async () => {
    const source = await fs.readFile(path.resolve(process.cwd(), 'app/types/project.ts'), 'utf8');

    expect(source).not.toMatch(/\bsandboxId\b/);

    // Control: the scan is reading the file it thinks it is.
    expect(source).toMatch(/\btemplateId\b/);
  });
});
