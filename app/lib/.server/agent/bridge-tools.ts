/**
 * Desktop Client Bridge tools (SPEC §4.17, D17, D21) — the model-facing half of the bridge: the Unity tools, the
 * Blender tools (`blender_run_script`, and `blender_setup` / `blender_project` / `blender_serve` of
 * validate-desktop-client-bridge T4), and the six Unreal tools of unreal-engine-control D-P2 (`unreal_call` names an editor tool exactly, the
 * `mcp_call` pattern, so the editor's tools are never declared one by one).
 *
 * Each tool builds a `BridgeOperation` and hands it to `runBridgeOperation` (`bridge/service.ts`), which
 * owns everything that matters: validation, the tier (consent / scripts / refused) and dispatch to the
 * user's helper. Bridge operations are not billed per operation (D53).
 *
 * 🔴 **Never fatal.** Every parameter is optional in zod and validated in `execute` — a schema rejection
 * kills a paid generation after the tokens are spent (`tools.ts`). A missing value comes back as a
 * sentence the model can act on, and nothing is dispatched.
 *
 * Offered only in toolset `'all'` on a turn where one of the user's paired devices is present
 * (`resolveBridgeTurn`, D19/D54) — never on a discuss (Plan) turn or the first build turn (D18).
 *
 * Every tool that works inside a project takes an optional `project`: the name of any project the helper knows,
 * wherever it is. Without one the call works in the game's own companion (`bridge/targets.ts`).
 */
import { tool } from 'ai';
import { z } from 'zod';
import { COMPANION_ENGINES, type CompanionEngine } from '~/lib/bridge/companions';
import type { BridgeImageMimeType, BridgeOperation, UnrealEditorWindow, UnrealSceneFile } from '~/lib/bridge/protocol';
import {
  isProjectReference,
  isValidProjectName,
  UNREAL_SCENE_NEEDED,
  UNREAL_SWITCH_NEEDS_WINDOW,
  UNREAL_WINDOW_INVALID,
} from '~/lib/bridge/validate';
import {
  jobControl,
  runBridgeOperation,
  type BridgeRunContext,
  type BridgeToolOutcome,
} from '~/lib/.server/bridge/service';
import type { RequestedProject } from '~/lib/.server/bridge/targets';

type ToolOptions = { toolCallId: string; abortSignal?: AbortSignal };

const needs = (toolName: string, param: string, what: string) => `${toolName} needs ${param} — ${what}.`;

/** Only `unity_capture` and `unreal_call` return a picture; everything else answers in text. */
const asText = (outcome: BridgeToolOutcome): string => (typeof outcome === 'string' ? outcome : outcome.text);

/**
 * A tool result with a picture, as the model receives it: the image as a real vision part, then the text.
 * @param outcome - What the bridge answered.
 * @returns The result content parts.
 */
function toImageAndText(
  outcome: BridgeToolOutcome,
): Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: BridgeImageMimeType }> {
  if (typeof outcome === 'string') {
    return [{ type: 'text', text: outcome }];
  }

  return [
    { type: 'image', data: outcome.image.base64, mimeType: outcome.image.mimeType },
    { type: 'text', text: outcome.text },
  ];
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/*
 * 🔴 NO `z.enum`, NO bare `z.number()` / `z.boolean()` in these schemas (D17). The AI SDK enforces the
 * schema BEFORE `execute` runs, and a violation kills a generation the user has already paid for — a
 * model sending `"Game"` or `"1024"` is ordinary, not exotic. So choices are strings normalised here,
 * numbers and booleans also accept their string spellings, and anything unusable is a sentence.
 */
const numberish = () => z.union([z.number(), z.string()]).optional();
const booleanish = () => z.union([z.boolean(), z.string()]).optional();

const oneOf = (toolName: string, param: string, allowed: readonly string[]) =>
  `${toolName} ${param} must be one of: ${allowed.join(', ')}.`;

/** undefined/blank → the default; a case-insensitive match → the canonical value; anything else → null. */
function choice<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return fallback;
  }

  const wanted = String(value).trim().toLowerCase();

  return allowed.find((option) => option === wanted) ?? null;
}

/** undefined/blank → the default; a finite number or numeric string → the number; anything else → null. */
function numberArg(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return fallback;
  }

  const parsed = typeof value === 'number' ? value : Number(String(value).trim());

  return Number.isFinite(parsed) ? parsed : null;
}

/** undefined → undefined; a boolean or "true"/"false" → the boolean; anything else → null. */
function booleanArg(value: unknown): boolean | undefined | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return undefined;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  const wanted = String(value).trim().toLowerCase();

  return wanted === 'true' ? true : wanted === 'false' ? false : null;
}

/** A list of strings, or a string holding a JSON array (or, for `splitWords`, space-separated words). */
const stringListish = () => z.union([z.array(z.unknown()), z.string()]).optional();

function stringList(value: unknown, splitWords: boolean): string[] | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }

  let list: unknown = value;

  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!trimmed) {
      return undefined;
    }

    try {
      list = JSON.parse(trimmed);
    } catch {
      list = splitWords ? trimmed.split(/\s+/) : [trimmed];
    }
  }

  return Array.isArray(list) && list.every((item) => typeof item === 'string') ? (list as string[]) : null;
}

/** A JSON object, or a string holding one. */
function objectArg(value: unknown): Record<string, unknown> | undefined | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return undefined;
  }

  let parsed: unknown = value;

  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }

  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

const notANumber = (toolName: string, param: string) => `${toolName} ${param} must be a number.`;

const VIEWS = ['game', 'scene'] as const;
const DEV_SERVER_ACTIONS = ['start', 'status'] as const;
const EDITOR_ACTIONS = ['status', 'open', 'close'] as const;
const JOB_ACTIONS = ['status', 'wait', 'cancel'] as const;
const PROJECT_ACTIONS = ['list', 'open', 'create'] as const;
const UNREAL_PROJECT_ACTIONS = [
  'list',
  'status',
  'create',
  'open',
  'adopt',
  'origins',
  'build_level',
  'run_script',
] as const;
const UNREAL_EDITOR_ACTIONS = ['status', 'start', 'stop', 'switch', 'takeover'] as const;

/** The default timeout of an Unreal editor script, in seconds (the helper's default too). */
const UNREAL_SCRIPT_DEFAULT_TIMEOUT_S = 600;
const UNREAL_SERVE_ACTIONS = ['status', 'start', 'stop'] as const;
const BLENDER_SETUP_ACTIONS = ['status', 'install', 'update', 'remove'] as const;
const BLENDER_PROJECT_ACTIONS = ['list', 'create', 'adopt', 'select'] as const;
const BLENDER_SERVE_ACTIONS = ['status', 'start', 'stop'] as const;

/** Where a Blender script's declared paths are resolved — said once, in every place that names them. */
export const BLENDER_PATHS_RELATIVE_TO = 'relative to the project the script runs in';

/**
 * The `name` argument of `unity_command`, shared with the managed engine's declaration so the two never differ: a
 * Unity Pipeline 1.1.0 name, group then verb.
 */
export const UNITY_COMMAND_NAME_DESCRIPTION = 'The command name, group then verb, e.g. "gameobject set_transform".';

/** How every project-scoped tool says which project it works in — one sentence, in every such description. */
const WORKS_IN_PROJECT =
  "Works in the project you name with project, wherever it is on the computer; without project, in this game's companion project.";

/**
 * Every bridge tool's description, in one place: the legacy `tool()`s below and the managed engine's constant
 * declarations (`agent-managed/tools.ts`) both read it, so the two engines can never describe a tool
 * differently. Constant on purpose — the managed tool set is hashed for provisioning, so no device data
 * (a computer name, a project list) may ever appear here; that travels in the per-turn note instead.
 */
export const BRIDGE_TOOL_DESCRIPTIONS = Object.freeze({
  unity_project:
    "List, open or create a Unity project on the user's computer. Projects can live anywhere: list shows the ones the bridge knows, by name. open takes a name, or the absolute path of a project folder the user gives you — opening by path asks the user first once, then the project is remembered, so open it by name afterwards (no prompt). create takes a name and makes the project in Unity's own default projects folder (no prompt), or in the folder an absolute path names (asks the user first). The answer gives the name to pass as project to the other Unity tools. Create runs the full Babylon Toolkit setup (Unity Pipeline, UnityGLTF and Babylon Toolkit packages, the exporter, npm install and a starter scene Assets/Scenes/Level01.unity) and takes a few minutes — wait on the job. For a Unity Engine game, create makes a plain Unity project without the Babylon Toolkit. Open does not add the Toolkit packages. open accepts <folder>/<name> when two projects share a name.",
  unity_list_commands: `List the Unity Editor commands available in a Unity project (filter with query). ${WORKS_IN_PROJECT} Use before unity_command — never guess a command name. A narrow query (5 matches or fewer) also returns each command's parameters: name, type, required or optional, and description.`,
  unity_command: `Run one Unity Editor command (unity command "<group> <verb>") in a Unity project, e.g. gameobject create, component set_properties, editor save_all, bt export_level. ${WORKS_IN_PROJECT} params are the command's parameters. Paths are relative to the Unity project. Destructive commands ask the user first.`,
  unity_cli: `Run a top-level unity CLI operation (args after "unity", e.g. ["status"] or ["projects","info"]). ${WORKS_IN_PROJECT} Install and project-history operations ask the user first. Unity licences and sign-in are never available.`,
  unity_run_script: `Run a C# script in the Unity Editor of a project (script run). ${WORKS_IN_PROJECT} entry is "Class.Method". Prefer unity_command when a typed Editor command covers the change; use a script only when none does. Refused when scripts are off for this computer — then tell the user to turn on Allow scripts in the Desktop Client Bridge dialog (the cube icon in the chat box); never ask them to type a command.`,
  blender_run_script: `Run a Python (bpy) script in headless Blender on the user's machine, inside a Blender, Unity or Unreal project. ${WORKS_IN_PROJECT} Pass engine too when projects of two editors share the name. BRIDGE_INPUTS/BRIDGE_OUTPUTS hold absolute paths for the declared inputs/outputs, which are relative to that project (in a Blender project, write the GLBs the game loads to export/). Every declared output must be written or the run fails. An existing output inside a Unity project's Assets/ is backed up to <file>~ by the bridge itself — never declare or write the ~ file. Refused when scripts are off for this computer — then tell the user to turn on Allow scripts in the Desktop Client Bridge dialog (the cube icon in the chat box); never ask them to type a command.`,
  blender_setup:
    "Check, install, update or remove Blender on the user's computer. status reports the Blender the bridge uses and whether it is usable (5.3 or newer). install adds the newest official Blender release (checksum-verified) when none is usable; update moves the bridge's own install to the newest release. Replacing a Blender the user installed (replaceUserInstall true) and removing the bridge's install ask the user first; a Blender the user installed is never removed. install and update take minutes — wait on the job.",
  blender_project:
    "List, create, adopt or select a Blender project on the user's computer: a ThreeJS game's .blend sources, with an export/ folder for its GLBs. Projects can live anywhere: list shows the ones the bridge knows, by name. The answer gives the name to pass as project to blender_run_script and blender_serve. create needs a name (a letter, then up to 19 letters or digits) and makes the project in the Blender Projects folder in Documents (no prompt), or in the folder an absolute path names (asks the user first). select takes a name, or the absolute path of a Blender project folder the user gives you — selecting by path asks the user first once, then the project is remembered, so select it by name afterwards (no prompt). adopt turns a folder the user made into a Blender project — by name in the default folder, or by its absolute path anywhere — and asks the user first.",
  blender_serve: `Start, stop or check the local server that serves a Blender project's export/ folder at http://localhost:<port>/, so the game loads its GLBs from there while developing (point VITE_SCENE_BASE_URL at it). The user may keep the GLBs in the web app's public/ folder instead. ${WORKS_IN_PROJECT}`,
  unity_capture: `Capture the Unity Game or Scene view of a project and see it (max 1024 px). ${WORKS_IN_PROJECT}`,
  unity_dev_server: `Start or check the Babylon Toolkit dev server for a Unity project. ${WORKS_IN_PROJECT} The game loads its scenes straight from this server while developing (sceneUrl = http(s)://localhost:<port>/scenes/<file>) unless the user keeps the export in the web project's public/scenes/. A published game cannot reach this server: before publishing, the export must be in public/scenes/ or hosted by the user (their own domain, e.g. an S3 bucket) with sceneUrl pointing there — ask which they want.`,
  unity_editor: `Check, open or close the Unity Editor of a project. ${WORKS_IN_PROJECT} close refuses if there are unsaved changes.`,
  bridge_job: 'Check, wait for (up to 90 s per call) or cancel a Desktop Client Bridge job by id.',
  unreal_project:
    "List, report, create, open or adopt an Unreal project on the user's computer. Projects can live anywhere: list shows the ones the bridge knows, by name. open takes a name, or the absolute path of a .uproject the user gives you — opening by path asks the user first once, then the project is remembered, so open it by name afterwards (no prompt); a project not set up for the bridge yet is adopted first. The answer gives the name to pass as project to the other Unreal tools, and to status, origins, build_level and run_script here (without project, they work in this game's companion project). create needs a name (a letter, then up to 19 letters or digits) and builds the project with the UnrealToolkit plugin and a start level in the Unreal Projects folder in Documents (no prompt), or in the folder an absolute path names (asks the user first) — it takes minutes, so wait on the job. adopt takes the absolute path of an existing .uproject anywhere on the computer and asks the user first. origins sets the web origins the packaged game may be embedded from. build_level builds a level from a scene object (the Agent Reference's scene file: level, materials, actors, mode replace or edit, remove, cook) in a windowless engine — no editor window and no image; replacing a level that already exists needs overwrite true, which asks the user first. run_script runs a Python script that uses the unreal editor API in the same windowless engine and returns its output; it needs Allow scripts (the cube icon in the chat box). Both are refused while an editor has the project open. Work headless by default, and say in one line which way you are running Unreal when you start.",
  unreal_editor: `Check, start, stop, switch or take over the Unreal Editor (with its MCP server) of a project. ${WORKS_IN_PROJECT} start opens it with window "hidden" (the default: nothing on screen, and every editor tool and capture still works) or "visible" (only when the user asks to watch, or when the hidden editor is not available). switch restarts an editor the bridge started in the other window, saving its levels first. takeover (asks the user first) drives a project the user already has open in their own editor, by name: the bridge never closes it — the user saves and closes it, then the bridge reopens it visible with MCP. Say in one line which way you are running Unreal when you start. A cold start takes minutes — wait on the job before calling editor tools.`,
  unreal_tools: `List the tools of a project's Unreal Editor: each tool's exact name, what it does, its parameters and whether it reads, writes or executes. Always list the tools first — the tools differ between engine versions, so never guess a name. Filter with toolset. ${WORKS_IN_PROJECT}`,
  unreal_call: `Call one Unreal Editor tool by its exact name, as unreal_tools lists it, with its arguments as a JSON object. ${WORKS_IN_PROJECT} Deleting, overwriting, renaming or moving asks the user first; tools that execute code need Allow scripts (the cube icon in the chat box); file-system, shell, plugin and config tools never run. Save the levels you changed before packaging. Ask for captures at an explicit size of at most 640×360 (SceneCaptureToolset.Capture) — a larger image does not fit the relay and is refused.`,
  unreal_package: `Package an Unreal project for the web (Wasm). ${WORKS_IN_PROJECT} Every level under Content/ is cooked, so save every level you changed in the editor first. Without options it makes a quick test package for computers. To publish, set release true; set mobile true only when the user wants the game on iOS and Android phones and tablets too — if it is about to be published and they have not said, ask them once. The result's Devices line says what the package runs on: always pass it on to the user. Takes many minutes — wait on the job. Refused when the engine has no Wasm platform; then tell the user the launcher fix it names.`,
  unreal_serve: `Start, stop or check the local server that serves an Unreal project's packaged web export, so the web app can load the game from it while developing. ${WORKS_IN_PROJECT}`,
});

/**
 * The descriptions of the headless-unreal-control arguments (T5), read by the zod tools below and by the managed
 * declarations (`agent-managed/tools.ts`), so both engines describe them word for word. Constant: no device data.
 */
export const UNREAL_ARGUMENT_DESCRIPTIONS = Object.freeze({
  scene:
    'For build_level: the scene file as a JSON object (level, materials, actors, mode "replace" or "edit", remove, cook); level is a /Game/ path such as "/Game/Maps/Lvl_Arena".',
  overwrite:
    'For build_level: true to replace a level that already exists with mode "replace" (true or false; asks the user first).',
  source: 'For run_script: the Python source of the script; it uses the unreal editor API.',
  timeoutSeconds: 'For run_script: timeout in seconds (default 600, 10 to 3600).',
  release:
    'true to make the package to publish: a smaller, faster Shipping build, for computers (default false: a test build).',
  mobile:
    'true to make a package to publish that also runs on iOS and Android phones and tablets (Shipping, with a second set of textures). It takes longer to package and more space on the host; players download no more. Default false.',
  window: 'For start and switch: "hidden" (the default for start: nothing on screen) or "visible".',
  takeoverName: 'For takeover: the name of the open project, as the bridge status lists it.',
  takeoverPath:
    'For takeover: the absolute path of its .uproject, only to tell two open projects with the same name apart.',
});

/**
 * The descriptions of the project tools' `path` argument (open-anywhere), read by the zod tools below and by the
 * managed declarations (`agent-managed/tools.ts`), so both engines describe them word for word. Constant: no
 * device data.
 */
export const PROJECT_PATH_DESCRIPTIONS = Object.freeze({
  unity_project:
    'For open: the absolute path of a Unity project folder anywhere on the computer. For create: the absolute path of the folder to create the project in (optional; asks first).',
  unreal_project:
    'For open and adopt: the absolute path of a .uproject anywhere on the computer. For create: the absolute path of the folder to create the project in (optional; asks first).',
  blender_project:
    'For select and adopt: the absolute path of a Blender project folder anywhere on the computer. For create: the absolute path of the folder to create the project in (optional; asks first).',
});

/**
 * The descriptions of the arguments that say which project a call works in, word for word in both engines. Constant:
 * no device data.
 */
export const PROJECT_TARGET_DESCRIPTIONS = Object.freeze({
  companion:
    "true only when the user wants this project to be this game's companion instead of the one it has. The first project the game creates, opens or works in becomes its companion by itself.",
  project:
    "The name of the project to work in, as the bridge lists it (<folder>/<name> when two share a name) — never a path. Leave it out for this game's companion project.",
  engine:
    'Which editor the project belongs to: "blender", "unity" or "unreal" (only when the name alone is not enough).',
  unrealProject:
    "For status, origins, build_level and run_script: the name of the project to work in, as the bridge lists it. Leave it out for this game's companion project.",
  unrealEditorProject:
    "For every action but takeover: the name of the project whose editor it is, as the bridge lists it. Leave it out for this game's companion project.",
});

/** The description of `unity_project`'s `name` argument, word for word in both engines. */
export const UNITY_PROJECT_NAME_DESCRIPTION =
  'The Unity project name (for open and create); open also accepts <folder>/<name> when two projects share a name.';

/** The name of one bridge tool, as both engines declare it. */
export type BridgeToolName = keyof typeof BRIDGE_TOOL_DESCRIPTIONS;

/** An operation ready to run with its job label, or the sentence that answers the model instead. */
type BridgeRequest = { op: BridgeOperation; label: string } | string;

/** The windows `unreal_editor` start and switch accept. */
const UNREAL_EDITOR_WINDOWS: readonly UnrealEditorWindow[] = ['hidden', 'visible'];

/**
 * The `unreal_project build_level` request. A scene sent as a JSON string is parsed here; the bridge's validation
 * checks its level and mode, and the helper's `build_level.py` checks the rest.
 * @param scene - The scene argument as the model sent it: an object, or a string holding one.
 * @param overwrite - Whether to replace an existing level (a boolean or its string spelling).
 * @returns The operation and its label, or the sentence for a missing scene or a bad overwrite.
 */
function buildLevelRequest(scene: unknown, overwrite: unknown): BridgeRequest {
  const sceneObject = objectArg(scene);

  if (!sceneObject) {
    return UNREAL_SCENE_NEEDED;
  }

  const replaceExisting = booleanArg(overwrite);

  if (replaceExisting === null) {
    return 'unreal_project overwrite must be true or false.';
  }

  const op: BridgeOperation = {
    kind: 'unreal.project',
    action: 'build_level',
    scene: sceneObject as UnrealSceneFile,
    ...(replaceExisting === undefined ? {} : { overwrite: replaceExisting }),
  };
  const level = typeof sceneObject.level === 'string' ? ` ${sceneObject.level}` : '';

  return { op, label: `unreal_project build_level${level}`.slice(0, 160) };
}

/**
 * The `unreal_package` request. A false option is the default, so it is left out of the operation.
 * @param release - Whether to make the package to publish (a boolean or its string spelling).
 * @param mobile - Whether the package also runs on phones and tablets (a boolean or its string spelling).
 * @returns The operation and its label, or the sentence for an option that is not a boolean.
 */
function unrealPackageRequest(release: unknown, mobile: unknown): BridgeRequest {
  const forRelease = booleanArg(release);

  if (forRelease === null) {
    return 'unreal_package release must be true or false.';
  }

  const forMobile = booleanArg(mobile);

  if (forMobile === null) {
    return 'unreal_package mobile must be true or false.';
  }

  return {
    op: { kind: 'unreal.package', ...(forRelease ? { release: true } : {}), ...(forMobile ? { mobile: true } : {}) },
    label: `unreal_package${forRelease ? ' release' : ''}${forMobile ? ' mobile' : ''}`,
  };
}

/**
 * The `unreal_project run_script` request. The source is checked by the bridge's validation (the shared script
 * sentences); the timeout defaults like `blender_run_script`'s.
 * @param source - The Python source as the model sent it.
 * @param timeoutSeconds - The timeout in seconds (a number or a numeric string), or undefined for the default.
 * @returns The operation and its label, or the sentence for a timeout that is not a number.
 */
function runUnrealScriptRequest(source: string | undefined, timeoutSeconds: unknown): BridgeRequest {
  const timeout = numberArg(timeoutSeconds, UNREAL_SCRIPT_DEFAULT_TIMEOUT_S);

  if (timeout === null) {
    return notANumber('unreal_project', 'timeoutSeconds');
  }

  return {
    op: { kind: 'unreal.project', action: 'run_script', source: source ?? '', timeoutSeconds: timeout },
    label: 'unreal_project run_script',
  };
}

/**
 * The `unreal_editor` request: `window` only for start and switch, `name` and `path` only for takeover, so an older
 * helper is asked for nothing new by a plain status or stop. The bridge's validation checks the takeover name and
 * path with the Shared contract's sentences.
 * @param action - The editor action, already one of `UNREAL_EDITOR_ACTIONS`.
 * @param window - The window argument as the model sent it.
 * @param name - The takeover project name as the model sent it.
 * @param path - The takeover `.uproject` path as the model sent it.
 * @returns The operation and its label (`unreal_editor <action> <window|name>`), or the window sentence.
 */
function unrealEditorRequest(
  action: (typeof UNREAL_EDITOR_ACTIONS)[number],
  window: string | undefined,
  name: string | undefined,
  path: string | undefined,
): BridgeRequest {
  if (action === 'start' || action === 'switch') {
    const chosenWindow = nonEmpty(window) ? choice(window, UNREAL_EDITOR_WINDOWS, 'hidden') : undefined;

    if (chosenWindow === null) {
      return UNREAL_WINDOW_INVALID;
    }

    if (chosenWindow === undefined) {
      // start without a window opens the hidden editor (D6); switch must say which window.
      return action === 'switch'
        ? UNREAL_SWITCH_NEEDS_WINDOW
        : { op: { kind: 'unreal.editor', action }, label: `unreal_editor ${action}` };
    }

    return {
      op: { kind: 'unreal.editor', action, window: chosenWindow },
      label: `unreal_editor ${action} ${chosenWindow}`,
    };
  }

  if (action === 'takeover') {
    const projectName = nonEmpty(name) ? name.trim() : undefined;
    const op: BridgeOperation = {
      kind: 'unreal.editor',
      action,
      ...(projectName ? { name: projectName } : {}),
      ...(nonEmpty(path) ? { path: path.trim() } : {}),
    };
    const label = projectName ? `unreal_editor takeover ${projectName}` : 'unreal_editor takeover';

    return { op, label: label.slice(0, 160) };
  }

  return { op: { kind: 'unreal.editor', action }, label: `unreal_editor ${action}` };
}

/**
 * The project a call names, from the first of its arguments that holds one.
 * @param names - The arguments that may carry the name, the preferred one first.
 * @returns The request the bridge resolves; empty when the call named no project.
 */
function requestedProject(...names: Array<string | undefined>): RequestedProject {
  const project = names.find(nonEmpty)?.trim();

  return project ? { project } : {};
}

/**
 * The project a `blender_run_script` call names: the one tool that also works in Unity and Unreal projects.
 * @param project - The project argument as the model sent it.
 * @param engine - The engine argument as the model sent it.
 * @returns The request, or null when the engine is not one of the three.
 */
function blenderScriptProject(project: string | undefined, engine: string | undefined): RequestedProject | null {
  if (!nonEmpty(engine)) {
    return requestedProject(project);
  }

  const chosenEngine = choice<CompanionEngine>(engine, COMPANION_ENGINES, 'blender');

  return chosenEngine === null ? null : { ...requestedProject(project), engine: chosenEngine };
}

/**
 * The `companion` argument of the tools that create, open, adopt or select a project.
 * @param toolName - The tool, for the sentence.
 * @param value - The argument as the model sent it: a boolean or its string spelling.
 * @returns What the bridge reads, or the sentence for a value that is neither.
 */
function companionRequest(toolName: string, value: unknown): Pick<RequestedProject, 'companion'> | string {
  const isCompanion = booleanArg(value);

  if (isCompanion === null) {
    return `${toolName} companion must be true or false.`;
  }

  return isCompanion ? { companion: true } : {};
}

/**
 * The argument every project-scoped tool names its project with.
 * @param description - What the argument says, when the shared text does not fit.
 * @returns The optional string schema.
 */
const projectArgument = (description: string = PROJECT_TARGET_DESCRIPTIONS.project) =>
  z.string().optional().describe(description);

/**
 * Builds the Desktop Client Bridge tools of one turn.
 * @param ctx - The turn's run context; its game's companion is the project a call works in when it names none.
 * @returns The tools by name.
 */
export function createBridgeTools(ctx: Omit<BridgeRunContext, 'toolCallId'>): Record<string, ReturnType<typeof tool>> {
  const run = (
    op: BridgeOperation,
    label: string,
    { toolCallId, abortSignal }: ToolOptions,
    requested: RequestedProject = {},
  ) => runBridgeOperation(op, label, { ...ctx, toolCallId, abortSignal: abortSignal ?? ctx.abortSignal }, requested);

  const tools = {
    unity_project: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_project,
      parameters: z.object({
        action: z.string().optional().describe('"list" (default), "open" or "create".'),
        name: z.string().optional().describe(UNITY_PROJECT_NAME_DESCRIPTION),
        path: z.string().optional().describe(PROJECT_PATH_DESCRIPTIONS.unity_project),
        companion: booleanish().describe(PROJECT_TARGET_DESCRIPTIONS.companion),
      }),
      execute: async ({ action, name, path, companion }, options) => {
        const a = choice(action, PROJECT_ACTIONS, 'list');

        if (a === null) {
          return oneOf('unity_project', 'action', PROJECT_ACTIONS);
        }

        const requested = companionRequest('unity_project', companion);

        if (typeof requested === 'string') {
          return requested;
        }

        if (a === 'list') {
          return asText(await run({ kind: 'unity.project', action: 'list' }, 'unity_project list', options));
        }

        const projectPath = nonEmpty(path) ? path.trim() : undefined;

        if (a === 'open' && projectPath) {
          return asText(
            await run(
              { kind: 'unity.project', action: 'open', path: projectPath },
              `unity_project open ${projectPath}`.slice(0, 160),
              options,
              requested,
            ),
          );
        }

        if (!nonEmpty(name)) {
          return needs(
            'unity_project',
            'name',
            `the Unity project to ${a} (its name — call unity_project with action "list" to see them — or, for open, the absolute path the user gave)`,
          );
        }

        const projectName = name.trim();

        // open takes any project the bridge knows, whatever its folder is called; create names a new folder.
        const isAllowedName = a === 'open' ? isProjectReference(projectName) : isValidProjectName(projectName);

        if (!isAllowedName) {
          return `unity_project name "${projectName.slice(0, 80)}" is not allowed — use a plain project folder name (letters, digits, spaces, "_", "-" and "."; up to 64 characters; no ".."), or pass the absolute path as path. For open only, "<folder>/<name>" picks one of two projects that share a name.`;
        }

        return asText(
          await run(
            { kind: 'unity.project', action: a, name: projectName, ...(projectPath ? { path: projectPath } : {}) },
            `unity_project ${a} ${projectName}`,
            options,
            requested,
          ),
        );
      },
    }),

    unity_list_commands: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_list_commands,
      parameters: z.object({
        query: z.string().optional().describe('Filter the command list, e.g. "transform".'),
        project: projectArgument(),
      }),
      execute: async ({ query, project }, options) => {
        const op: BridgeOperation = nonEmpty(query) ? { kind: 'unity.list', query } : { kind: 'unity.list' };
        const label = nonEmpty(query) ? `unity_list_commands ${query}` : 'unity_list_commands';

        return asText(await run(op, label, options, requestedProject(project)));
      },
    }),

    unity_command: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_command,
      parameters: z.object({
        name: z.string().optional().describe(UNITY_COMMAND_NAME_DESCRIPTION),
        params: z
          .union([z.record(z.unknown()), z.string()])
          .optional()
          .describe("The command's parameters as a JSON object."),
        project: projectArgument(),
      }),
      execute: async ({ name, params, project }, options) => {
        if (!nonEmpty(name)) {
          return needs('unity_command', 'name', 'the Unity command to run (call unity_list_commands to see them)');
        }

        const parsed = objectArg(params);

        if (parsed === null) {
          return 'unity_command params must be a JSON object, e.g. {"path": "Player"}.';
        }

        const commandName = name.trim();

        return asText(
          await run(
            { kind: 'unity.command', name: commandName, params: parsed ?? {} },
            `unity_command ${commandName}`,
            options,
            requestedProject(project),
          ),
        );
      },
    }),

    unity_cli: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_cli,
      parameters: z.object({
        args: stringListish().describe('The arguments after "unity" as a list of strings, e.g. ["status"].'),
        project: projectArgument(),
      }),
      execute: async ({ args: rawArgs, project }, options) => {
        const args = stringList(rawArgs, true);

        if (args === null) {
          return 'unity_cli args must be a list of strings, e.g. ["projects", "info"].';
        }

        if (!args || args.length === 0) {
          return needs('unity_cli', 'args', 'the arguments after "unity", e.g. ["status"]');
        }

        const label = `unity_cli ${args.join(' ')}`.slice(0, 160);

        return asText(await run({ kind: 'unity.cli', args }, label, options, requestedProject(project)));
      },
    }),

    unity_run_script: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_run_script,
      parameters: z.object({
        source: z.string().optional().describe('The C# source of the script.'),
        entry: z.string().optional().describe('The static method to call, as "Class.Method".'),
        project: projectArgument(),
      }),
      execute: async ({ source, entry, project }, options) => {
        if (!nonEmpty(source)) {
          return needs('unity_run_script', 'source', 'the C# source of the script');
        }

        if (!nonEmpty(entry)) {
          return needs('unity_run_script', 'entry', 'the static method to call, as "Class.Method"');
        }

        return asText(
          await run(
            { kind: 'unity.script', source, entry },
            `unity_run_script ${entry}`,
            options,
            requestedProject(project),
          ),
        );
      },
    }),

    blender_run_script: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.blender_run_script,
      parameters: z.object({
        source: z.string().optional().describe('The Python (bpy) source of the script.'),
        inputs: stringListish().describe(`Input files (a list), ${BLENDER_PATHS_RELATIVE_TO}.`),
        outputs: stringListish().describe(`Output files the script must write (a list), ${BLENDER_PATHS_RELATIVE_TO}.`),
        timeoutSeconds: numberish().describe('Timeout in seconds (default 600).'),
        project: projectArgument(),
        engine: z.string().optional().describe(PROJECT_TARGET_DESCRIPTIONS.engine),
      }),
      execute: async ({ source, inputs, outputs, timeoutSeconds, project, engine }, options) => {
        if (!nonEmpty(source)) {
          return needs('blender_run_script', 'source', 'the Python (bpy) source of the script');
        }

        const requested = blenderScriptProject(project, engine);

        if (requested === null) {
          return oneOf('blender_run_script', 'engine', COMPANION_ENGINES);
        }

        const timeout = numberArg(timeoutSeconds, 600);

        if (timeout === null) {
          return notANumber('blender_run_script', 'timeoutSeconds');
        }

        const ins = stringList(inputs, false);
        const outList = stringList(outputs, false);

        if (ins === null) {
          return `blender_run_script inputs must be a list of paths ${BLENDER_PATHS_RELATIVE_TO}.`;
        }

        if (outList === null) {
          return `blender_run_script outputs must be a list of paths ${BLENDER_PATHS_RELATIVE_TO}.`;
        }

        const outs = outList ?? [];

        return asText(
          await run(
            {
              kind: 'blender.script',
              source,
              inputs: ins ?? [],
              outputs: outs,
              timeoutSeconds: timeout,
            },
            `blender_run_script (${outs.length} outputs)`,
            options,
            requested,
          ),
        );
      },
    }),

    blender_setup: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.blender_setup,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default), "install", "update" or "remove".'),
        replaceUserInstall: booleanish().describe(
          'For install and update: replace a Blender the user installed (true or false; asks the user first).',
        ),
      }),
      execute: async ({ action, replaceUserInstall }, options) => {
        const setupAction = choice(action, BLENDER_SETUP_ACTIONS, 'status');

        if (setupAction === null) {
          return oneOf('blender_setup', 'action', BLENDER_SETUP_ACTIONS);
        }

        const replace = booleanArg(replaceUserInstall);

        if (replace === null) {
          return 'blender_setup replaceUserInstall must be true or false.';
        }

        const op: BridgeOperation = {
          kind: 'blender.setup',
          action: setupAction,
          ...(replace === undefined ? {} : { replaceUserInstall: replace }),
        };

        return asText(await run(op, `blender_setup ${setupAction}`, options));
      },
    }),

    blender_project: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.blender_project,
      parameters: z.object({
        action: z.string().optional().describe('"list" (default), "create", "adopt" or "select".'),
        name: z.string().optional().describe('The Blender project name, for create, adopt and select (e.g. "Forest").'),
        path: z.string().optional().describe(PROJECT_PATH_DESCRIPTIONS.blender_project),
        companion: booleanish().describe(PROJECT_TARGET_DESCRIPTIONS.companion),
      }),
      execute: async ({ action, name, path, companion }, options) => {
        const projectAction = choice(action, BLENDER_PROJECT_ACTIONS, 'list');

        if (projectAction === null) {
          return oneOf('blender_project', 'action', BLENDER_PROJECT_ACTIONS);
        }

        const requested = companionRequest('blender_project', companion);

        if (typeof requested === 'string') {
          return requested;
        }

        if (projectAction === 'list') {
          return asText(await run({ kind: 'blender.project', action: 'list' }, 'blender_project list', options));
        }

        const projectPath = nonEmpty(path) ? path.trim() : undefined;

        if (projectAction !== 'create' && projectPath) {
          return asText(
            await run(
              { kind: 'blender.project', action: projectAction, path: projectPath },
              `blender_project ${projectAction} ${projectPath}`.slice(0, 160),
              options,
              requested,
            ),
          );
        }

        if (!nonEmpty(name)) {
          return needs(
            'blender_project',
            'name',
            `the Blender project to ${projectAction} (a letter, then up to 19 letters or digits — call blender_project with action "list" to see them; for select and adopt the absolute path the user gave also works)`,
          );
        }

        const projectName = name.trim();

        return asText(
          await run(
            {
              kind: 'blender.project',
              action: projectAction,
              name: projectName,
              ...(projectPath ? { path: projectPath } : {}),
            },
            `blender_project ${projectAction} ${projectName}`.slice(0, 160),
            options,
            requested,
          ),
        );
      },
    }),

    blender_serve: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.blender_serve,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default), "start" or "stop".'),
        project: projectArgument(),
      }),
      execute: async ({ action, project }, options) => {
        const serveAction = choice(action, BLENDER_SERVE_ACTIONS, 'status');

        if (serveAction === null) {
          return oneOf('blender_serve', 'action', BLENDER_SERVE_ACTIONS);
        }

        return asText(
          await run(
            { kind: 'blender.serve', action: serveAction },
            `blender_serve ${serveAction}`,
            options,
            requestedProject(project),
          ),
        );
      },
    }),

    unity_capture: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_capture,
      parameters: z.object({
        view: z.string().optional().describe('Which view to capture: "game" (default) or "scene".'),
        width: numberish().describe('Width in pixels (default 1024, max 1024).'),
        height: numberish().describe('Height in pixels (default 576, max 1024).'),
        project: projectArgument(),
      }),
      execute: async ({ view, width, height, project }, options) => {
        const v = choice(view, VIEWS, 'game');

        if (v === null) {
          return oneOf('unity_capture', 'view', VIEWS);
        }

        const w = numberArg(width, 1024);
        const h = numberArg(height, 576);

        if (w === null) {
          return notANumber('unity_capture', 'width');
        }

        if (h === null) {
          return notANumber('unity_capture', 'height');
        }

        return run(
          { kind: 'unity.capture', view: v, width: w, height: h },
          `unity_capture ${v} ${w}x${h}`,
          options,
          requestedProject(project),
        );
      },

      // The picture reaches the model as a real vision part, the text alongside it (preview-tools' pattern).
      experimental_toToolResultContent: toImageAndText,
    }),

    unity_dev_server: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_dev_server,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default) or "start".'),
        port: numberish().describe('Port for start (optional).'),
        auto: booleanish().describe('Let the dev server pick a free port (optional, true or false).'),
        project: projectArgument(),
      }),
      execute: async ({ action, port, auto, project }, options) => {
        const a = choice(action, DEV_SERVER_ACTIONS, 'status');

        if (a === null) {
          return oneOf('unity_dev_server', 'action', DEV_SERVER_ACTIONS);
        }

        const p = port === undefined ? undefined : numberArg(port, Number.NaN);
        const au = booleanArg(auto);

        if (p === null || (p !== undefined && Number.isNaN(p))) {
          return notANumber('unity_dev_server', 'port');
        }

        if (au === null) {
          return 'unity_dev_server auto must be true or false.';
        }

        const op: BridgeOperation =
          a === 'start'
            ? {
                kind: 'devserver.start',
                ...(p === undefined ? {} : { port: p }),
                ...(au === undefined ? {} : { auto: au }),
              }
            : { kind: 'devserver.status' };

        return asText(await run(op, `unity_dev_server ${a}`, options, requestedProject(project)));
      },
    }),

    unity_editor: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unity_editor,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default), "open" or "close".'),
        project: projectArgument(),
      }),
      execute: async ({ action, project }, options) => {
        const a = choice(action, EDITOR_ACTIONS, 'status');

        if (a === null) {
          return oneOf('unity_editor', 'action', EDITOR_ACTIONS);
        }

        return asText(
          await run({ kind: 'unity.editor', action: a }, `unity_editor ${a}`, options, requestedProject(project)),
        );
      },
    }),

    bridge_job: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.bridge_job,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default), "wait" or "cancel".'),
        jobId: z.string().optional().describe('The job id, e.g. "brg_…".'),
        maxSeconds: numberish().describe('How long to wait, in seconds (default 60, max 90).'),
      }),
      execute: async ({ action, jobId, maxSeconds }, { abortSignal }) => {
        if (!nonEmpty(jobId)) {
          return needs('bridge_job', 'jobId', 'the id of the Desktop Client Bridge job, e.g. "brg_…"');
        }

        const a = choice(action, JOB_ACTIONS, 'status');

        if (a === null) {
          return oneOf('bridge_job', 'action', JOB_ACTIONS);
        }

        const seconds = numberArg(maxSeconds, 60);

        if (seconds === null) {
          return notANumber('bridge_job', 'maxSeconds');
        }

        return asText(
          await jobControl(a, jobId.trim(), seconds, { ...ctx, abortSignal: abortSignal ?? ctx.abortSignal }),
        );
      },
    }),

    unreal_project: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unreal_project,
      parameters: z.object({
        action: z
          .string()
          .optional()
          .describe('"list" (default), "status", "create", "open", "adopt", "origins", "build_level" or "run_script".'),
        name: z.string().optional().describe('The Unreal project name, for create and open (e.g. "SpaceRace").'),
        path: z.string().optional().describe(PROJECT_PATH_DESCRIPTIONS.unreal_project),
        origins: stringListish().describe(
          'For create and origins: the web origins the game is served from, e.g. ["https://mygame.example.com"].',
        ),
        scene: z
          .union([z.record(z.unknown()), z.string()])
          .optional()
          .describe(UNREAL_ARGUMENT_DESCRIPTIONS.scene),
        overwrite: booleanish().describe(UNREAL_ARGUMENT_DESCRIPTIONS.overwrite),
        source: z.string().optional().describe(UNREAL_ARGUMENT_DESCRIPTIONS.source),
        timeoutSeconds: numberish().describe(UNREAL_ARGUMENT_DESCRIPTIONS.timeoutSeconds),
        project: projectArgument(PROJECT_TARGET_DESCRIPTIONS.unrealProject),
        companion: booleanish().describe(PROJECT_TARGET_DESCRIPTIONS.companion),
      }),
      execute: async (
        { action, name, path, origins, scene, overwrite, source, timeoutSeconds, project, companion },
        options,
      ) => {
        const projectAction = choice(action, UNREAL_PROJECT_ACTIONS, 'list');

        if (projectAction === null) {
          return oneOf('unreal_project', 'action', UNREAL_PROJECT_ACTIONS);
        }

        // name belongs to create and open; a model that uses it for another action still means that project.
        const requested = requestedProject(project, name);

        if (projectAction === 'build_level' || projectAction === 'run_script') {
          const request =
            projectAction === 'build_level'
              ? buildLevelRequest(scene, overwrite)
              : runUnrealScriptRequest(source, timeoutSeconds);

          return typeof request === 'string'
            ? request
            : asText(await run(request.op, request.label, options, requested));
        }

        const companionArgument = companionRequest('unreal_project', companion);

        if (typeof companionArgument === 'string') {
          return companionArgument;
        }

        const originList = stringList(origins, true);

        if (originList === null) {
          return 'unreal_project origins must be a list of web origins, e.g. ["https://mygame.example.com"].';
        }

        const namesItsProject = projectAction === 'create' || projectAction === 'open';
        const projectName = namesItsProject ? requestedProject(name, project).project : undefined;
        const projectPath = nonEmpty(path) ? path.trim() : undefined;
        const op: BridgeOperation = {
          kind: 'unreal.project',
          action: projectAction,
          ...(projectName ? { name: projectName } : {}),
          ...(projectPath ? { path: projectPath } : {}),
          ...(originList ? { origins: originList } : {}),
        };
        const subject = projectName ?? projectPath;
        const label = subject ? `unreal_project ${projectAction} ${subject}` : `unreal_project ${projectAction}`;

        return asText(await run(op, label.slice(0, 160), options, { ...requested, ...companionArgument }));
      },
    }),

    unreal_editor: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unreal_editor,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default), "start", "stop", "switch" or "takeover".'),
        window: z.string().optional().describe(UNREAL_ARGUMENT_DESCRIPTIONS.window),
        name: z.string().optional().describe(UNREAL_ARGUMENT_DESCRIPTIONS.takeoverName),
        path: z.string().optional().describe(UNREAL_ARGUMENT_DESCRIPTIONS.takeoverPath),
        project: projectArgument(PROJECT_TARGET_DESCRIPTIONS.unrealEditorProject),
      }),
      execute: async ({ action, window, name, path, project }, options) => {
        const editorAction = choice(action, UNREAL_EDITOR_ACTIONS, 'status');

        if (editorAction === null) {
          return oneOf('unreal_editor', 'action', UNREAL_EDITOR_ACTIONS);
        }

        const request = unrealEditorRequest(editorAction, window, nonEmpty(name) ? name : project, path);

        return typeof request === 'string'
          ? request
          : asText(await run(request.op, request.label, options, requestedProject(project, name)));
      },
    }),

    unreal_tools: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unreal_tools,
      parameters: z.object({
        toolset: z.string().optional().describe('Only this toolset, e.g. "LevelToolset" (optional).'),
        project: projectArgument(),
      }),
      execute: async ({ toolset, project }, options) => {
        const op: BridgeOperation = nonEmpty(toolset)
          ? { kind: 'unreal.tools', toolset: toolset.trim() }
          : { kind: 'unreal.tools' };

        const label = nonEmpty(toolset) ? `unreal_tools ${toolset.trim()}` : 'unreal_tools';

        return asText(await run(op, label, options, requestedProject(project)));
      },
    }),

    unreal_call: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unreal_call,
      parameters: z.object({
        tool: z.string().optional().describe('The exact tool name, as unreal_tools lists it.'),
        arguments: z
          .union([z.record(z.unknown()), z.string()])
          .optional()
          .describe("The tool's arguments as a JSON object."),
        project: projectArgument(),
      }),
      execute: async ({ tool: toolName, arguments: toolArguments, project }, options) => {
        if (!nonEmpty(toolName)) {
          return needs(
            'unreal_call',
            'tool',
            'the exact name of the Unreal Editor tool (call unreal_tools to see them)',
          );
        }

        const parsed = objectArg(toolArguments);

        if (parsed === null) {
          return 'unreal_call arguments must be a JSON object, e.g. {"asset_path": "/Game/Maps/Lvl_Start"}.';
        }

        const exactName = toolName.trim();

        return run(
          { kind: 'unreal.call', tool: exactName, arguments: parsed ?? {} },
          `unreal_call ${exactName}`.slice(0, 160),
          options,
          requestedProject(project),
        );
      },

      // An editor capture reaches the model as a real vision part, the text alongside it (unity_capture's pattern).
      experimental_toToolResultContent: toImageAndText,
    }),

    unreal_package: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unreal_package,
      parameters: z.object({
        release: booleanish().describe(UNREAL_ARGUMENT_DESCRIPTIONS.release),
        mobile: booleanish().describe(UNREAL_ARGUMENT_DESCRIPTIONS.mobile),
        project: projectArgument(),
      }),
      execute: async ({ release, mobile, project }, options) => {
        const request = unrealPackageRequest(release, mobile);

        return typeof request === 'string'
          ? request
          : asText(await run(request.op, request.label, options, requestedProject(project)));
      },
    }),

    unreal_serve: tool({
      description: BRIDGE_TOOL_DESCRIPTIONS.unreal_serve,
      parameters: z.object({
        action: z.string().optional().describe('"status" (default), "start" or "stop".'),
        project: projectArgument(),
      }),
      execute: async ({ action, project }, options) => {
        const serveAction = choice(action, UNREAL_SERVE_ACTIONS, 'status');

        if (serveAction === null) {
          return oneOf('unreal_serve', 'action', UNREAL_SERVE_ACTIONS);
        }

        return asText(
          await run(
            { kind: 'unreal.serve', action: serveAction },
            `unreal_serve ${serveAction}`,
            options,
            requestedProject(project),
          ),
        );
      },
    }),
  };

  return tools as unknown as Record<string, ReturnType<typeof tool>>;
}
