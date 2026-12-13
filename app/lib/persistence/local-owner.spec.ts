/**
 * The local-ownership rules (`local-owner.ts`).
 *
 * These decide what one account may read out of a browser that another account has also used, and
 * every failure mode is silent — a too-permissive rule shows a stranger's conversation and throws
 * nothing, a too-strict one hides the user's own work and also throws nothing. So the tests below are
 * written against the DECISIONS rather than the shapes.
 */
import { describe, expect, it } from 'vitest';
import {
  LOCAL_SINGLE_USER_ID,
  NO_VIEWER,
  UNKNOWN_VIEWER,
  filterOwnedRecords,
  ownsLocalRecord,
  planAdoption,
  viewerFromSession,
  type AdoptableChat,
  type LocalViewer,
} from './local-owner';

const alice: LocalViewer = { status: 'user', id: 'alice' };
const bob: LocalViewer = { status: 'user', id: 'bob' };

function chat(id: string, extra: Partial<AdoptableChat> = {}): AdoptableChat {
  return { id, ...extra };
}

describe('viewerFromSession', () => {
  it('reports UNKNOWN while the session is loading, even though the empty session looks local', () => {
    /*
     * The trap this pins: `EMPTY_SESSION` is `{ loading: true, accountsEnabled: false }`, and a
     * resolved local-mode session is `{ loading: false, accountsEnabled: false }`. Read the second
     * field first and every booting page is handed the local single-user id — i.e. shown every record
     * on the machine — for as long as `/api/me` takes to answer.
     */
    expect(viewerFromSession({ loading: true, accountsEnabled: false, user: undefined })).toEqual(UNKNOWN_VIEWER);
    expect(viewerFromSession({ loading: true, accountsEnabled: true, user: undefined })).toEqual(UNKNOWN_VIEWER);
  });

  it('reports the signed-in account', () => {
    const viewer = viewerFromSession({
      loading: false,
      accountsEnabled: true,
      user: { id: 'alice' } as never,
    });

    expect(viewer).toEqual({ status: 'user', id: 'alice' });
  });

  it('reports the single local user when accounts are not configured', () => {
    expect(viewerFromSession({ loading: false, accountsEnabled: false, user: undefined })).toEqual({
      status: 'user',
      id: LOCAL_SINGLE_USER_ID,
    });
  });

  it('reports NOBODY when accounts exist and nobody is signed in', () => {
    expect(viewerFromSession({ loading: false, accountsEnabled: true, user: undefined })).toEqual(NO_VIEWER);
  });
});

describe('ownsLocalRecord', () => {
  it('matches on the owner id', () => {
    expect(ownsLocalRecord({ ownerId: 'alice' }, alice)).toBe(true);
    expect(ownsLocalRecord({ ownerId: 'alice' }, bob)).toBe(false);
  });

  it('gives an UNSTAMPED record to nobody — never to everybody', () => {
    // The permissive reading of this line IS the bug the module exists to remove.
    expect(ownsLocalRecord({}, alice)).toBe(false);
    expect(ownsLocalRecord({ ownerId: undefined }, alice)).toBe(false);
  });

  it('gives nothing to a viewer we could not identify, and nothing to a guest', () => {
    expect(ownsLocalRecord({ ownerId: 'alice' }, UNKNOWN_VIEWER)).toBe(false);
    expect(ownsLocalRecord({ ownerId: 'alice' }, NO_VIEWER)).toBe(false);

    // ...and an unstamped record does not become visible just because nobody claims it.
    expect(ownsLocalRecord({}, UNKNOWN_VIEWER)).toBe(false);
    expect(ownsLocalRecord({}, NO_VIEWER)).toBe(false);
  });
});

describe('filterOwnedRecords', () => {
  it('keeps only the viewer’s own records, in order', () => {
    const records = [
      { id: '1', ownerId: 'alice' },
      { id: '2', ownerId: 'bob' },
      { id: '3' },
      { id: '4', ownerId: 'alice' },
    ];

    expect(filterOwnedRecords(records, alice).map((r) => r.id)).toEqual(['1', '4']);
    expect(filterOwnedRecords(records, bob).map((r) => r.id)).toEqual(['2']);
  });

  it('returns nothing at all for an unresolved session', () => {
    /*
     * An expired session is an unresolved one, and the store still holds every account's chats. This is the
     * only thing standing between the two.
     */
    const records = [{ id: '1', ownerId: 'alice' }, { id: '2', ownerId: 'bob' }, { id: '3' }];

    expect(filterOwnedRecords(records, UNKNOWN_VIEWER)).toEqual([]);
    expect(filterOwnedRecords(records, NO_VIEWER)).toEqual([]);
  });
});

describe('planAdoption', () => {
  const ownChatIds = new Set(['uuid-a']);

  it('claims an old chat that is in one of the account’s own project folders', () => {
    expect(planAdoption([chat('1', { metadata: { serverChatId: 'uuid-a' } })], ownChatIds, alice)).toEqual(['1']);
  });

  it('leaves every old chat nothing vouches for: another account’s, and one that was never saved', () => {
    const chats = [chat('theirs', { metadata: { serverChatId: 'uuid-bob' } }), chat('unsaved')];

    expect(planAdoption(chats, ownChatIds, alice)).toEqual([]);
    expect(planAdoption(chats, new Set(), alice)).toEqual([]);
  });

  it('never re-stamps a record that already has an owner', () => {
    // The folder vouches for this id, so only the owner it already has stops the claim.
    const chats = [chat('1', { ownerId: 'alice', metadata: { serverChatId: 'uuid-a' } })];

    expect(planAdoption(chats, ownChatIds, bob)).toEqual([]);
  });

  it('does nothing for an unresolved or signed-out viewer', () => {
    const chats = [chat('1', { metadata: { serverChatId: 'uuid-a' } })];

    expect(planAdoption(chats, ownChatIds, UNKNOWN_VIEWER)).toEqual([]);
    expect(planAdoption(chats, ownChatIds, NO_VIEWER)).toEqual([]);
  });
});
