/**
 * Which bridge jobs do work in a project, as opposed to looking at one (SPEC §4.17).
 *
 * The user may say "use my project KartOne for this game", and the model may then name that project in every call
 * without opening it first. The game's content is in it all the same, so finished work there makes it the companion of
 * a game that has none. A look does not: the model also reads other projects, to see what is there or to copy an idea,
 * and reading one must not tie a game to it. Starting an editor or a local server is not work either: nothing in the
 * project changes.
 *
 * This is the only list. A new operation that writes into a project belongs in it.
 */
import type { BridgeOperation, UnrealCallOperation } from '~/lib/bridge/protocol';
import {
  innerToolName,
  UNREAL_CALL_TOOL,
  UNREAL_DISCOVERY_META_TOOLS,
  type UnrealAccessModeLookup,
} from '~/lib/bridge/unreal-tiers';

/** Unity Editor commands that only report: by their first word, or by what they end in (`bt_devserver_status`). */
const LOOK_COMMANDS: readonly RegExp[] = [
  /^(get|find|list|search|describe|inspect|capture|screenshot|console|wait)(_|$)/,
  /_(status|list|search|targets)$/,
];

/** Unity CLI commands that only report. A list holds the subcommands that do; the others of that command are work. */
const LOOK_CLI: Readonly<Record<string, '*' | readonly string[]>> = {
  status: '*',
  logs: '*',
  list: '*',
  templates: '*',
  releases: '*',
  doctor: '*',
  docs: '*',
  editors: '*',
  projects: ['list', 'info', 'verify', 'size', 'require'],
  vcs: ['diff', 'blame', 'status'],
  pipeline: ['list', 'list-versions', 'status'],
};

/**
 * Whether a finished operation did work in the project it ran in.
 * @param op - The operation.
 * @param lookupAccessMode - The Unreal editor's tool catalog, when the operation calls one of its tools.
 * @returns True for scripts, Unity commands and CLI calls, Unreal tool calls, level builds and packaging; false for
 *   every look, a Blender script without an output file among them, and for an operation this list does not know.
 */
export function isProjectWork(op: BridgeOperation, lookupAccessMode?: UnrealAccessModeLookup): boolean {
  switch (op.kind) {
    case 'unity.script':
    case 'unreal.package':
      return true;
    case 'blender.script':
      // A script that names no output file only reads the project: to measure a model, or to copy a colour.
      return op.outputs.length > 0;
    case 'unity.command':
      return isWorkCommand(op.name, op.params);
    case 'unity.cli':
      return isWorkCli(op.args);
    case 'unreal.project':
      return op.action === 'build_level' || op.action === 'run_script';
    case 'unreal.call':
      return isWorkTool(op, lookupAccessMode);
    default:
      return false;
  }
}

/**
 * Whether a Unity Editor command does work. A batch does when any command in it does.
 * @param name - The command.
 * @param params - Its parameters; a batch carries its commands there.
 * @returns False for a command that only reports.
 */
function isWorkCommand(name: string, params: Record<string, unknown> | undefined): boolean {
  if (name === 'batch' && Array.isArray(params?.commands)) {
    return params.commands.some((entry: { name?: unknown } | null) => isWorkCommand(String(entry?.name), undefined));
  }

  return !LOOK_COMMANDS.some((pattern) => pattern.test(name));
}

/**
 * Whether a Unity CLI call does work.
 * @param args - The arguments after `unity`.
 * @returns False for a call that only reports, or only prints help.
 */
function isWorkCli(args: readonly string[]): boolean {
  const [command, subcommand] = args;

  if (args.includes('--help') || args.includes('-h')) {
    return false;
  }

  const looks = Object.hasOwn(LOOK_CLI, command) ? LOOK_CLI[command] : [];

  if (looks === '*') {
    return false;
  }

  // A command group without a subcommand prints its help.
  return looks.length === 0 || (subcommand !== undefined && !looks.includes(subcommand));
}

/**
 * Whether an Unreal Editor tool call does work.
 * @param op - The call: the tool itself, or `call_tool` with the tool's name in its arguments.
 * @param lookupAccessMode - The editor's tool catalog.
 * @returns False for the tools that describe other tools, and for those the editor lists as read-only.
 */
function isWorkTool(op: UnrealCallOperation, lookupAccessMode: UnrealAccessModeLookup | undefined): boolean {
  const tool = op.tool === UNREAL_CALL_TOOL ? innerToolName(op.arguments) : op.tool;

  return tool !== undefined && !UNREAL_DISCOVERY_META_TOOLS.includes(tool) && lookupAccessMode?.(tool) !== 'read';
}
