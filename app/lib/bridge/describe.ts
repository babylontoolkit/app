/**
 * The exact operation a Unity Bridge consent prompt shows (plan T25 step 4: "the Consent dialog shows the exact
 * command"). The tool label (`unity_cli projects clean`, `unity_command gameobject delete`) names the TOOL, not
 * what will run — a person asked "allow this?" must see the command line itself, including its parameters.
 *
 * Pure and client-safe. Long renderings are cut at {@link MAX_OPERATION_TEXT} characters with an ellipsis, except the
 * path of a project or of the folder one is created in: that place is what the user approves, so it is shown whole and
 * the dialog wraps it. `MAX_UNREAL_PATH_CHARS` bounds it (`isAbsoluteProjectPath`).
 */
import { ENGINE_LABELS, type CompanionEngine } from './companions';
import {
  type BridgeOperation,
  type BridgeUnrealOpenEditor,
  type UnrealEditorOperation,
  type UnrealPackageOperation,
} from './protocol';
import { normalizeUnityCommand } from './unity-command-names';

/** A consent prompt is read, not scrolled: cap the rendering (the full op still runs as sent). */
export const MAX_OPERATION_TEXT = 200;

/**
 * The longest level or project name a consent text shows. The sentence around it is never cut, so the user always
 * reads the rest of it: that a level's current actors are lost, or which folder a project is created in.
 */
const MAX_NAME_TEXT = 120;

/** The Unity CLI stops reading its own options here: everything after it is the command's parameters. */
const COMMAND_PARAMS_SEPARATOR = '--';

function cap(text: string): string {
  return text.length > MAX_OPERATION_TEXT ? text.slice(0, MAX_OPERATION_TEXT - 1) + '…' : text;
}

/** One CLI token: bare when it is plain, quoted when it has whitespace or quotes, JSON for non-strings. */
function token(value: unknown): string {
  if (typeof value === 'string') {
    return /^[^\s"']+$/.test(value) ? value : JSON.stringify(value);
  }

  return JSON.stringify(value) ?? String(value);
}

function firstLine(source: string): string {
  return (
    source
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  );
}

/**
 * A project as a consent prompt names it.
 * @param engine - The engine the project belongs to.
 * @param project - The project's name.
 * @returns For example `Unity project KartRacer`.
 */
function projectText(engine: CompanionEngine, project: string): string {
  return `${ENGINE_LABELS[engine]} project ${project}`;
}

/**
 * The editor an Unreal operation runs in: "the Unreal Editor (<project>)".
 * @param project - The project the operation names, if any.
 * @returns The editor, with its project when known.
 */
function unrealEditorText(project: string | undefined): string {
  return project ? `the Unreal Editor (${project})` : 'the Unreal Editor';
}

/**
 * The place a consent prompt names ("The agent wants to run this on "<target>""): the project the operation works
 * in, opens, creates or takes over — or the computer, for an operation that names no project.
 * @param operation - The operation about to run.
 * @param deviceName - The paired computer's name.
 * @returns For example `Unity project KartRacer` or `Studio Mac`.
 */
export function consentTarget(operation: BridgeOperation, deviceName: string): string {
  if ('target' in operation && operation.target) {
    return projectText(operation.target.engine, operation.target.project);
  }

  switch (operation.kind) {
    case 'unity.project':
      return operation.name ? projectText('unity', operation.name) : deviceName;
    case 'blender.project':
      return operation.name ? projectText('blender', operation.name) : deviceName;
    case 'unreal.project':
      return 'name' in operation && operation.name ? projectText('unreal', operation.name) : deviceName;
    case 'unreal.editor':
      return 'name' in operation && operation.name ? projectText('unreal', operation.name) : deviceName;
    default:
      return deviceName;
  }
}

/**
 * Which kind of web package an `unreal.package` makes, as the operation text ends.
 * @param op - The operation.
 * @returns For example ` (to publish, with phones and tablets)`; empty for the quick test package.
 */
function packageKindText({ release, mobile }: UnrealPackageOperation): string {
  if (mobile) {
    return ' (to publish, with phones and tablets)';
  }

  return release ? ' (to publish)' : '';
}

/**
 * The exact operation a consent prompt shows: the command line, the script's first line or the editor tool call
 * with its arguments — never the tool label.
 * @param op - The operation about to run.
 * @param openEditors - The hello's open Unreal editors: a takeover says whether the bridge must first be added.
 * @returns The text, at most `MAX_OPERATION_TEXT` characters (the level-replace and takeover sentences and every
 *   project path are kept whole); empty for an unknown kind.
 */
export function describeOperation(op: BridgeOperation, openEditors?: BridgeUnrealOpenEditor[]): string {
  switch (op.kind) {
    case 'unreal.call': {
      const callArguments = Object.keys(op.arguments ?? {}).length > 0 ? ` ${JSON.stringify(op.arguments)}` : '';

      return cap(`${op.tool}${callArguments} in ${unrealEditorText(op.target?.project)}`);
    }
    case 'unreal.project':
      return describeUnrealProject(op);
    case 'unreal.editor':
      return describeUnrealEditor(op, openEditors);
    case 'unreal.tools':
      return cap(`list the tools of ${unrealEditorText(op.target?.project)}${op.toolset ? ` (${op.toolset})` : ''}`);
    case 'unreal.package':
      return `package ${op.target ? projectText('unreal', op.target.project) : 'the Unreal project'} for the web${packageKindText(op)}`;
    case 'unreal.serve':
      return `${op.action} the Unreal web export server`;
    case 'unity.cli':
      return cap(['unity', ...op.args.map(token)].join(' '));
    case 'unity.command':
      return describeUnityCommand(op);
    case 'unity.script':
      return cap(`C# script ${op.entry}\n${firstLine(op.source)}`);
    case 'blender.script':
      return cap(`Blender script\n${firstLine(op.source)}`);
    case 'blender.setup':
      return describeBlenderSetup(op);
    case 'blender.project':
      return describeProjectAction('blender', op);
    case 'blender.serve':
      return `${op.action} the Blender export server`;
    case 'unity.list':
      return cap(op.query ? `unity command --query ${token(op.query)}` : 'unity command');
    case 'unity.capture':
      return `capture the ${op.view === 'scene' ? 'Scene' : 'Game'} view (${op.width}×${op.height})`;
    case 'unity.editor':
      return `${op.action} the Unity Editor`;
    case 'devserver.start':
      return op.port !== undefined ? `start the dev server on port ${op.port}` : 'start the dev server';
    case 'devserver.status':
      return 'dev server status';
    case 'unity.project':
      return describeProjectAction('unity', op);
    default:
      return '';
  }
}

/**
 * The command line a `unity.command` runs, as Unity CLI 1.3.0 and 1.4.0 are given it: the normalised 1.x name (grouped, intact),
 * the project, then `--` and every parameter, which the CLI passes to the command instead of reading as its own
 * options. When the model sent a 0.x name, ` (sent as <name>)` follows, and is never cut.
 * @param op - The `unity.command` operation.
 * @returns For example `unity command gameobject delete --project-path Kart -- --target Crate (sent as delete_gameobject)`.
 */
function describeUnityCommand(op: Extract<BridgeOperation, { kind: 'unity.command' }>): string {
  const command = normalizeUnityCommand(op.name, op.params);
  const projectOption = op.target ? ['--project-path', token(op.target.project)] : [];
  const params = Object.entries(command.params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `--${key} ${token(value)}`);
  const commandParams = params.length > 0 ? [COMMAND_PARAMS_SEPARATOR, ...params] : [];
  const commandLine = ['unity command', command.name, ...projectOption, ...commandParams].join(' ');
  const legacySuffix = command.legacyName === undefined ? '' : ` (sent as ${command.legacyName})`;

  return shorten(commandLine, MAX_OPERATION_TEXT - legacySuffix.length) + legacySuffix;
}

/**
 * The text of a list, open, create, adopt or select operation. The path is always shown, and never cut: opening a
 * project by its path, or creating one in a named folder, is exactly what the user is asked about.
 * @param engine - The engine the project belongs to.
 * @param op - The action, the project's name and its path (or, for create, the folder to create it in).
 * @returns For example `open Unity project /Volumes/Games/Racer` or `create Unity project Racer in /Volumes/Games`.
 */
function describeProjectAction(engine: CompanionEngine, op: { action: string; name?: string; path?: string }): string {
  if (!op.name && !op.path) {
    return `${op.action} ${ENGINE_LABELS[engine]} projects`;
  }

  if (op.action === 'create' && op.path) {
    return `create ${projectText(engine, token(shorten(op.name ?? '', MAX_NAME_TEXT)))} in ${token(op.path)}`;
  }

  const project = op.path ?? shorten(op.name ?? '', MAX_NAME_TEXT);

  return `${op.action} ${projectText(engine, token(project))}`;
}

/**
 * The text of an `unreal.project` operation: the action and what it names. Replacing a level names the level and
 * says its actors are lost, uncut; every other text is capped.
 * @param op - The operation.
 * @returns For example `adopt Unreal project /Users/me/Games/Space/Space.uproject`.
 */
function describeUnrealProject(op: Extract<BridgeOperation, { kind: 'unreal.project' }>): string {
  const project = op.target?.project ?? 'the Unreal project';

  switch (op.action) {
    case 'origins':
      return cap(`set the Unreal project's web origins to ${(op.origins ?? []).join(', ')}`);
    case 'build_level': {
      const level = shorten(op.scene.level, MAX_NAME_TEXT);

      return op.overwrite === true
        ? `Replace the Unreal level ${level} in ${project} with a new one built from a scene file (its current actors are lost).`
        : cap(`build the Unreal level ${level} in ${project} from a scene file`);
    }
    case 'run_script':
      return cap(`Unreal editor script in ${project}\n${firstLine(op.source)}`);
    default:
      return describeProjectAction('unreal', op);
  }
}

/**
 * The text of an `unreal.editor` operation. A takeover says what happens to the user's open editor, and whether the
 * bridge is first added to the project (when the hello's open-editor entry is not a companion, or is unknown). The
 * path, when the operation names the project by one, is shown whole.
 * @param op - The operation.
 * @param openEditors - The hello's open Unreal editors.
 * @returns For example `start the Unreal Editor (AgentDemo) with a hidden window`.
 */
function describeUnrealEditor(op: UnrealEditorOperation, openEditors?: BridgeUnrealOpenEditor[]): string {
  if (op.action === 'takeover') {
    const name = op.name === undefined ? 'the Unreal project' : shorten(op.name, MAX_NAME_TEXT);
    const location = op.path === undefined ? '' : ` (${token(op.path)})`;
    const companion = openEditors?.find((editor) => editor.name === op.name)?.companion === true;
    const adoptClause = companion ? '' : ' and first adds the bridge to the project, with a full backup';

    return `Take over ${name}${location} that you have open in Unreal Editor: after you save and close it, the bridge reopens it with its MCP server${adoptClause}.`;
  }

  const editor = unrealEditorText(op.target?.project);

  if (op.action === 'start' || op.action === 'switch') {
    const window = op.window ?? 'hidden';

    return op.action === 'start' ? `start ${editor} with a ${window} window` : `switch ${editor} to a ${window} window`;
  }

  return `${op.action} ${editor}`;
}

/**
 * Cuts a model-supplied name to a length a dialog can show, with an ellipsis.
 * @param text - The name.
 * @param maxLength - The longest result, in characters.
 * @returns The name, or its first `maxLength - 1` characters and `…`.
 */
function shorten(text: string, maxLength: number): string {
  return text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text;
}

/**
 * The text of a `blender.setup` operation, as the consent prompt shows it: removing names the bridge's own install,
 * and a replace says that it replaces the user's own Blender.
 * @param op - The operation.
 * @returns For example `remove the Blender the bridge installed` or `install Blender (replacing your own Blender)`.
 */
function describeBlenderSetup(op: Extract<BridgeOperation, { kind: 'blender.setup' }>): string {
  if (op.action === 'remove') {
    return 'remove the Blender the bridge installed';
  }

  if (op.action === 'status') {
    return 'Blender status';
  }

  return op.replaceUserInstall === true ? `${op.action} Blender (replacing your own Blender)` : `${op.action} Blender`;
}
