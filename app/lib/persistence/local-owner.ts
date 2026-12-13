/**
 * Who a browser-local record belongs to (SPEC §4.5.3, §4.5.6).
 *
 * IndexedDB and `localStorage` are per browser profile, and signing out clears neither. So every record the
 * browser keeps about a chat carries its owner, and every read goes through `filterOwnedRecords`: without it,
 * two people sharing a computer read each other's conversations.
 *
 * ## The two decisions in here
 *
 * **Scope reads; do not delete.** Wiping the store on a sign-out would destroy work for anyone who signs out
 * and back in. Filtering hides the records and leaves them; their owner signs in and sees them again.
 *
 * **Unknown fails CLOSED.** A viewer we cannot identify (session still loading, `/api/me` unreachable) owns
 * nothing. Elsewhere "could not ask" degrades toward showing more, but here a wrong guess shows somebody
 * else's conversation. It is safe because nothing is deleted: the records reappear when the session resolves.
 *
 * ## Attribution is by EVIDENCE
 *
 * Records written before ownership existed carry none. `planAdoption` claims one only when its chat is in a
 * project folder of this account; every other one stays invisible, because nothing says whose it is.
 *
 * Pure and DOM-free so every rule is testable without a database. `local-owner-sync.ts` is the wiring and
 * `db.ts` does the stamping.
 */
import { atom } from 'nanostores';
import type { SessionState } from '~/lib/stores/session';

/**
 * The owner id used when Supabase is unconfigured (§4.5 local mode).
 *
 * Local mode is a real mode with a real single user, so everything stamps to one constant id and the
 * filtering below is a no-op. Never reachable in production — `assertNotLocalInProduction`.
 */
export const LOCAL_SINGLE_USER_ID = 'local';

/**
 * Who is looking.
 *
 * Three states, not two, because "nobody is signed in" and "we do not know yet" have to be
 * distinguishable at the call site even though they currently reach the same answer. Collapsing them
 * into `undefined` is how a later reader talks themselves into treating a boot race as a guest
 * session and showing it something.
 */
export type LocalViewer = { status: 'unknown' } | { status: 'nobody' } | { status: 'user'; id: string };

export const UNKNOWN_VIEWER: LocalViewer = { status: 'unknown' };
export const NO_VIEWER: LocalViewer = { status: 'nobody' };

/** Any browser-local record that can carry an owner. */
export interface OwnedRecord {
  /** The account that wrote it. Absent on records written before this shipped — see `planAdoption`. */
  ownerId?: string;
}

/**
 * The viewer implied by the session (`~/lib/stores/session`).
 *
 * ⚠️ `loading` is checked FIRST and on its own. `EMPTY_SESSION` has `authenticated: false` and
 * `accountsEnabled: false`, which is byte-identical to a resolved local-mode session — so a rule that
 * looked at `accountsEnabled` before `loading` would hand every booting page the local single-user id
 * and show it every record on the machine, for as long as `/api/me` took to answer.
 */
export function viewerFromSession(session: Pick<SessionState, 'loading' | 'accountsEnabled' | 'user'>): LocalViewer {
  if (session.loading) {
    return UNKNOWN_VIEWER;
  }

  if (session.user?.id) {
    return { status: 'user', id: session.user.id };
  }

  /*
   * Accounts are not configured, so there is exactly one user and no way to tell them apart from
   * themselves. Anything else here would make local development show an empty sidebar.
   */
  if (!session.accountsEnabled) {
    return { status: 'user', id: LOCAL_SINGLE_USER_ID };
  }

  // Accounts exist and nobody is signed in. Browsing is fine; reading the last user's chats is not.
  return NO_VIEWER;
}

/**
 * May this viewer see this record?
 *
 * 🔴 An UNSTAMPED record (`ownerId === undefined`) belongs to NOBODY, never to everybody. That is the
 * whole fix in one line: the permissive reading is exactly the behaviour being removed, and it is the
 * one a future reader will be tempted by when a legacy chat goes missing from their sidebar. Legacy
 * records are rescued by `planAdoption` stamping them, not by this predicate being generous.
 */
export function ownsLocalRecord(record: OwnedRecord, viewer: LocalViewer): boolean {
  if (viewer.status !== 'user') {
    return false;
  }

  return record.ownerId === viewer.id;
}

/** The subset of `records` this viewer may see. Order preserved — callers sort for themselves. */
export function filterOwnedRecords<T extends OwnedRecord>(records: readonly T[], viewer: LocalViewer): T[] {
  return records.filter((record) => ownsLocalRecord(record, viewer));
}

/** A local chat as adoption needs to see it. */
export interface AdoptableChat extends OwnedRecord {
  id: string;
  metadata?: { serverChatId?: string };
}

/**
 * The old, ownerless records this viewer may claim: those of the chats in this account's own project folders.
 *
 * A record that has an owner is never claimed again. Re-attributing on a later sign-in would be the original
 * leak with an audit trail.
 * @param ownChatIds - Ids of the chats in projects the server has confirmed are this account's.
 * @returns The local ids to stamp, in input order.
 */
export function planAdoption(
  chats: readonly AdoptableChat[],
  ownChatIds: ReadonlySet<string>,
  viewer: LocalViewer,
): string[] {
  if (viewer.status !== 'user') {
    return [];
  }

  return chats
    .filter(({ ownerId, metadata }) => ownerId === undefined && ownChatIds.has(metadata?.serverChatId ?? ''))
    .map((chat) => chat.id);
}

/**
 * The viewer, for code that cannot take it as an argument.
 *
 * `setMessages` is called from a dozen places that have no session in scope, and threading one
 * through all of them is how a call site quietly gets missed — an unstamped write is invisible to its
 * own author, which is the worst failure this module can have. Reading it here makes stamping
 * automatic and impossible to forget. Set by `local-owner-sync.ts`; `UNKNOWN_VIEWER` until then.
 */
export const localViewerStore = atom<LocalViewer>(UNKNOWN_VIEWER);

export function setLocalViewer(viewer: LocalViewer): void {
  const current = localViewerStore.get();

  // Atoms compare by reference; re-setting an equal viewer would wake every subscriber on every poll.
  if (current.status === viewer.status && (current as { id?: string }).id === (viewer as { id?: string }).id) {
    return;
  }

  localViewerStore.set(viewer);
}

export function localViewer(): LocalViewer {
  return localViewerStore.get();
}

/**
 * Claim an INCOMING record for the importing account.
 *
 * 🔴 Whatever `ownerId` the payload carried is DISCARDED, never honoured. An import file is
 * user-supplied — a `.json` from Settings → Data, possibly exported by somebody else — and trusting
 * the id inside it would let one account plant records into a shared browser that another account
 * then owns and sees. The importer owns what they imported; that is the only defensible answer, and
 * it is also the only one that makes the imported chats visible to the person who imported them.
 */
export function claimForImport<T extends OwnedRecord>(record: T): T {
  return { ...record, ownerId: currentOwnerId() };
}

/**
 * The account to stamp on a write, or `undefined` when we do not know one.
 *
 * ⚠️ Callers must treat `undefined` as "leave whatever is already there", NOT as "clear the owner".
 * `setMessages` does a blind `put` of a whole record, so writing `ownerId: undefined` during a boot
 * race would un-own a record the user is actively typing into and hide their own chat from them. See
 * the read-then-put in `db.ts`.
 */
export function currentOwnerId(): string | undefined {
  const viewer = localViewerStore.get();

  return viewer.status === 'user' ? viewer.id : undefined;
}
