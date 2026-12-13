/**
 * The open handoff (SPEC §4.1, §4.8).
 *
 * Only the builder has the sandbox and the workbench, so a project chosen anywhere else (the dashboard, the
 * sidebar, or a copy just made on the remix page) is opened there. This module is the baton: the other page
 * parks the project's id and loads the builder, which reads it once and mounts the project from its folder.
 *
 * sessionStorage (not a query param) because it survives the page load without putting a project id in the
 * URL, and it is same-tab only: a second tab does not accidentally inherit the mount.
 */
export const PENDING_OPEN_KEY = 'pendingOpenProjectId';

/**
 * Which of the project's chats to open (§4.5.6) — optional, and only meaningful alongside a pending
 * open. Absent means "the one I was last in", which is what someone clicking a project means.
 */
export const PENDING_CHAT_KEY = 'pendingOpenChatId';

/**
 * "Mount this project, restore NO conversation" — New chat, same game (§4.5.6).
 *
 * A separate key rather than a sentinel in the chat slot. A sentinel would have to be a string that no
 * real chat id can equal, which is a collision waiting to be introduced by someone who changes how ids
 * are minted and has no reason to look here.
 */
export const PENDING_FRESH_CHAT_KEY = 'pendingOpenFreshChat';

/**
 * Park a project id for the builder to mount on its next load.
 *
 * `chat` picks which conversation comes back: a specific id, `'latest'` (the one you were last in — the
 * default, and what clicking a project means), or `'fresh'` for a new chat on the same game.
 */
export function setPendingOpenProject(projectId: string, chat: string | 'latest' | 'fresh' = 'latest'): void {
  if (typeof sessionStorage === 'undefined') {
    return;
  }

  sessionStorage.setItem(PENDING_OPEN_KEY, projectId);

  /*
   * Always write BOTH slots, clearing what does not apply. A stale id or flag left from a previous open
   * would silently reopen the wrong conversation — or none — which looks exactly like data loss to the
   * user ("where did my chat go?") while everything is in fact still there.
   */
  sessionStorage.removeItem(PENDING_CHAT_KEY);
  sessionStorage.removeItem(PENDING_FRESH_CHAT_KEY);

  if (chat === 'fresh') {
    sessionStorage.setItem(PENDING_FRESH_CHAT_KEY, '1');
  } else if (chat !== 'latest') {
    sessionStorage.setItem(PENDING_CHAT_KEY, chat);
  }
}

function takeKey(key: string): string | null {
  if (typeof sessionStorage === 'undefined') {
    return null;
  }

  const id = sessionStorage.getItem(key);

  if (id) {
    // Read-once: clear immediately so a refresh does not re-mount over later work.
    sessionStorage.removeItem(key);
  }

  return id;
}

export interface PendingMount {
  projectId: string;

  /** A specific conversation to restore. Absent means the most recently touched one. */
  serverChatId?: string;

  /** New chat, same game (§4.5.6): mount the files, restore nothing. */
  freshChat: boolean;
}

/**
 * Non-consuming peek: is a project mount parked for this load?
 *
 * Exists so the builder can decide, on its FIRST render, whether to show the boot splash — the
 * consuming read (`takePendingProjectMount`) runs in an effect, i.e. after the render that already
 * chose what to draw. Without the peek, `ready` on `/` was `!mixedId` = instantly true, so a
 * dashboard open mounted the project BEHIND a fully-rendered empty chat: no "Waking your workspace…",
 * no file counts — the same silent-boot gap `BootScreen` was built to close for resume (owner report
 * 2026-07-29: "Remix this project should have the same splash progress creations and resumes get").
 *
 * MUST stay read-only: this runs per hook instance and multiple components call `useChatHistory`;
 * a consuming peek would eat the baton before the mount effect could act on it.
 */
export function hasPendingProjectMount(): boolean {
  if (typeof sessionStorage === 'undefined') {
    return false;
  }

  return sessionStorage.getItem(PENDING_OPEN_KEY) !== null;
}

/**
 * The single reader the builder calls on a fresh mount. Every slot is consumed, whatever is in the others, so
 * nothing left over can open the wrong conversation later.
 */
export function takePendingProjectMount(): PendingMount | null {
  const projectId = takeKey(PENDING_OPEN_KEY);
  const serverChatId = takeKey(PENDING_CHAT_KEY) ?? undefined;
  const freshChat = takeKey(PENDING_FRESH_CHAT_KEY) !== null;

  return projectId ? { projectId, serverChatId, freshChat } : null;
}
