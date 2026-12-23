/**
 * Unity Bridge operation validation — shape checks and the path wall (D20).
 *
 * Spec: `_specs/unity-bridge-local-gltf_spec.md` B4/B6/B7.
 *
 * The Desktop Agent carries a CommonJS port of tiers/validate in `lib/bridge/policy.js` (D3) — change
 * both, and both test tables, together.
 *
 * Every job that works inside a project names it (`target`), and the model's paths are relative to that project:
 * absolute, home-relative, drive-letter and `..` paths are refused here AND again on the
 * user's machine. The one exception (open-anywhere): a project's absolute location for open, adopt, select and
 * takeover, and the absolute parent folder a project is created in — see `isAbsoluteProjectPath`.
 */
import {
  COMPANION_ENGINES,
  ENGINE_LABELS,
  projectOfEngine,
  type CompanionEngine,
  type ProjectCompanion,
} from './companions';
import {
  BRIDGE_MAX_CAPTURE_PX,
  type BlenderCompanionOperation,
  type BridgeOperation,
  type BridgeTarget,
  type UnrealEditorOperation,
  type UnrealOperation,
  type UnrealPackageOperation,
  type UnrealRunScriptOperation,
} from './protocol';
import { isUnityCommandName, UNITY_COMMAND_MESSAGES } from './unity-command-names';

/** Parameters that name a file or folder: 1.x `output-path`, and the legacy keys a 0.x command still sends. */
export const PATH_PARAMS = new Set(['output', 'folder', 'save_path', 'file', 'outputPath', 'output-path']);

/**
 * Param keys a `unity.command` may never carry (D41): they name the Unity CLI's own options, so a model
 * could otherwise turn a parameter into `--yes` or re-point `--project-path`. The helper also passes
 * every param after `--`, where the CLI stops reading options. `timeout` and `format` are NOT here: real
 * commands declare them (`eval`, `run_tests`, `get_serialized_fields`), and after `--` they reach the
 * command, never the CLI.
 */
export const RESERVED_PARAM_KEYS = new Set([
  'yes',
  'project-path',
  'non-interactive',
  'result-only',
  'detach',
  'project',
]);

const MAX_SOURCE_CHARS = 200_000;
const MAX_CLI_ARG_CHARS = 512;
const MAX_BLENDER_PATHS = 32;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SCRIPT_ENTRY = /^[A-Za-z_][\w.]*\.[A-Za-z_]\w*$/;

/**
 * A Unity project folder name inside the helper's projects folder (D54). Never a path; never contains '..';
 * never ends in a dot or a space (Windows silently rewrites those, so the folder would not be the one named).
 */
export const PROJECT_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 _.-]{0,62}[A-Za-z0-9_-])?$/;

const PROJECT_ACTIONS = new Set(['list', 'open', 'create']);

/**
 * A companion Unreal project name (unreal-engine-control T5): a letter, then up to 19 letters or digits. Unreal
 * uses it as the module and target name, so nothing else is safe.
 */
export const UNREAL_PROJECT_NAME = /^[A-Za-z][A-Za-z0-9]{0,19}$/;

/**
 * An editor tool or toolset name as the editor's listing gives it: dotted identifiers, such as
 * `EditorToolset.LevelToolset.SpawnActor` or the top-level `list_toolsets`.
 */
export const UNREAL_TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** The longest editor tool or toolset name the bridge relays. */
export const MAX_UNREAL_TOOL_NAME_CHARS = 256;

/** The most web origins one `unreal.project` may write into the project's `AllowedOrigins`. */
export const MAX_UNREAL_ORIGINS = 16;

/** The longest absolute project path (a `.uproject`, a project folder or a create parent) the bridge accepts. */
export const MAX_UNREAL_PATH_CHARS = 1024;

/**
 * Folders a project is never created straight into, as their trailing separators are trimmed: a drive root (`/`,
 * `C:`), a network share root, the folder of every home (`/Users`, `/home`, `C:\Users`) and one user's home itself.
 * The helper's `ROOT_OR_HOME_FOLDERS`, pattern for pattern.
 */
const ROOT_OR_HOME_FOLDERS: readonly RegExp[] = [
  /^$/,
  /^[A-Za-z]:$/,
  /^\\\\[^\\/]+([\\/][^\\/]+)?$/,
  /^\/root$/,
  /^(\/|[A-Za-z]:[\\/])(Users|home)$/i,
  /^(\/|[A-Za-z]:[\\/])(Users|home)[\\/][^\\/]+$/i,
];

/** The largest editor tool call, as JSON, the bridge relays. */
export const MAX_UNREAL_ARGUMENTS_CHARS = 200_000;

const UNREAL_PROJECT_ACTIONS: ReadonlySet<string> = new Set([
  'list',
  'status',
  'create',
  'open',
  'adopt',
  'origins',
  'build_level',
  'run_script',
]);
const UNREAL_EDITOR_ACTIONS: ReadonlySet<string> = new Set(['status', 'start', 'stop', 'switch', 'takeover']);

/** The windows an editor the bridge launches may open with (D6). */
const UNREAL_EDITOR_WINDOWS: ReadonlySet<string> = new Set(['hidden', 'visible']);

/** The modes of a `build_level` scene: start the level again from empty, or keep its actors. */
const UNREAL_SCENE_MODES: ReadonlySet<string> = new Set(['replace', 'edit']);

/** The longest `build_level` scene, in characters of JSON. */
export const MAX_UNREAL_SCENE_CHARS = 200_000;

/** The shortest `run_script` timeout, in seconds. */
const MIN_UNREAL_SCRIPT_TIMEOUT_S = 10;

/** The longest `run_script` timeout, in seconds. */
const MAX_UNREAL_SCRIPT_TIMEOUT_S = 3600;

/** The longest project name `takeover` accepts. */
const MAX_UNREAL_TAKEOVER_NAME_CHARS = 64;

/** The Shared contract's sentence for a `build_level` with no scene object, or a level outside `/Game/`. */
export const UNREAL_SCENE_NEEDED =
  'unreal_project build_level needs a scene object whose "level" is a /Game/ path, e.g. "/Game/Maps/Lvl_Arena".';

/** The Shared contract's sentence for a `window` other than `hidden` or `visible`. */
export const UNREAL_WINDOW_INVALID = 'unreal_editor window must be hidden or visible.';

/** The Shared contract's sentence for a `switch` sent without a window. */
export const UNREAL_SWITCH_NEEDS_WINDOW = 'unreal_editor switch needs window "hidden" or "visible".';

const UNREAL_SERVE_ACTIONS = new Set(['start', 'stop', 'status']);
const BLENDER_SETUP_ACTIONS: ReadonlySet<string> = new Set(['status', 'install', 'update', 'remove']);
const BLENDER_PROJECT_ACTIONS: ReadonlySet<string> = new Set(['list', 'create', 'adopt', 'select']);
const BLENDER_SERVE_ACTIONS: ReadonlySet<string> = new Set(['start', 'stop', 'status']);

export function isValidProjectName(name: unknown): boolean {
  return typeof name === 'string' && PROJECT_NAME.test(name) && !name.includes('..');
}

/** true for '/x', '\\x', '~/x', 'C:\\x', 'C:/x', or any value with a '..' path segment. */
export function isUnsafePath(value: string): boolean {
  if (value.startsWith('/') || value.startsWith('\\') || value.startsWith('~')) {
    return true;
  }

  // A drive root or a drive path ('C:', 'C:/x', 'C:\\x') — never any 'x:' prefix ('t:Texture' is a search).
  if (/^[A-Za-z]:([\\/]|$)/.test(value)) {
    return true;
  }

  return value.split(/[\\/]/).some((segment) => segment === '..');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

function isIntegerIn(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function checkSource(source: unknown): string | null {
  if (typeof source !== 'string' || source.length === 0) {
    return 'The script source is empty — pass the full script text.';
  }

  if (source.length > MAX_SOURCE_CHARS) {
    return `The script source is ${source.length} characters; the limit is ${MAX_SOURCE_CHARS}.`;
  }

  return null;
}

function checkPathList(label: string, list: unknown): string | null {
  if (!Array.isArray(list) || list.length > MAX_BLENDER_PATHS || list.some((item) => typeof item !== 'string')) {
    return `${label} must be a list of at most ${MAX_BLENDER_PATHS} project-relative paths.`;
  }

  const unsafe = (list as string[]).find(isUnsafePath);

  if (unsafe !== undefined) {
    return `${label} contains "${unsafe}" — use a project-relative path (no leading /, \\, ~, drive letter or "..").`;
  }

  return null;
}

/** The start of an absolute path: `/`, `C:\`, `C:/` or `\\`. Not `//`: `//Users/me` would pass the home-folder check. */
const ABSOLUTE_PATH_START = /^(?:[A-Za-z]:[\\/]|\/|\\{1,2})/;

/** Path parts that name no folder. A path holding one could be padded until its real end is out of the user's sight. */
const PADDING_SEGMENTS: readonly string[] = ['', '.', '..'];

/**
 * Whether a value is an absolute path on macOS, Linux or Windows, of a sane length, with no `.`, `..` or empty part —
 * the only shape of a path the model may send, and only as a project's location or a parent folder for create
 * (open-anywhere). One trailing separator is allowed. The helper's `isAbsoluteProjectPath`.
 * @param value - The candidate path.
 * @returns True for `/…`, `C:\…`, `C:/…` or a `\\server\share` path that names at least one folder.
 */
export function isAbsoluteProjectPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_UNREAL_PATH_CHARS || value.includes('\0')) {
    return false;
  }

  const start = ABSOLUTE_PATH_START.exec(value)?.[0];

  if (start === undefined) {
    return false;
  }

  const segments = value
    .slice(start.length)
    .replace(/[\\/]$/, '')
    .split(/[\\/]/);

  return !segments.some((segment) => PADDING_SEGMENTS.includes(segment));
}

/**
 * Whether a folder is a drive root, a network share root, the folder of every home or one user's home itself — a
 * folder a new project must never be created straight into. It reads the path's shape only.
 * @param folder - An absolute folder path.
 * @returns True for `/`, `C:\`, `\\server\share`, `/Users`, `/Users/me`, `/home/me`, `C:\Users\me` and the like.
 */
function isRootOrHomeFolder(folder: string): boolean {
  const trimmed = folder.replace(/[\\/]+$/, '');

  return ROOT_OR_HOME_FOLDERS.some((pattern) => pattern.test(trimmed));
}

/**
 * Whether a value may be the parent folder a project is created in: an absolute project path that is no drive root
 * and no home folder itself.
 * @param value - The candidate folder.
 * @returns True for a folder `create` may make the project in.
 */
export function isCreateParentPath(value: unknown): boolean {
  return isAbsoluteProjectPath(value) && !isRootOrHomeFolder(value);
}

/**
 * The model-facing sentence for a create `path` that may not be a parent folder (the helper's
 * `createParentSentence`).
 * @param toolName - The tool, e.g. `unreal_project`.
 * @returns The sentence.
 */
function createParentSentence(toolName: string): string {
  return `${toolName} create path must be the absolute path of the folder to create the project in — not a drive root or a home folder itself.`;
}

/**
 * Whether a value is the absolute path of a `.uproject` file — for adopt, open and takeover.
 * @param value - The candidate path.
 * @returns True for `/…/Name.uproject`, `C:\…\Name.uproject`, `C:/…/Name.uproject` or a `\\server\share` path.
 */
export function isAbsoluteUprojectPath(value: unknown): value is string {
  return isAbsoluteProjectPath(value) && value.toLowerCase().endsWith('.uproject');
}

/**
 * Whether a value is a web origin — `http(s)://host[:port]`, nothing after it (a trailing `/` is tolerated).
 * @param value - The candidate origin.
 * @returns True for an origin such as `https://mygame.example.com`.
 */
export function isWebOrigin(value: unknown): boolean {
  // The URL parser accepts a `*` host label; a subdomain pattern is `isWebOriginPattern`'s, never an exact origin.
  if (typeof value !== 'string' || value.includes('*')) {
    return false;
  }

  try {
    const url = new URL(value);
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:';

    return isHttp && url.origin === value.replace(/\/$/, '');
  } catch {
    return false;
  }
}

/**
 * A subdomain origin pattern: `https://*.` then a domain of two or more dot-separated labels, with no port, path or
 * trailing slash (D1).
 */
const WEB_ORIGIN_PATTERN = /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

/**
 * Whether a value is a subdomain origin pattern such as `https://*.webcontainer-api.io`, which covers every preview
 * host of a WebContainer build (D1). The domain needs at least one dot; a port or path is refused.
 * @param value - The candidate pattern.
 * @returns True for `https://*.<domain>`; false for `*`, `https://*`, `https://*.com` or a pattern with a port or path.
 */
export function isWebOriginPattern(value: unknown): boolean {
  return typeof value === 'string' && WEB_ORIGIN_PATTERN.test(value);
}

/**
 * Whether a value is a dotted editor tool or toolset name of a sane length.
 * @param value - The candidate name.
 * @returns True for a name the editor's listing could give.
 */
export function isUnrealToolName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_UNREAL_TOOL_NAME_CHARS && UNREAL_TOOL_NAME.test(value);
}

/**
 * Checks an `unreal.project` operation (the helper's `validateUnrealProject`, sentence for sentence).
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealProject(op: Extract<UnrealOperation, { kind: 'unreal.project' }>): string | null {
  if (typeof op.action !== 'string' || !UNREAL_PROJECT_ACTIONS.has(op.action)) {
    return 'unreal_project action must be list, status, create, open, adopt, origins, build_level or run_script.';
  }

  if (op.action === 'build_level') {
    return validateUnrealScene(op.scene);
  }

  if (op.action === 'run_script') {
    return validateUnrealScript(op);
  }

  const opensByPath = op.action === 'open' && op.path !== undefined;

  if (opensByPath && !isAbsoluteUprojectPath(op.path)) {
    return 'unreal_project open path must be the absolute path of a .uproject file.';
  }

  if (op.action === 'open' && !opensByPath && typeof op.name === 'string' && op.name !== '') {
    return isProjectReference(op.name) ? null : unknownProjectSentence('unreal', op.name);
  }

  const needsName = (op.action === 'create' || op.action === 'open') && !opensByPath;

  if (needsName && (typeof op.name !== 'string' || !UNREAL_PROJECT_NAME.test(op.name))) {
    return `The Unreal project name "${op.name ?? ''}" is not valid — start with a letter, then use at most 19 letters or digits.`;
  }

  if (op.action === 'create' && op.path !== undefined && !isCreateParentPath(op.path)) {
    return createParentSentence('unreal_project');
  }

  if (op.action === 'adopt' && !isAbsoluteUprojectPath(op.path)) {
    return 'unreal_project adopt needs the absolute path of an existing .uproject file.';
  }

  const checksOrigins = op.action === 'origins' || op.origins !== undefined;
  const origins: unknown = op.origins;
  const isOriginEntry = (origin: unknown): boolean => isWebOrigin(origin) || isWebOriginPattern(origin);
  const validOrigins =
    Array.isArray(origins) &&
    origins.length > 0 &&
    origins.length <= MAX_UNREAL_ORIGINS &&
    origins.every(isOriginEntry);

  if (checksOrigins && !validOrigins) {
    return `unreal_project origins needs a list of 1 to ${MAX_UNREAL_ORIGINS} web origins such as "https://example.com".`;
  }

  return null;
}

/**
 * Checks a `build_level` scene (the helper's `validateUnrealScene`, sentence for sentence). Only `level` and `mode`
 * are checked here; `build_level.py` checks the rest of the scene.
 * @param scene - The scene the model sent.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealScene(scene: unknown): string | null {
  const level = isPlainObject(scene) ? scene.level : undefined;

  if (!isPlainObject(scene) || typeof level !== 'string' || !level.startsWith('/Game/')) {
    return UNREAL_SCENE_NEEDED;
  }

  if (scene.mode !== undefined && !UNREAL_SCENE_MODES.has(scene.mode as string)) {
    return 'unreal_project build_level scene mode must be replace or edit.';
  }

  if (JSON.stringify(scene).length > MAX_UNREAL_SCENE_CHARS) {
    return `unreal_project build_level scene must be at most ${MAX_UNREAL_SCENE_CHARS} characters of JSON.`;
  }

  return null;
}

/**
 * Checks a `run_script` operation (the helper's `validateUnrealScript`): the shared script-source check, then the
 * timeout.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealScript(op: UnrealRunScriptOperation): string | null {
  const sourceError = checkSource(op.source);

  if (sourceError) {
    return sourceError;
  }

  const timeoutInRange = isIntegerIn(op.timeoutSeconds, MIN_UNREAL_SCRIPT_TIMEOUT_S, MAX_UNREAL_SCRIPT_TIMEOUT_S);

  if (op.timeoutSeconds !== undefined && !timeoutInRange) {
    return `The Unreal script timeoutSeconds must be a whole number between ${MIN_UNREAL_SCRIPT_TIMEOUT_S} and ${MAX_UNREAL_SCRIPT_TIMEOUT_S}.`;
  }

  return null;
}

/**
 * Checks an `unreal.editor` operation (the helper's `validateUnrealEditor`, sentence for sentence): its action, the
 * window of `start` and `switch` (D6), and the project `takeover` names (D7).
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealEditor(op: UnrealEditorOperation): string | null {
  if (typeof op.action !== 'string' || !UNREAL_EDITOR_ACTIONS.has(op.action)) {
    return 'unreal_editor action must be status, start, stop, switch or takeover.';
  }

  const fields = op as { action: string; window?: unknown; name?: unknown; path?: unknown };

  if (fields.action === 'switch' && fields.window === undefined) {
    return UNREAL_SWITCH_NEEDS_WINDOW;
  }

  const takesWindow = fields.action === 'start' || fields.action === 'switch';

  if (takesWindow && fields.window !== undefined && !UNREAL_EDITOR_WINDOWS.has(fields.window as string)) {
    return UNREAL_WINDOW_INVALID;
  }

  if (fields.action !== 'takeover') {
    return null;
  }

  if (fields.name !== undefined && !isTakeoverName(fields.name)) {
    return 'unreal_editor takeover name must be the project name the bridge status lists.';
  }

  if (fields.path !== undefined && !isAbsoluteUprojectPath(fields.path)) {
    return 'unreal_editor takeover path must be the absolute path of a .uproject file.';
  }

  return null;
}

/**
 * Whether a value can be a project name from the bridge status: 1 to 64 characters, with no path separator.
 * @param name - The candidate name.
 * @returns True for a name `takeover` may resolve.
 */
function isTakeoverName(name: unknown): name is string {
  return (
    typeof name === 'string' && name.length > 0 && name.length <= MAX_UNREAL_TAKEOVER_NAME_CHARS && !/[\\/]/.test(name)
  );
}

/**
 * Checks an `unreal.call` operation: an exact tool name and a JSON object of arguments.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealCall(op: Extract<UnrealOperation, { kind: 'unreal.call' }>): string | null {
  if (!isUnrealToolName(op.tool)) {
    return 'unreal_call needs the exact name of an Unreal Editor tool — call unreal_tools to list them.';
  }

  if (!isPlainObject(op.arguments)) {
    return 'The unreal_call arguments must be a JSON object.';
  }

  const argumentsLength = JSON.stringify(op.arguments).length;

  if (argumentsLength > MAX_UNREAL_ARGUMENTS_CHARS) {
    return `The unreal_call arguments are ${argumentsLength} characters as JSON; the limit is ${MAX_UNREAL_ARGUMENTS_CHARS}.`;
  }

  return null;
}

/**
 * Checks an `unreal.package` operation: `release` and `mobile` are booleans when present.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealPackage(op: UnrealPackageOperation): string | null {
  if (op.release !== undefined && typeof op.release !== 'boolean') {
    return 'unreal_package release must be true or false.';
  }

  if (op.mobile !== undefined && typeof op.mobile !== 'boolean') {
    return 'unreal_package mobile must be true or false.';
  }

  return null;
}

/**
 * Checks one of the Unreal operations (unreal-engine-control T5/T7) — the helper's `policy.js` rules, with the
 * same sentences. The server also refuses a `..` segment in an adopt path and an oversized argument object.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateUnrealOperation(op: UnrealOperation): string | null {
  switch (op.kind) {
    case 'unreal.project':
      return validateUnrealProject(op);
    case 'unreal.editor':
      return validateUnrealEditor(op);
    case 'unreal.tools':
      return op.toolset === undefined || isUnrealToolName(op.toolset)
        ? null
        : 'unreal_tools toolset must be a toolset name from the tool listing.';
    case 'unreal.call':
      return validateUnrealCall(op);
    case 'unreal.serve':
      return UNREAL_SERVE_ACTIONS.has(op.action) ? null : 'unreal_serve action must be start, stop or status.';
    case 'unreal.package':
      return validateUnrealPackage(op);
    default:
      return null;
  }
}

/**
 * Checks a `blender.setup` operation (the helper's `validateBlenderOperation`, sentence for sentence).
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateBlenderSetup(op: Extract<BlenderCompanionOperation, { kind: 'blender.setup' }>): string | null {
  if (typeof op.action !== 'string' || !BLENDER_SETUP_ACTIONS.has(op.action)) {
    return 'blender_setup action must be status, install, update or remove.';
  }

  if (op.replaceUserInstall !== undefined && typeof op.replaceUserInstall !== 'boolean') {
    return 'blender_setup replaceUserInstall must be true or false.';
  }

  return null;
}

/**
 * Checks a `blender.project` operation: a known action; for create a Blender project name (a letter, then up to 19
 * letters or digits — the Unreal companion's rule) and an optional parent folder; for select the name of a project the
 * bridge knows; for adopt a Blender project name; and for both an absolute project folder instead (open-anywhere).
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateBlenderProject(op: Extract<BlenderCompanionOperation, { kind: 'blender.project' }>): string | null {
  if (typeof op.action !== 'string' || !BLENDER_PROJECT_ACTIONS.has(op.action)) {
    return 'blender_project action must be list, create, adopt or select.';
  }

  if (op.action === 'list') {
    return null;
  }

  if (op.action === 'create' && op.path !== undefined && !isCreateParentPath(op.path)) {
    return createParentSentence('blender_project');
  }

  if (op.action !== 'create' && op.path !== undefined) {
    return isAbsoluteProjectPath(op.path)
      ? null
      : `blender_project ${op.action} path must be the absolute path of a project folder.`;
  }

  if (op.action === 'select' && typeof op.name === 'string' && op.name !== '') {
    return isProjectReference(op.name) ? null : unknownProjectSentence('blender', op.name);
  }

  if (typeof op.name !== 'string' || !UNREAL_PROJECT_NAME.test(op.name)) {
    const shownName = op.name === undefined ? '' : op.name;

    return `The Blender project name "${shownName}" is not valid — start with a letter, then use at most 19 letters or digits.`;
  }

  return null;
}

/**
 * Checks one of the Blender companion operations (validate-desktop-client-bridge T4) — the helper's `policy.js`
 * rules, with the same sentences. (`blender.script` is checked with the other script kinds.)
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateBlenderOperation(op: BlenderCompanionOperation): string | null {
  switch (op.kind) {
    case 'blender.setup':
      return validateBlenderSetup(op);
    case 'blender.project':
      return validateBlenderProject(op);
    case 'blender.serve':
      return typeof op.action === 'string' && BLENDER_SERVE_ACTIONS.has(op.action)
        ? null
        : 'blender_serve action must be start, stop or status.';
    default:
      return null;
  }
}

/** The longest project reference a target or an open-by-name accepts. */
export const MAX_PROJECT_REFERENCE_CHARS = 256;

/** What a job that works inside a project is told when it names none. */
export const MISSING_TARGET =
  'This job does not say which project to run in — name the project, or open or create one first.';

/**
 * Whether a value can name a project the bridge knows: its name, or `<folder>/<name>` when two share one. Any
 * characters a folder may have are allowed, because the user can open a project of any name by its path — but never a
 * path itself.
 * @param value - The candidate name.
 * @returns True for a reference the helper may look up.
 */
export function isProjectReference(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PROJECT_REFERENCE_CHARS) {
    return false;
  }

  if (isUnsafePath(value) || value.includes('\\') || value.includes('\0')) {
    return false;
  }

  return value.split('/').every((segment) => segment.trim().length > 0);
}

/**
 * The refusal of a project name the bridge does not know — and of a path used as a name.
 * @param engine - The engine the project was looked for in.
 * @param name - The name as it was given.
 * @returns The sentence (the helper's, word for word).
 */
export function unknownProjectSentence(engine: CompanionEngine, name: string): string {
  const shownName = name.slice(0, MAX_PROJECT_REFERENCE_CHARS);

  return `There is no ${ENGINE_LABELS[engine]} project named "${shownName}" that the bridge knows — open it once by its path, or create it.`;
}

/**
 * A game's companion from data nobody checked: `.btk/project.json`, which the user can edit, or a browser's request.
 * @param value - The companion as it was read.
 * @returns The companion, or undefined when it does not name a project — a damaged one counts as none.
 */
export function parseProjectCompanion(value: unknown): ProjectCompanion | undefined {
  const { engine: engineName, project } = (value ?? {}) as { engine?: unknown; project?: unknown };
  const engine = COMPANION_ENGINES.find((candidate) => candidate === engineName);

  return engine && isProjectReference(project) ? { engine, project } : undefined;
}

/** The operations that work inside a Unity project. */
const UNITY_PROJECT_KINDS: ReadonlySet<string> = new Set([
  'unity.list',
  'unity.command',
  'unity.cli',
  'unity.script',
  'unity.capture',
  'unity.editor',
  'devserver.start',
  'devserver.status',
]);

/** The `unreal.project` actions that name their project themselves, or need none. */
const UNREAL_PROJECT_ACTIONS_WITHOUT_TARGET: ReadonlySet<string> = new Set(['list', 'create', 'open', 'adopt']);

/**
 * The engines whose projects an operation can work in.
 * @param op - The operation.
 * @returns The engines, or an empty list for an operation that does not work inside a named project.
 */
export function targetEnginesOf(op: BridgeOperation): readonly CompanionEngine[] {
  if (UNITY_PROJECT_KINDS.has(op.kind)) {
    return ['unity'];
  }

  switch (op.kind) {
    case 'blender.script':
      return COMPANION_ENGINES;
    case 'blender.serve':
      return ['blender'];
    case 'unreal.project':
      return UNREAL_PROJECT_ACTIONS_WITHOUT_TARGET.has(op.action) ? [] : ['unreal'];
    case 'unreal.editor':
      return op.action === 'takeover' ? [] : ['unreal'];
    case 'unreal.tools':
    case 'unreal.call':
    case 'unreal.package':
    case 'unreal.serve':
      return ['unreal'];
    default:
      return [];
  }
}

/**
 * Whether an operation must name the project it works in. `unity.cli` need not: some of its commands work on no
 * project (`unity editors list`).
 * @param op - The operation.
 * @returns True when a job without a target is refused.
 */
export function requiresTarget(op: BridgeOperation): boolean {
  return op.kind !== 'unity.cli' && targetEnginesOf(op).length > 0;
}

/**
 * Checks the project an operation names: there is one when the operation needs it, its engine can run the operation,
 * and its name is a name. Whether the project exists is the helper's to say.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateTarget(op: BridgeOperation): string | null {
  const engines = targetEnginesOf(op);

  if (engines.length === 0) {
    return null;
  }

  const target = (op as { target?: Partial<BridgeTarget> }).target;

  if (target === undefined && !requiresTarget(op)) {
    return null;
  }

  const engine = COMPANION_ENGINES.find((candidate) => candidate === target?.engine);

  if (!engine || typeof target?.project !== 'string' || target.project.trim() === '') {
    return MISSING_TARGET;
  }

  if (!engines.includes(engine)) {
    return `This job runs in ${projectOfEngine(engines[0])}, not in ${projectOfEngine(engine)}.`;
  }

  return isProjectReference(target.project) ? null : unknownProjectSentence(engine, target.project);
}

/**
 * Checks an operation before it is dispatched: the project it names, then its own fields.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
export function validateOperation(op: BridgeOperation): string | null {
  return validateTarget(op) ?? validateFields(op);
}

/**
 * Checks an operation's own fields, apart from the project it names.
 * @param op - The operation.
 * @returns A sentence for the model, or null when valid.
 */
function validateFields(op: BridgeOperation): string | null {
  switch (op.kind) {
    case 'unreal.project':
    case 'unreal.editor':
    case 'unreal.tools':
    case 'unreal.call':
    case 'unreal.package':
    case 'unreal.serve':
      return validateUnrealOperation(op);

    case 'blender.setup':
    case 'blender.project':
    case 'blender.serve':
      return validateBlenderOperation(op);

    case 'unity.command': {
      // A 1.x grouped name or a 0.x flat name; the tiers and the helper normalise a flat name before it runs.
      if (!isUnityCommandName(op.name)) {
        return UNITY_COMMAND_MESSAGES.invalidName;
      }

      if (!isPlainObject(op.params)) {
        return 'The command params must be a JSON object.';
      }

      for (const [key, value] of Object.entries(op.params)) {
        if (!PARAM_KEY.test(key)) {
          return `The command parameter name "${key}" is not valid — use the parameter names unity_list_commands shows.`;
        }

        if (RESERVED_PARAM_KEYS.has(key)) {
          return `The command parameter "${key}" is not allowed — it is reserved for the Desktop Client Bridge itself.`;
        }

        if (PATH_PARAMS.has(key) && typeof value === 'string' && isUnsafePath(value)) {
          return `The "${key}" path "${value}" is not allowed — use a Unity-project-relative path (for scratch output, .bridge/out/…).`;
        }
      }

      return null;
    }

    case 'unity.cli': {
      if (!Array.isArray(op.args)) {
        return 'The Unity CLI arguments must be a list of strings.';
      }

      for (const arg of op.args) {
        if (typeof arg !== 'string' || arg.length > MAX_CLI_ARG_CHARS) {
          return `Every Unity CLI argument must be a string of at most ${MAX_CLI_ARG_CHARS} characters.`;
        }

        if (arg.includes('\0')) {
          return 'A Unity CLI argument may not contain a NUL character.';
        }

        if (isUnsafePath(arg)) {
          return `The Unity CLI argument "${arg}" is not allowed — use a Unity-project-relative path.`;
        }
      }

      return null;
    }

    case 'unity.script': {
      const sourceError = checkSource(op.source);

      if (sourceError) {
        return sourceError;
      }

      if (typeof op.entry !== 'string' || !SCRIPT_ENTRY.test(op.entry)) {
        return 'The script entry must be a static method written as Class.Method (for example "BridgeScript.Run").';
      }

      return null;
    }

    case 'unity.capture': {
      if (!isIntegerIn(op.width, 64, BRIDGE_MAX_CAPTURE_PX) || !isIntegerIn(op.height, 64, BRIDGE_MAX_CAPTURE_PX)) {
        return `The capture width and height must be whole numbers between 64 and ${BRIDGE_MAX_CAPTURE_PX}.`;
      }

      return null;
    }

    case 'blender.script': {
      const sourceError = checkSource(op.source);

      if (sourceError) {
        return sourceError;
      }

      const inputsError = checkPathList('inputs', op.inputs);

      if (inputsError) {
        return inputsError;
      }

      const outputsError = checkPathList('outputs', op.outputs);

      if (outputsError) {
        return outputsError;
      }

      if (!isIntegerIn(op.timeoutSeconds, 10, 3600)) {
        return 'The Blender timeoutSeconds must be a whole number between 10 and 3600.';
      }

      return null;
    }

    case 'devserver.start': {
      if (op.port !== undefined && !isIntegerIn(op.port, 1025, 65535)) {
        return 'The dev server port must be a whole number between 1025 and 65535.';
      }

      return null;
    }

    case 'unity.project': {
      if (typeof op.action !== 'string' || !PROJECT_ACTIONS.has(op.action)) {
        return 'unity_project action must be list, open or create.';
      }

      if (op.action === 'list') {
        return null;
      }

      if (op.action === 'open' && op.path !== undefined) {
        return isAbsoluteProjectPath(op.path)
          ? null
          : 'unity_project open path must be the absolute path of a Unity project folder.';
      }

      if (op.action === 'create' && op.path !== undefined && !isCreateParentPath(op.path)) {
        return createParentSentence('unity_project');
      }

      if (op.name === undefined || op.name === null || op.name === '') {
        return `unity_project needs a project name for ${op.action}.`;
      }

      // `open` takes any project the bridge knows, whatever its folder is called; `create` names a new one.
      if (op.action === 'open') {
        return isProjectReference(op.name) ? null : unknownProjectSentence('unity', String(op.name));
      }

      if (!isValidProjectName(op.name)) {
        return `The Unity project name "${op.name}" is not valid — use letters, numbers, spaces, dots, dashes or underscores.`;
      }

      if (op.babylonToolkit !== undefined && typeof op.babylonToolkit !== 'boolean') {
        return 'babylonToolkit must be true or false.';
      }

      return null;
    }

    default:
      return null;
  }
}
