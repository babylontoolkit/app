/**
 * Unity Bridge long-operation classification.
 *
 * 🔴 Bridge operations are NOT billed per operation (D53, owner 2026-09-29): the model turn that drives
 * Unity/Blender is billed like any generation, and running a command on the user's machine costs nothing
 * extra. What survives here is only the question "is this a LONG operation?", which decides timeouts.
 * Do not re-add price classes — there is no bridge ledger reason for them to debit.
 *
 * Spec: `_specs/unity-bridge-local-gltf_spec.md` B4/B6/B7.
 *
 * The Desktop Agent carries a CommonJS port of the long-op rule in `lib/bridge/policy.js` (D3) — change
 * both, and both test tables, together. A `unity.command` is normalised to its Unity Pipeline 1.1.0 name first
 * (`unity-command-names.ts`); `LONG_COMMANDS` is the feature's shared tier table, embedded verbatim on both ends.
 */
import type { BridgeOperation } from './protocol';
import {
  BATCH_OPERATIONS_PARAMETER,
  isPlainRecord,
  JOB_BATCH_COMMAND,
  normalizeUnityCommand,
} from './unity-command-names';

/** The 1.x commands that run for minutes: exports, bakes, test runs and script runs. */
export const LONG_COMMANDS: ReadonlySet<string> = new Set([
  'bt build_game_assets',
  'bt build_project',
  'bt export_animation',
  'bt export_level',
  'bt export_prefab',
  'lighting bake',
  'navmesh bake',
  'navmesh bake_surfaces',
  'occlusion bake',
  'script run',
  'test run',
]);

/** The Unity CLI commands that run for minutes. */
export const LONG_CLI: ReadonlySet<string> = new Set(['test', 'build', 'recompile']);

/** A Blender script allowed to run longer than this, in seconds, is a long operation. */
const LONG_BLENDER_SCRIPT_SECONDS = 120;

/** The `unreal.project` actions that run an engine process or a build (the helper's list). */
const LONG_UNREAL_PROJECT_ACTIONS: ReadonlySet<string> = new Set(['create', 'adopt', 'build_level', 'run_script']);

/** The `unreal.editor` actions that open, restart or wait for an editor (the helper's list). */
const LONG_UNREAL_EDITOR_ACTIONS: ReadonlySet<string> = new Set(['start', 'switch', 'takeover']);

/**
 * Whether a `unity.command` runs for minutes. Its name is normalised to 1.x first; a `job batch` is long when any of
 * its inner commands is.
 * @param name - The command name the model sent (1.x or a 0.x legacy name).
 * @param params - The parameters the model sent.
 * @returns True for a long command.
 */
function isLongCommand(name: string, params: unknown): boolean {
  const command = normalizeUnityCommand(name, params);

  if (LONG_COMMANDS.has(command.name)) {
    return true;
  }

  const operations = command.params[BATCH_OPERATIONS_PARAMETER];

  if (command.name !== JOB_BATCH_COMMAND || !Array.isArray(operations)) {
    return false;
  }

  // Normalising moved every legacy entry `name` to `command`, so `command` is the only name left to read.
  return operations.some(
    (entry: unknown) => isPlainRecord(entry) && typeof entry.command === 'string' && LONG_COMMANDS.has(entry.command),
  );
}

/**
 * Whether an operation runs for minutes, which gives it the long timeout.
 * @param op - The operation.
 * @returns True for a long operation.
 */
export function isLongOperation(op: BridgeOperation): boolean {
  switch (op.kind) {
    case 'unity.command':
      return isLongCommand(op.name, op.params);
    case 'unity.cli':
      return Array.isArray(op.args) && typeof op.args[0] === 'string' && LONG_CLI.has(op.args[0]);
    case 'blender.script':
      return op.timeoutSeconds > LONG_BLENDER_SCRIPT_SECONDS;
    case 'blender.setup':
      // install and update download and unpack a whole Blender release — minutes.
      return op.action === 'install' || op.action === 'update';
    case 'unity.project':
      // open/create launch or build a Unity project and wait for the editor — minutes, not seconds.
      return op.action === 'open' || op.action === 'create';
    case 'unreal.project':
      /*
       * create builds the editor and runs the UnrealToolkit tests; adopt checks the project the same way; build_level
       * and run_script load the whole project in a windowless engine.
       */
      return LONG_UNREAL_PROJECT_ACTIONS.has(op.action);
    case 'unreal.package':
      return true;
    case 'unreal.editor':
      // A cold editor start compiles shaders and loads the project — minutes; switch restarts it, takeover waits.
      return LONG_UNREAL_EDITOR_ACTIONS.has(op.action);
    default:
      return false;
  }
}
