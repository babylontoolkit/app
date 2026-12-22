/**
 * What the server and the App Builder say about Unity on a paired computer: its command-line tool, the editors that
 * tool lists, and whether one of them can build a game for the web. The command-line tool alone makes nothing, so
 * "Unity is ready" means the tool AND an editor.
 *
 * A helper older than 3.2.2 does not report editors: unknown, which is never treated as "none".
 *
 * This module is client-safe: it imports nothing outside `app/lib/bridge/`.
 */
import type { BridgeHello, UnityEditorInfo } from './protocol';

/** The first Unity whose editor builds Unity Engine games: the web message package needs Unity 6. */
const MIN_WEB_PLAYER_MAJOR = 6000;

/** Unity's own install commands for its command-line tool (`unity-cli-reference.md`). */
const UNITY_CLI_INSTALL_COMMANDS = {
  win32: "$env:UNITY_CLI_CHANNEL='beta'; irm https://unity.com/install.ps1 | iex",
  other: 'curl -fsSL https://unity.com/install.sh | UNITY_CLI_CHANNEL=beta bash',
} as const;

/** The dialog row and the AI's note both say how to add the web module, in the same words. */
export const ADD_WEB_SUPPORT = 'Unity Hub → Installs → the gear of a Unity 6 editor → Add modules → Web Build Support';

/** The fields of a hello this module reads, so an older or partial one is safe to pass. */
type UnityHello = Partial<Pick<BridgeHello, 'os' | 'unityCli' | 'unityEditors'>>;

/** The state of Unity on a paired computer. */
export type UnityState = 'no-cli' | 'no-editor' | 'no-web' | 'ready' | 'unknown-editors';

/**
 * Whether an editor can build a Unity Engine game.
 * @param editor - An editor of the hello.
 * @returns True for Unity 6 or newer with Web Build Support.
 */
function canBuildWebPlayer({ version, web }: UnityEditorInfo): boolean {
  return web && Number.parseInt(version, 10) >= MIN_WEB_PLAYER_MAJOR;
}

/**
 * What a computer has of Unity.
 * @param hello - The helper's latest hello.
 * @returns `unknown-editors` when the helper has the tool but could not say which editors there are.
 */
export function unityStateOf(hello: UnityHello | null | undefined): UnityState {
  if (!hello?.unityCli?.version) {
    return 'no-cli';
  }

  if (!Array.isArray(hello.unityEditors)) {
    return 'unknown-editors';
  }

  if (hello.unityEditors.length === 0) {
    return 'no-editor';
  }

  return hello.unityEditors.some(canBuildWebPlayer) ? 'ready' : 'no-web';
}

/**
 * The editors in words.
 * @param editors - The hello's editors, newest first.
 * @returns For example `6000.7.1f1 (web builds), 6000.5.10f1`.
 */
function editorsText(editors: readonly UnityEditorInfo[]): string {
  return editors.map(({ version, web }) => (web ? `${version} (web builds)` : version)).join(', ');
}

/** One Unity row of the bridge dialog. */
export interface UnityStatusRow {
  label: string;
  value: string;
  tone: 'ready' | 'warning' | 'missing';

  /** What to do about it. */
  warning?: string;
}

/**
 * The dialog's Unity rows: the command-line tool, then the editors when they are known.
 * @param hello - The online helper's hello, or undefined when it has not sent one yet.
 * @returns One or two rows.
 */
export function describeUnity(hello: UnityHello | undefined): UnityStatusRow[] {
  const state = unityStateOf(hello);

  if (state === 'no-cli') {
    const command = hello?.os === 'win32' ? UNITY_CLI_INSTALL_COMMANDS.win32 : UNITY_CLI_INSTALL_COMMANDS.other;

    return [
      {
        label: 'Unity CLI',
        value: 'not found',
        tone: 'missing',
        warning: hello
          ? `The AI works in Unity through Unity's command-line tool. Install it in a terminal: ${command}`
          : undefined,
      },
    ];
  }

  const cliRow: UnityStatusRow = { label: 'Unity CLI', value: hello?.unityCli?.version ?? '', tone: 'ready' };

  if (state === 'unknown-editors') {
    return [cliRow];
  }

  if (state === 'no-editor') {
    return [
      cliRow,
      {
        label: 'Unity Editor',
        value: 'none installed — install one from the Unity Hub, with Web Build Support',
        tone: 'missing',
      },
    ];
  }

  return [
    cliRow,
    {
      label: 'Unity Editor',
      value: editorsText(hello?.unityEditors ?? []),
      tone: state === 'ready' ? 'ready' : 'warning',
      warning: state === 'no-web' ? `Unity Engine games need Web Build Support: ${ADD_WEB_SUPPORT}.` : undefined,
    },
  ];
}

/**
 * The Unity sentence of the AI's bridge note: what is there, and what the user must install before Unity work. Unity
 * is always installed by the user, from Unity.
 * @param hello - The helper's latest hello.
 * @returns For example `Unity CLI 1.4.0. Unity Editors: 6000.7.1f1 (web builds).`
 */
export function unityStateLine(hello: UnityHello | undefined): string {
  const state = unityStateOf(hello);

  if (state === 'no-cli') {
    return "Unity CLI not found: before any Unity work the user installs Unity's command-line tool with the command the Desktop Client Bridge dialog shows.";
  }

  const cliText = `Unity CLI ${hello?.unityCli?.version}.`;

  if (state === 'unknown-editors') {
    return cliText;
  }

  if (state === 'no-editor') {
    return `${cliText} No Unity Editor is installed: before any Unity work the user installs one from the Unity Hub, with Web Build Support.`;
  }

  const editors = `${cliText} Unity Editors: ${editorsText(hello?.unityEditors ?? [])}.`;

  return state === 'ready'
    ? editors
    : `${editors} None can build a Unity Engine game for the web yet; before the first web build the user adds it: ${ADD_WEB_SUPPORT}.`;
}
