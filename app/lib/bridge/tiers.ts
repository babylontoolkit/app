/**
 * Unity Bridge tier classifier — decides `allowed | scripts | consent | refused` for an operation (D14).
 *
 * Spec: `_specs/unity-bridge-local-gltf_spec.md` B4/B6/B7.
 *
 * The Desktop Agent carries a CommonJS port of tiers/validate in `lib/bridge/policy.js` (D3) — change
 * both, and both test tables, together.
 *
 * Anything unknown is `consent` — the default-deny direction.
 */
import type { BlenderCompanionOperation, BridgeOperation, UnrealOperation } from './protocol';
import { classifyUnrealTool, type UnrealAccessModeLookup } from './unreal-tiers';

export type BridgeTier = 'allowed' | 'scripts' | 'consent' | 'refused';

export interface TierDecision {
  tier: BridgeTier;
  reason?: string;
}

export const SCRIPT_COMMANDS = new Set(['run_script', 'eval', 'eval_file', 'run']);
export const CONSENT_COMMANDS = new Set([
  'set_import_settings',
  'delete_gameobject',
  'delete_asset',
  'move_asset',
  'rename_asset',
  'package_remove',
  'package_resolve',
  'set_player_settings',
  'set_quality_settings',
  'set_physics_settings',
  'set_tags_layers',
  'set_lighting_settings',
  'set_navmesh_settings',
  'set_build_settings',
  'build_player',
]);
export const CONSENT_COMMAND_PATTERN = /^(delete|remove|move|rename|clear|reset|uninstall)_/;
export const ALLOWED_COMMAND_PATTERN =
  /^(get|find|list|search|create|add|set|instantiate|open|save|import|bake|capture|screenshot|console|editor|package_add|package_status|wait_for|recompile|run_tests|bt_|select|apply|assign|attach|duplicate|load|play|stop|pause|refresh|describe|inspect)/;

export const REFUSED_CLI: Record<string, string> = {
  command: 'use the unity_command tool',
  cmd: 'use the unity_command tool',
  open: 'use the unity_editor tool',
  close: 'use the unity_editor tool',
  run: 'not available through the Desktop Client Bridge',
  shell: 'not available through the Desktop Client Bridge',
  license: 'Unity licences are never touched by the Desktop Client Bridge',
  auth: 'Unity sign-in is never touched by the Desktop Client Bridge',
  mcp: 'not available through the Desktop Client Bridge',
  skill: 'not available through the Desktop Client Bridge',
  job: 'use the bridge_job tool',
};

/** first arg → allowed second args ('*' = any). */
export const ALLOWED_CLI: Record<string, string[] | '*'> = {
  status: '*',
  logs: '*',
  recompile: '*',
  test: '*',
  templates: '*',
  releases: '*',
  doctor: '*',
  docs: '*',
  list: '*',
  editors: ['list', 'path', 'running'],
  projects: ['info', 'verify'],
  vcs: ['diff', 'blame', 'status'],
  assets: ['export'],
  pipeline: ['list', 'list-versions', 'status'],
};

export const CONSENT_CLI = new Set([
  'install',
  'uninstall',
  'install-modules',
  'self-update',
  'build',
  'projects',
  'vcs',
  'assets',
  'pipeline',
]); // reached only when not ALLOWED above

const RANK: Record<'allowed' | 'scripts' | 'consent', number> = { allowed: 0, scripts: 1, consent: 2 };

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function classifyCommandName(name: string): TierDecision {
  if (SCRIPT_COMMANDS.has(name)) {
    return { tier: 'scripts' };
  }

  if (CONSENT_COMMANDS.has(name) || CONSENT_COMMAND_PATTERN.test(name)) {
    return { tier: 'consent' };
  }

  if (ALLOWED_COMMAND_PATTERN.test(name)) {
    return { tier: 'allowed' };
  }

  return { tier: 'consent', reason: 'unrecognised command — asking first' };
}

function classifyCommand(name: string, params: Record<string, unknown> | undefined): TierDecision {
  if (name === 'batch') {
    const commands = params?.commands;

    if (!Array.isArray(commands)) {
      return { tier: 'consent', reason: 'a batch without a commands list — asking first' };
    }

    let highest: TierDecision = { tier: 'allowed' };

    for (const entry of commands) {
      const innerName = entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined;

      if (typeof innerName !== 'string') {
        return { tier: 'consent', reason: 'a batch entry without a command name — asking first' };
      }

      // A nested batch is never unwrapped: it is classified by its name alone (unrecognised → consent).
      const inner = innerName === 'batch' ? { tier: 'consent' as const } : classifyCommandName(innerName);
      const innerRank = RANK[inner.tier as keyof typeof RANK];

      if (innerRank > RANK[highest.tier as keyof typeof RANK]) {
        highest = inner;
      }
    }

    return highest;
  }

  return classifyCommandName(name);
}

function classifyCli(args: string[]): TierDecision {
  if (!Array.isArray(args) || args.length === 0) {
    return { tier: 'refused', reason: 'an empty Unity CLI command' };
  }

  const [first, second] = args;

  if (hasOwn(REFUSED_CLI, first)) {
    return { tier: 'refused', reason: REFUSED_CLI[first] };
  }

  // Printing help changes nothing, whatever command it is asked of (a refused command stays refused above).
  if (args.some((arg) => arg === '--help' || arg === '-h')) {
    return { tier: 'allowed' };
  }

  if (hasOwn(ALLOWED_CLI, first)) {
    const allowed = ALLOWED_CLI[first];

    // A bare command group (no subcommand) only prints its help/list.
    if (allowed === '*' || second === undefined || allowed.includes(second)) {
      return { tier: 'allowed' };
    }
  }

  if (CONSENT_CLI.has(first)) {
    return { tier: 'consent' };
  }

  return { tier: 'consent' };
}

/** Why adopting a project the user made elsewhere asks first. */
const UNREAL_ADOPT_REASON = 'adopting a project made outside the Desktop Client Bridge — asking first';

/** Why `build_level` with `overwrite: true` asks first (D5). */
const UNREAL_OVERWRITE_LEVEL_REASON = 'replacing a level that already exists — asking first';

/** Why taking over an editor the user opened asks first (D8). */
const UNREAL_TAKEOVER_REASON = 'taking over an Unreal Editor the user opened — asking first';

/** Why opening an Unreal project by its path asks first (open-anywhere). */
const UNREAL_OPEN_PATH_REASON = 'opening an Unreal project outside its projects folder — asking first';

/** Why opening a Unity project by its path asks first (open-anywhere). */
const UNITY_OPEN_PATH_REASON = 'opening a Unity project outside its projects folder — asking first';

/** Why selecting or adopting a Blender project by its path asks first (open-anywhere). */
const BLENDER_OPEN_PATH_REASON = 'opening a Blender project outside its projects folder — asking first';

/** Why creating a project in a folder the operation names asks first, for every engine (open-anywhere). */
const CREATE_IN_FOLDER_REASON = 'creating a project in a folder you named — asking first';

/**
 * The tier of an Unreal operation (unreal-engine-control T5/T7, headless-unreal-control T5) — the helper's
 * `classifyUnrealOperation`, case for case. Adopting a project the user made elsewhere, opening a project by its path,
 * creating one in a folder the operation names (open-anywhere), replacing an existing level (`build_level` with
 * `overwrite: true`) and taking over a user-opened editor ask first; an editor script is the
 * scripts tier; an editor tool call takes the tool's own tier (D-P4); everything else is `allowed`.
 * @param op - An `unreal.*` operation.
 * @param lookupAccessMode - The tool catalog's access modes (D-P3); without it an unlisted tool asks first.
 * @returns The tier.
 */
function classifyUnrealOperation(op: UnrealOperation, lookupAccessMode?: UnrealAccessModeLookup): TierDecision {
  switch (op.kind) {
    case 'unreal.call':
      return classifyUnrealTool(
        { name: op.tool, accessMode: lookupAccessMode?.(op.tool), arguments: op.arguments },
        lookupAccessMode,
      );
    case 'unreal.project':
      return classifyUnrealProject(op);
    case 'unreal.editor':
      return op.action === 'takeover' ? { tier: 'consent', reason: UNREAL_TAKEOVER_REASON } : { tier: 'allowed' };
    default:
      return { tier: 'allowed' };
  }
}

/**
 * The tier of an `unreal.project` operation: adopt, open by path, create in a named folder and a level overwrite ask
 * first, an editor script needs Allow scripts, and everything else (a plain `build_level` included) runs straight away.
 * @param op - An `unreal.project` operation.
 * @returns The tier.
 */
function classifyUnrealProject(op: Extract<UnrealOperation, { kind: 'unreal.project' }>): TierDecision {
  if (op.action === 'adopt') {
    return { tier: 'consent', reason: UNREAL_ADOPT_REASON };
  }

  if (op.action === 'open' && op.path !== undefined) {
    return { tier: 'consent', reason: UNREAL_OPEN_PATH_REASON };
  }

  if (op.action === 'create' && op.path !== undefined) {
    return { tier: 'consent', reason: CREATE_IN_FOLDER_REASON };
  }

  if (op.action === 'build_level' && op.overwrite === true) {
    return { tier: 'consent', reason: UNREAL_OVERWRITE_LEVEL_REASON };
  }

  if (op.action === 'run_script') {
    return { tier: 'scripts' };
  }

  return { tier: 'allowed' };
}

/** The reason an operation the classifier does not know asks first. */
const UNRECOGNISED_OPERATION = 'unrecognised operation — asking first';

/** The `blender.setup` actions that run straight away: an update only ever touches the bridge's own install. */
const BLENDER_SETUP_ALLOWED_ACTIONS: ReadonlySet<string> = new Set(['status', 'install', 'update']);

/**
 * The tier of a Blender companion operation (validate-desktop-client-bridge T4) — the helper's
 * `classifyBlenderOperation`, case for case. Setup status, install and an update of the bridge's own install run
 * straight away (official source, checksum-verified); removing, and replacing a Blender the user installed, ask
 * first, as do adopting a folder the user made, selecting a project by its path and creating one in a folder the
 * operation names (open-anywhere). Everything else runs straight away.
 * @param op - A `blender.setup`, `blender.project` or `blender.serve` operation.
 * @returns The tier.
 */
function classifyBlenderOperation(op: BlenderCompanionOperation): TierDecision {
  switch (op.kind) {
    case 'blender.setup': {
      if (op.action === 'remove' || op.replaceUserInstall === true) {
        return { tier: 'consent' };
      }

      return BLENDER_SETUP_ALLOWED_ACTIONS.has(op.action)
        ? { tier: 'allowed' }
        : { tier: 'consent', reason: UNRECOGNISED_OPERATION };
    }
    case 'blender.project':
      return classifyBlenderProject(op);
    case 'blender.serve':
      return { tier: 'allowed' };
    default:
      return { tier: 'consent', reason: UNRECOGNISED_OPERATION };
  }
}

/**
 * The tier of a `blender.project` operation (the helper's `classifyBlenderProject`): adopt asks first (with the
 * open-anywhere reason when it names a path), as do select by path and create in a named folder; list, create and
 * select by name run straight away.
 * @param op - A `blender.project` operation.
 * @returns The tier.
 */
function classifyBlenderProject(op: Extract<BlenderCompanionOperation, { kind: 'blender.project' }>): TierDecision {
  const byPath = op.path !== undefined;

  if (op.action === 'create' && byPath) {
    return { tier: 'consent', reason: CREATE_IN_FOLDER_REASON };
  }

  if ((op.action === 'select' || op.action === 'adopt') && byPath) {
    return { tier: 'consent', reason: BLENDER_OPEN_PATH_REASON };
  }

  return op.action === 'adopt' ? { tier: 'consent' } : { tier: 'allowed' };
}

/**
 * The tier of a `unity.project` operation (the helper's `classifyUnityProject`): opening a project by its path and
 * creating one in a folder the operation names ask first (open-anywhere); list, open and create by name run straight
 * away.
 * @param op - A `unity.project` operation.
 * @returns The tier.
 */
function classifyUnityProject(op: Extract<BridgeOperation, { kind: 'unity.project' }>): TierDecision {
  if (op.path === undefined) {
    return { tier: 'allowed' };
  }

  if (op.action === 'open') {
    return { tier: 'consent', reason: UNITY_OPEN_PATH_REASON };
  }

  if (op.action === 'create') {
    return { tier: 'consent', reason: CREATE_IN_FOLDER_REASON };
  }

  return { tier: 'allowed' };
}

/**
 * Decides an operation's tier before anything is dispatched (D14). Anything unknown is `consent`.
 * @param op - The operation.
 * @param lookupAccessMode - For `unreal.call`: the access mode of an editor tool from the server's catalog (D-P3).
 * @returns The tier, with a reason when it is not plain.
 */
export function classifyOperation(op: BridgeOperation, lookupAccessMode?: UnrealAccessModeLookup): TierDecision {
  switch (op.kind) {
    case 'unreal.project':
    case 'unreal.editor':
    case 'unreal.tools':
    case 'unreal.call':
    case 'unreal.package':
    case 'unreal.serve':
      return classifyUnrealOperation(op, lookupAccessMode);
    case 'blender.setup':
    case 'blender.project':
    case 'blender.serve':
      return classifyBlenderOperation(op);
    case 'unity.command':
      return classifyCommand(op.name, op.params);
    case 'unity.cli':
      return classifyCli(op.args);
    case 'unity.script':
    case 'blender.script':
      return { tier: 'scripts' };
    case 'unity.list':
    case 'unity.capture':
    case 'unity.editor':
    case 'devserver.start':
    case 'devserver.status':
      return { tier: 'allowed' };
    case 'unity.project':
      return classifyUnityProject(op);
    default:
      return { tier: 'consent', reason: UNRECOGNISED_OPERATION };
  }
}
