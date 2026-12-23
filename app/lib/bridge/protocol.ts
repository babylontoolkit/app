/**
 * Unity Bridge wire protocol — shared by the server and (as a CommonJS port) the Desktop Agent.
 *
 * Spec: `_specs/unity-bridge-local-gltf_spec.md` B4/B6/B7.
 *
 * The Desktop Agent carries a CommonJS port of tiers/validate in `lib/bridge/policy.js` (D3) — change
 * both, and both test tables, together.
 *
 * This module is client-safe: it imports nothing outside `app/lib/bridge/`.
 */
import type { CompanionEngine } from './companions';

export const BRIDGE_POLL_HOLD_MS = 25_000;
export const BRIDGE_PRESENCE_MS = 45_000;
export const BRIDGE_PICKUP_TIMEOUT_MS = 30_000;
export const BRIDGE_SYNC_WAIT_MS = 60_000;
export const BRIDGE_JOB_WAIT_MAX_S = 90;
export const BRIDGE_CONSENT_TIMEOUT_MS = 120_000;
export const BRIDGE_JOB_RETENTION_MS = 600_000;
export const BRIDGE_LAST_SEEN_WRITE_MS = 60_000;
export const BRIDGE_MAX_RESULT_CHARS = 20_000;
export const BRIDGE_MAX_IMAGE_BASE64 = 400_000;
export const BRIDGE_MAX_CAPTURE_PX = 1024;
export const BRIDGE_TOOLKIT_MIN_VERSION = '9.25.1';

/**
 * 6 = Unity Pipeline 1.1.0: Unity commands travel under their 1.x grouped names (`gameobject delete`), and the helper
 * normalises a 0.x flat name (`delete_gameobject`) to one before it classifies or runs it.
 * 5 = companion-project-locations: every job that works inside a project names it (`target`), so no job depends on
 * what was opened before it, and the hello reports the dev server, the editor and the export server on the project
 * each belongs to. The helper and the App Builder move to a new version together.
 */
export const BRIDGE_PROTOCOL_VERSION = 6;

/**
 * The oldest helper protocol the server still accepts: an older helper speaks only the 0.x Unity command names, which
 * Unity Pipeline 1.1.0 no longer runs, and classifies the 1.x names it is sent by the wrong tables.
 */
export const BRIDGE_MIN_PROTOCOL_VERSION = 6;

/**
 * What a helper whose protocol the server does not accept is told, and what the AI tells its user. Not `codewrx update`:
 * the start-at-login service runs its own copy of the package, which only the install command replaces.
 */
export const BRIDGE_UPDATE_HELPER_MESSAGE =
  'Update the Desktop Agent: run the install command from the Desktop Client Bridge dialog again.';

/**
 * Whether the server accepts a helper that speaks this protocol.
 * @param protocol - The `protocol` field of the helper's hello.
 * @returns True for a whole number from `BRIDGE_MIN_PROTOCOL_VERSION` to `BRIDGE_PROTOCOL_VERSION`.
 */
export function isSupportedBridgeProtocol(protocol: unknown): boolean {
  return (
    typeof protocol === 'number' &&
    Number.isInteger(protocol) &&
    protocol >= BRIDGE_MIN_PROTOCOL_VERSION &&
    protocol <= BRIDGE_PROTOCOL_VERSION
  );
}

/** The project a bridge job runs in. Every job that works inside a project carries one. */
export interface BridgeTarget {
  engine: CompanionEngine;

  /** The project's name, or `<parent folder>/<name>` when two projects share a name. Never a path. */
  project: string;
}

/**
 * The target of an operation that works inside a project. Optional in the type because the server fills it in from the
 * game's companion when the model named no project; `validateOperation` refuses an operation that still has none.
 */
export interface TargetedOperation {
  target?: BridgeTarget;
}

/** The Unity operations that work inside a Unity project. */
export type UnityOperation = TargetedOperation &
  (
    | { kind: 'unity.list'; query?: string }
    | { kind: 'unity.command'; name: string; params: Record<string, unknown> }
    | { kind: 'unity.cli'; args: string[] }
    | { kind: 'unity.script'; source: string; entry: string }
    | { kind: 'unity.capture'; view: 'game' | 'scene'; width: number; height: number }
    | { kind: 'unity.editor'; action: 'status' | 'open' | 'close' }
    | { kind: 'devserver.start'; port?: number; auto?: boolean }
    | { kind: 'devserver.status' }
  );

/** A Python script for headless Blender, run in the Blender, Unity or Unreal project its target names. */
export type BlenderScriptOperation = TargetedOperation & {
  kind: 'blender.script';
  source: string;
  inputs: string[];
  outputs: string[];
  timeoutSeconds: number;
};

export type BridgeOperation =
  | UnityOperation
  | BlenderScriptOperation
  | {
      kind: 'unity.project';
      action: 'list' | 'open' | 'create';
      name?: string;
      path?: string;

      /** For `create`: false makes a plain Unity project. Absent or true installs the Babylon Toolkit. */
      babylonToolkit?: boolean;
    }
  | BlenderCompanionOperation
  | UnrealOperation;

/** What `blender.setup` does: report, install, update (the bridge's own install) or remove Blender (plan T2). */
export type BlenderSetupAction = 'status' | 'install' | 'update' | 'remove';

/** What `blender.project` does with the Blender projects: list, create, adopt or select one, anywhere on the computer. */
export type BlenderProjectAction = 'list' | 'create' | 'adopt' | 'select';

/** Start, stop or report the local server that serves a Blender project's `export/` folder. */
export type BlenderServeAction = 'start' | 'stop' | 'status';

/**
 * The Blender operations beside `blender.script` (validate-desktop-client-bridge T2/T4), run by the helper.
 * - `blender.setup`: `replaceUserInstall` lets install / update replace a Blender the user installed (consent).
 * - `blender.project`: `name` (a letter, then up to 19 letters or digits) for create, adopt and select; an absolute
 *   project folder `path` for adopt and select instead of a name, or the parent folder to create in (open-anywhere).
 * - `blender.serve`: serves the target Blender project's `export/` at `http://localhost:<port>/`.
 */
export type BlenderCompanionOperation =
  | { kind: 'blender.setup'; action: BlenderSetupAction; replaceUserInstall?: boolean }
  | { kind: 'blender.project'; action: BlenderProjectAction; name?: string; path?: string }
  | (TargetedOperation & { kind: 'blender.serve'; action: BlenderServeAction });

/** The `kind` of every Blender companion operation. */
export type BlenderCompanionOperationKind = BlenderCompanionOperation['kind'];

/** The oldest Blender the bridge uses (`major.minor`), the version the Agent Reference is verified against. */
export const MIN_BLENDER_VERSION = '5.3';

/**
 * What `unreal.project` does: list, report, create, open or adopt a companion project, set its web origins, build a
 * level from a scene file, or run an editor Python script (the last two headless).
 */
export type UnrealProjectAction =
  | 'list'
  | 'status'
  | 'create'
  | 'open'
  | 'adopt'
  | 'origins'
  | 'build_level'
  | 'run_script';

/**
 * Check, start, stop, switch the window of, or take over the Unreal Editor (with its MCP server) of one project.
 */
export type UnrealEditorAction = 'status' | 'start' | 'stop' | 'switch' | 'takeover';

/** Start, stop or report the local server that serves a project's packaged web export. */
export type UnrealServeAction = 'start' | 'stop' | 'status';

/** The documented build_level.py scene file; only `level` and `mode` are checked by the bridge, the tool checks the rest. */
export type UnrealSceneFile = { level: string; mode?: 'replace' | 'edit'; [key: string]: unknown };

/** A level built from a scene object in a windowless engine process (no editor window, no GPU). */
export type UnrealBuildLevelOperation = TargetedOperation & {
  kind: 'unreal.project';
  action: 'build_level';
  scene: UnrealSceneFile;
  overwrite?: boolean;
};

/** An editor Python script run in a windowless engine process. timeoutSeconds: 10–3600, default 600. */
export type UnrealRunScriptOperation = TargetedOperation & {
  kind: 'unreal.project';
  action: 'run_script';
  source: string;
  timeoutSeconds?: number;
};

/** The window an editor the bridge launches opens with. */
export type UnrealEditorWindow = 'hidden' | 'visible';

/**
 * The `unreal.editor` operations; `start` without a window opens the hidden editor (D6). `takeover` names the project
 * itself, because it may be one the bridge does not know yet.
 */
export type UnrealEditorOperation =
  | (TargetedOperation & { kind: 'unreal.editor'; action: 'status' | 'stop' })
  | (TargetedOperation & { kind: 'unreal.editor'; action: 'start'; window?: UnrealEditorWindow })
  | (TargetedOperation & { kind: 'unreal.editor'; action: 'switch'; window: UnrealEditorWindow })
  | { kind: 'unreal.editor'; action: 'takeover'; name?: string; path?: string };

/**
 * The Unreal operations (unreal-engine-control D-P2).
 * - `unreal.project`: `name` for create/open, an absolute `.uproject` `path` for adopt or for open instead of a name,
 *   an absolute parent folder `path` for create (open-anywhere), web `origins` for create and origins; `build_level` takes a scene file, `run_script` a Python source.
 * - `unreal.editor`: start hidden or visible, switch the window, or take over a user-opened editor by name.
 * - `unreal.tools`: list the editor's MCP tools, optionally one toolset.
 * - `unreal.call`: call one editor tool by its exact name; the helper classifies it again from its live listing.
 * - `unreal.package`: package the target project for the web (Wasm) — a quick Development build for computers; with
 *   `release` a Shipping build to publish, and with `mobile` a Shipping build that also has phone and tablet textures.
 */
export type UnrealOperation =
  | (TargetedOperation & {
      kind: 'unreal.project';
      action: 'list' | 'status' | 'create' | 'open' | 'adopt' | 'origins';
      name?: string;
      path?: string;
      origins?: string[];
    })
  | UnrealBuildLevelOperation
  | UnrealRunScriptOperation
  | UnrealEditorOperation
  | UnrealToolsOperation
  | UnrealCallOperation
  | UnrealPackageOperation
  | (TargetedOperation & { kind: 'unreal.serve'; action: UnrealServeAction });

/** Packages the target project for the web. A helper that does not report `unrealPackageOptions` ignores both options. */
export type UnrealPackageOperation = TargetedOperation & {
  kind: 'unreal.package';
  release?: boolean;
  mobile?: boolean;
};

/** Lists the tools of the target project's editor. */
export type UnrealToolsOperation = TargetedOperation & { kind: 'unreal.tools'; toolset?: string };

/** Calls one tool of the target project's editor. */
export type UnrealCallOperation = TargetedOperation & {
  kind: 'unreal.call';
  tool: string;
  arguments: Record<string, unknown>;
};

/** The `kind` of every Unreal operation. */
export type UnrealOperationKind = UnrealOperation['kind'];

/**
 * Whether an operation is one of the Unreal operations.
 * @param op - Any bridge operation.
 * @returns True for every `unreal.*` kind.
 */
export function isUnrealOperation(op: BridgeOperation): op is UnrealOperation {
  return op.kind.startsWith('unreal.');
}

/** One Unity project the helper knows, wherever it is (root-stripped: never a full path). */
export interface BridgeUnityProject {
  key: string;
  name: string;

  /** The parent folder's name, only when another Unity project has the same name. */
  folder?: string;
  productGuid?: string;
  unityVersion?: string;
  toolkitVersion?: string;
  pipelineVersion?: string;

  /** Its scene server, once a job has used the project since the helper started. */
  devServer?: BridgeDevServerInfo;
}

/** The local server that serves one Unity project's exported scenes. */
export interface BridgeDevServerInfo {
  running: boolean;
  origin?: string;
  listen?: 'loopback' | 'all';
  scenes?: string[];
}

/**
 * One Unreal Engine installation the helper found (unreal-engine-control T5). `version` is `major.minor.patch`;
 * `association` is what a `.uproject` `EngineAssociation` names it by (`5.9` for a launcher engine, the
 * registration GUID for an Install.ini or registry one, `''` for `--unreal`). An engine below 5.9, or without the
 * Unreal MCP plugin or the toolsets, is `usable: false` with a `reason`; a missing Wasm platform leaves it usable
 * with `hasWasmPlatform: false` (it cannot package web builds — `WASM_MISSING_WARNING`). `root` is the engine
 * folder on the user's computer.
 */
export interface UnrealEngineInfo {
  root: string;
  version: string;
  association: string;
  usable: boolean;
  hasWasmPlatform: boolean;
  hasMcpPlugin: boolean;
  hasToolsets: boolean;
  reason?: string;
}

/** One Unreal project the helper knows, wherever it is (root-stripped: never a full path). */
export interface BridgeUnrealProject {
  name: string;

  /** The parent folder's name, only when another Unreal project has the same name. */
  folder?: string;
  engineAssociation?: string;

  /** Its editor and its web export server, once a job has used the project since the helper started. */
  editor?: BridgeUnrealEditorInfo;
  serve?: BridgeUnrealServeInfo;
}

/** The Unreal Editor the helper drives for one project. */
export interface BridgeUnrealEditorInfo {
  /** `busy` while an editor tool call is in flight. */
  state: 'starting' | 'ready' | 'busy' | 'stopped';

  /** The editor's MCP port on the user's computer. */
  port?: number;

  /** The editor's current MCP session; a new one clears the server's tool catalog for the project (D-P3). */
  sessionId?: string;

  /** The window the bridge opened it with; absent for an editor the user opened. */
  window?: UnrealEditorWindow;
}

/** One Unreal project open in an engine process on the user's computer, as the hello reports it (never a path, D7). */
export type BridgeUnrealOpenEditor = {
  name: string;
  companion: boolean;
  servesMcp: boolean;
  openedBy: 'bridge' | 'user';
  headless: boolean;
};

/** The local server that serves one project's packaged web export. */
export interface BridgeUnrealServeInfo {
  running: boolean;
  origin?: string;
}

/**
 * The Blender the helper uses (validate-desktop-client-bridge T2): its version, whether it is new enough
 * (`MIN_BLENDER_VERSION`), and whether the bridge installed it. Never a path.
 */
export interface BridgeBlenderInfo {
  version: string;
  usable: boolean;
  managed: boolean;

  /** Why it cannot be used, when `usable` is false (e.g. "Blender 4.2.1 is older than 5.3"). */
  reason?: string;
}

/** One Blender project the helper knows, wherever it is (root-stripped: never a full path). */
export interface BridgeBlenderProject {
  name: string;

  /** The parent folder's name, only when another Blender project has the same name. */
  folder?: string;

  /** The server of its `export/` folder, only while it is served. */
  serve?: BridgeBlenderServeInfo;
}

/** The local server that serves one Blender project's `export/` folder. */
export interface BridgeBlenderServeInfo {
  port: number;
}

/** One installed Unity Editor (never its path). */
export interface UnityEditorInfo {
  version: string; // e.g. "6000.7.1f1"
  web: boolean; // it has the Web Build Support module
}

/** What the helper says about itself and the computer on each poll. Names only, never a full path. */
export interface BridgeHello {
  protocol: number; // BRIDGE_PROTOCOL_VERSION
  helperVersion: string;
  os: 'darwin' | 'win32' | 'linux';
  unityCli?: { path: string; version: string };
  unityEditors?: UnityEditorInfo[]; // newest first; absent = unknown (an older helper, or Unity could not list them)
  blender?: BridgeBlenderInfo; // version is the number, e.g. "5.3.1"
  projectsDir: string; // BASENAME only of the folder new Unity projects go to — never a full path
  unityProjects: BridgeUnityProject[]; // every Unity project the helper knows, wherever it is
  scriptsDisabledLocally: boolean; // --no-scripts
  unrealEngines?: UnrealEngineInfo[]; // every engine found, usable or not, in discovery order
  unrealProjects?: BridgeUnrealProject[]; // every Unreal project the helper knows, wherever it is
  unrealOpenEditors?: BridgeUnrealOpenEditor[]; // every engine process with an Unreal project open, by name
  unrealHiddenEditor?: boolean; // whether the hidden editor runs on this computer (D2)
  unrealPackageOptions?: boolean; // it packages with `release` and `mobile`; absent = an older helper, which ignores them
  blenderProjects?: BridgeBlenderProject[]; // every Blender project the helper knows, wherever it is
}

/**
 * The address the helper serves a Blender project's `export/` at.
 * @param port - The port of the project's `serve`.
 * @returns For example `http://localhost:8950/`.
 */
export function blenderServeUrl(port: number): string {
  return `http://localhost:${port}/`;
}

export interface BridgeDispatch {
  jobId: string;
  op: BridgeOperation;
  allowScripts: boolean; // the device's Allow scripts switch (D58, on by default); --no-scripts still wins on the helper
  consentGranted: boolean;
}

export interface BridgeCancel {
  jobId: string;
  cancel: true;
}

export interface BridgePollResponse {
  jobs: BridgeDispatch[];
  cancels: BridgeCancel[];
}

/** The picture formats a job result may carry: Unity captures are PNG; an Unreal Editor tool may answer JPEG. */
export type BridgeImageMimeType = 'image/png' | 'image/jpeg';

/**
 * Whether a value is one of the picture formats a job result may carry.
 * @param value - The `mimeType` the helper sent.
 * @returns True for PNG and JPEG.
 */
export function isBridgeImageMimeType(value: unknown): value is BridgeImageMimeType {
  return value === 'image/png' || value === 'image/jpeg';
}

export interface BridgeResultPayload {
  ok: boolean;
  text: string; // already capped by the helper (capText)
  image?: { base64: string; mimeType: BridgeImageMimeType };
  exitCode?: number;

  /** After create, open, adopt, select or takeover: the name to address the project by from then on. */
  project?: string;
}

export type BridgeJobEvent =
  | { jobId: string; type: 'started' }
  | { jobId: string; type: 'progress'; line: string }
  | { jobId: string; type: 'final'; result: BridgeResultPayload }
  | { jobId: string; type: 'refused'; reason: string }; // helper refused BEFORE running (tier/path/guard) → nothing ran

export type BridgeJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'refused' | 'cancelled';

/** Keep the TAIL; announce truncation. */
export function capText(text: string, max = BRIDGE_MAX_RESULT_CHARS): string {
  return text.length <= max ? text : `…(earlier output truncated)\n${text.slice(text.length - max)}`;
}
