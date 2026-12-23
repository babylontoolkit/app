/**
 * The projects-folder gate — a precondition of the WORKSPACE, never a cover on a page
 * (SPEC §4.5.4d; owner 2026-09-17: *"that whole thing should be GATED with actually loading the
 * WORKSPACE… before project creation, or project loading, or anything with a project… not just simply
 * hitting the main page of the app builder"*).
 *
 * ## Why this is not a route rule
 *
 * It shipped as one: `isGatedPath` covered `/`, `/chat/*`, `/git` and `/dashboard`. But `/` is BOTH the
 * marketing-ish front page (a textbox, some genre cards) AND the builder once a project is mounted, so
 * a path can never tell "someone is looking at the app" from "someone is opening a workspace" — and
 * the front page is exactly where the gate must not appear. The question the gate asks is *where should
 * this project be written*, which has no meaning until there is a project, so it belongs to the MOMENT
 * a workspace opens and to nothing else. Every door to a workspace awaits `runFolderGate`
 * (`workspace-gate.ts`); browsing, the gallery, help, a shared game and the landing page never call it,
 * so they cannot be covered by construction rather than by a list somebody maintains.
 *
 * That is the third time a list-of-doors has been the defect here (`coversWorkspace`, the outbound-route
 * sweep, and now this): **an enumeration cannot see the door nobody enumerated.** Awaiting at the door
 * inverts it — a new workspace door that forgets to await simply does not gate, which is visible, rather
 * than a new PAGE silently inheriting a cover it should never have had.
 *
 * ## What passes, what does not
 *
 *   - `signed-out` passes — the folder handle is keyed by account, so there is nothing to choose yet. The
 *     server refuses to create, import or remix for it, and opening a project refuses without a folder.
 *   - `unknown` — the account is not answerable yet, so neither is its folder: cover with a spinner, and
 *     after the time limit say so and offer *Cancel*. It never passes: whatever opened then would have no folder.
 *   - `unavailable` does NOT pass: projects are files on the user's computer, so a browser that cannot
 *     write to a folder (Safari, Firefox, phones, VS Code's browser) cannot build. It gets one screen that says so and what
 *     still works there.
 *
 * A folder is always required. *Cancel* abandons the workspace and leaves the user where they were.
 */
import { atom } from 'nanostores';
import { brand } from '~/config/brand';
import { SUPPORTED_BROWSERS, type LocalProjectState } from './status';

/** Which door is waiting. It changes one word of copy and nothing about the decision. */
export type WorkspaceIntent = 'create' | 'open' | 'import' | 'remix';

export type FolderGate = 'checking' | 'no-answer' | 'choose' | 'reconnect' | 'unsupported' | 'pass';

/** What the waiting door does next. */
export type FolderGateOutcome = 'proceed' | 'cancelled';

/** The open gate, or `null`. Written only by `workspace-gate.ts`; read by the one mounted component. */
export interface FolderGateRequest {
  gate: Exclude<FolderGate, 'pass'>;
  intent: WorkspaceIntent;

  /** Snapshotted so the copy can name the remembered folder. */
  state: LocalProjectState;
}

export const folderGateRequest = atom<FolderGateRequest | null>(null);

/** What each door is about to do, as the end of a sentence. */
export const INTENT_PHRASES: Record<WorkspaceIntent, string> = {
  create: 'create this project',
  open: 'open this project',
  import: 'import this project',
  remix: 'remix this game',
};

export interface FolderGateFacts {
  state: LocalProjectState;

  /** The account has been unanswerable for longer than `saving.folderGateCheckCeilingMs`. */
  waitedTooLong: boolean;
}

export function decideFolderGate(facts: FolderGateFacts): FolderGate {
  switch (facts.state.kind) {
    case 'unknown':
      return facts.waitedTooLong ? 'no-answer' : 'checking';
    case 'unset':
      return 'choose';
    case 'needs-permission':
      return 'reconnect';
    case 'unavailable':
      return 'unsupported';
    case 'signed-out':
    case 'connected':
    default:
      return 'pass';
  }
}

export interface FolderGateCopy {
  title: string;
  detail: string;

  /** The button that moves forward. Empty while waiting for the account and on an unsupported browser. */
  primary: string;

  /** `reconnect` only: pick a different folder instead of reopening the remembered one. */
  alternate?: string;

  /** Abandon the workspace. Present only where there is something to answer. */
  cancel?: string;
}

/**
 * Every string the gate shows, from the request and nothing else (§4.1a: a sentence written inside a
 * component is a sentence nothing checks).
 */
export function folderGateCopy(request: FolderGateRequest): FolderGateCopy {
  const { gate, intent, state } = request;

  switch (gate) {
    case 'checking':
      return { title: 'Checking your account…', detail: '', primary: '' };
    case 'no-answer':
      return {
        title: 'We cannot reach your account yet',
        detail: `Your projects folder belongs to your account, so we need an answer before we can ${INTENT_PHRASES[intent]}. Check your connection. This continues by itself when the answer arrives.`,
        primary: '',
        cancel: 'Cancel',
      };
    case 'choose':
      return {
        title: 'Where should your projects live?',
        detail: `Your projects are kept in a folder on this computer, so they stay real files you can open in your own editor, back up, or push to GitHub. Choose that folder to ${INTENT_PHRASES[intent]}. Each project gets its own folder in it, and nothing else in it is touched. You can change it any time in Settings.`,
        primary: 'Choose a folder on this computer',
        cancel: 'Cancel',
      };
    case 'reconnect': {
      const folderName = state.kind === 'needs-permission' ? state.folderName : 'your projects folder';

      return {
        title: `Reconnect ${folderName}`,
        detail: `Your projects live in ${folderName}. Your browser needs a click before this session can open it.`,
        primary: `Open ${folderName}`,
        alternate: 'Use a different folder…',
        cancel: 'Cancel',
      };
    }
    case 'unsupported':
      return { ...unsupportedBrowserCopy(INTENT_PHRASES[intent]), primary: '' };
    default:
      return { title: '', detail: '', primary: '' };
  }
}

/**
 * The one explanation of why this browser cannot build, shared by the gate and the dashboard.
 * @param goal - What the user wanted to do, as the end of "Open … to …".
 */
export function unsupportedBrowserCopy(goal: string): { title: string; detail: string } {
  return {
    title: 'This browser cannot build projects',
    detail: `${brand.productName} keeps every project in a folder on your computer, and this browser cannot write to one. Open ${SUPPORTED_BROWSERS} on a computer to ${goal}. You can still play games, browse the gallery and manage your account here.`,
  };
}
