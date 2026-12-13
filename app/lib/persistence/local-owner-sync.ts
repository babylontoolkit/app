/**
 * Wiring for `local-owner.ts` — session in, stamped records and a scoped viewer out.
 *
 * Everything that decides anything lives next door and is pure; this file only does the three things
 * that need a browser: publish the viewer, stamp the old chats found in this account's project folders, and
 * drop the `localStorage` caches that would otherwise print the PREVIOUS account's identity to the next one.
 *
 * It runs as one module-level subscription rather than a hook. The session can change without any
 * particular component being mounted (`refreshSession` is called from the enhancer, from settlement,
 * from the account menu), and a hook would tie ownership — a privacy property — to whichever screen
 * happened to be on. Started once from `useSession`, which is already the single place the session
 * boots.
 */
import { localViewer, planAdoption, setLocalViewer, viewerFromSession } from './local-owner';
import { projectLibrary, type ProjectLibraryState } from '~/lib/local-project/project-library';
import { sessionStore } from '~/lib/stores/session';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('LocalOwner');

/** Which account this browser last rendered for. */
const LAST_SESSION_USER_KEY = 'bt_local_last_user';

/**
 * Per-browser caches of a THIRD-PARTY identity, cleared when the account changes.
 *
 * These hold a GitHub/Netlify/Vercel username and avatar — not credentials (the tokens are
 * server-held, `git_tokens`, and `github_connection.token` is written as `''`), so this is a display
 * leak rather than a credential one: user B opens Settings and sees user A's GitHub account sitting
 * there, connected. They re-populate on their own from `/api/*-user` for whoever is actually signed
 * in, which is what makes clearing them safe — nothing here is a last copy of anything.
 *
 * ⚠️ `bolt_profile` is deliberately NOT in this list. It is upstream's local personalization and in
 * local mode it is the only identity there is (`~/lib/identity`); with accounts configured the
 * session already outranks it, so it cannot mislabel a session anyway.
 */
const IDENTITY_CACHE_KEYS = ['github_connection', 'netlify_connection', 'vercel_connection'];

let started = false;

export function startLocalOwnerSync(): void {
  if (started || typeof window === 'undefined') {
    return;
  }

  started = true;

  sessionStore.subscribe((session) => {
    const viewer = viewerFromSession(session);

    /*
     * Published FIRST and synchronously. Every read path gates on it, so any delay here is a window in
     * which the previous account's records are still being handed out.
     */
    setLocalViewer(viewer);

    if (viewer.status === 'user') {
      forgetPreviousAccountIdentity(viewer.id);
    }
  });

  projectLibrary.listen((library) => {
    adoptions = adoptions.then(() => adoptChatsOf(library));
  });
}

/** One after another, so two readings of the folder never stamp the same records at the same time. */
let adoptions: Promise<void> = Promise.resolve();

/** Chats already looked up in this page load, as `<account>/<chat id>`. A chat needs looking up only once. */
const adopted = new Set<string>();

/** Claim the old browser records of the chats in this account's project folders. Never throws. */
async function adoptChatsOf(library: ProjectLibraryState): Promise<void> {
  const viewer = localViewer();

  if (library.status !== 'ready' || viewer.status !== 'user') {
    return;
  }

  const newChatIds = library.items
    .flatMap((item) => (item.kind === 'project' && item.confirmed ? item.entry.chats : []))
    .map((chat) => chat.id)
    .filter((chatId) => !adopted.has(`${viewer.id}/${chatId}`));

  if (newChatIds.length === 0) {
    return;
  }

  try {
    // Loaded late: `useChatHistory` opens the database, which pages without a chat never need.
    const [{ getAll, stampChatOwners }, { db }] = await Promise.all([import('./db'), import('./useChatHistory')]);

    if (!db) {
      return;
    }

    await stampChatOwners(db, planAdoption(await getAll(db), new Set(newChatIds), viewer), viewer.id);

    for (const chatId of newChatIds) {
      adopted.add(`${viewer.id}/${chatId}`);
    }
  } catch (error) {
    logger.warn(`Could not claim this account's older chats in this browser: ${(error as Error)?.message}`);
  }
}

/**
 * Drop the previous account's cached third-party identities once the account actually changes.
 *
 * Only on a CHANGE, and never on the first observation: the initial load has no prior value to
 * compare against, and clearing there would wipe the connections of the person who just signed in.
 * A sign-OUT does not get here: the same person may be signing straight back in.
 */
function forgetPreviousAccountIdentity(userId: string): void {
  const previous = readLocalStorage(LAST_SESSION_USER_KEY);

  writeLocalStorage(LAST_SESSION_USER_KEY, userId);

  if (previous === null || previous === userId) {
    return;
  }

  for (const key of IDENTITY_CACHE_KEYS) {
    removeLocalStorage(key);
  }

  logger.info('Signed-in account changed — cleared this browser’s cached connection identities.');
}

/*
 * `localStorage` throws in a partitioned or storage-blocked context (Safari private browsing, an
 * embedded frame with third-party storage denied). That must never take the app down on the session's own
 * subscribe path.
 */
function readLocalStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocalStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to do — see above.
  }
}

function removeLocalStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing to do — see above.
  }
}
