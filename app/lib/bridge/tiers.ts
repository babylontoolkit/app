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
import {
  BATCH_OPERATIONS_PARAMETER,
  isPlainRecord,
  JOB_BATCH_COMMAND,
  normalizeUnityCommand,
  splitCommandName,
  UNITY_COMMAND_MESSAGES,
} from './unity-command-names';
import { classifyUnrealTool, type UnrealAccessModeLookup } from './unreal-tiers';

export type BridgeTier = 'allowed' | 'scripts' | 'consent' | 'refused';

export interface TierDecision {
  tier: BridgeTier;
  reason?: string;
}

/** The 1.x commands that run C# the model wrote: the scripts tier. */
export const SCRIPT_COMMANDS: ReadonlySet<string> = new Set(['script eval', 'script run']);

/** The 1.x commands that change project-wide settings, build, or touch the editor itself: always asked first. */
export const CONSENT_COMMANDS: ReadonlySet<string> = new Set([
  'asset set_import_settings',
  'bt automation',
  'bt deploy',
  'build run',
  'build set_settings',
  'editor invoke_menu',
  'editor quit',
  'lighting set_settings',
  'navmesh set_settings',
  'package resolve',
  'settings.audio set',
  'settings.graphics set',
  'settings.input set',
  'settings.multiplayer_roles set',
  'settings.physics set',
  'settings.player set',
  'settings.quality set',
  'settings.runtime_pipeline set',
  'settings.tags_layers set',
  'settings.time set',
]);

/** A verb that starts with one of these destroys or moves something, in any group: always asked first. */
export const DESTRUCTIVE_VERB_PREFIXES: readonly string[] = Object.freeze([
  'delete',
  'remove',
  'move',
  'rename',
  'clear',
  'reset',
  'uninstall',
]);

/** The 1.x commands that run straight away. Anything in none of these tables asks first (default deny). */
export const ALLOWED_COMMANDS: ReadonlySet<string> = new Set([
  'animation.animator add_layer',
  'animation.animator add_parameter',
  'animation.animator add_state',
  'animation.animator add_transition',
  'animation.animator create_controller',
  'animation.animator get_controller',
  'animation.clip create',
  'animation.clip get',
  'animation.clip set_curve',
  'animation.timeline add_clip',
  'animation.timeline add_track',
  'animation.timeline create',
  'animation.timeline get',
  'asset create',
  'asset create_folder',
  'asset find',
  'asset get_import_settings',
  'asset import',
  'authoring get_root',
  'authoring set_root',
  'bt bake_timelines',
  'bt build_content_manifest',
  'bt build_game_assets',
  'bt build_game_assets_status',
  'bt build_project',
  'bt deploy_status',
  'bt deploy_targets',
  'bt devserver_start',
  'bt devserver_status',
  'bt export_animation',
  'bt export_level',
  'bt export_prefab',
  'bt license',
  'bt refresh',
  'bt status',
  'build get_settings',
  'build list_profiles',
  'build.target list',
  'capture game_view',
  'capture scene_view',
  'component add',
  'component get_fields',
  'component get_properties',
  'component set_field',
  'component set_properties',
  'console get',
  'console status',
  'diagnostics get_performance',
  'editor focus',
  'editor save_all',
  'editor search',
  'editor set_auto_tick',
  'editor status',
  'editor.playmode pause',
  'editor.playmode start',
  'editor.playmode stop',
  'gameobject create',
  'gameobject create_many',
  'gameobject find',
  'gameobject get_selection',
  'gameobject set_active',
  'gameobject set_layer',
  'gameobject set_parent',
  'gameobject set_selection',
  'gameobject set_tag',
  'gameobject set_transform',
  'job wait',
  'lighting bake',
  'lighting get_settings',
  'material get_properties',
  'material get_shader_properties',
  'material list_shaders',
  'material set_properties',
  'navmesh bake',
  'navmesh bake_surfaces',
  'navmesh get_settings',
  'occlusion bake',
  'package add',
  'package status',
  'prefab apply_overrides',
  'prefab create',
  'prefab create_variant',
  'prefab instantiate',
  'prefab save_contents',
  'scene add_to_build',
  'scene create',
  'scene get_hierarchy',
  'scene list_open',
  'scene open',
  'scene save',
  'scene set_active',
  'script attach',
  'script create',
  'script recompile',
  'script recompile_status',
  'settings.audio get',
  'settings.graphics get',
  'settings.input get',
  'settings.physics get',
  'settings.player get',
  'settings.quality get',
  'settings.runtime_pipeline get',
  'settings.tags_layers get',
  'settings.time get',
  'test list',
  'test run',
]);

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

  /*
   * Unity CLI 1.4.0's read-only verbs: version and changelog report, commands lists, and `wait ready`
   * only waits for the editor to load — `wait operation` and `preflight` keep the default (consent).
   */
  version: '*',
  changelog: '*',
  commands: '*',
  wait: ['ready'],
  editors: ['list', 'path', 'running'],
  projects: ['info', 'verify'],
  vcs: ['diff', 'blame', 'status'],
  assets: ['export'],
  pipeline: ['editors', 'list-versions', 'status'],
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

/** How strict each command tier is: a batch takes the strictest tier among its commands. */
const COMMAND_TIER_RANK: Record<BridgeTier, number> = { allowed: 0, scripts: 1, consent: 2, refused: 3 };

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * The tier of one 1.x command name: scripts, then consent (the consent table or a destructive verb in any group), then
 * allowed; anything else asks first.
 * @param name - A normalised (1.x) command name.
 * @returns The tier, with the reason when the command is not recognised.
 */
function classifyCommandName(name: string): TierDecision {
  if (SCRIPT_COMMANDS.has(name)) {
    return { tier: 'scripts' };
  }

  const { verb } = splitCommandName(name);
  const isDestructiveVerb = DESTRUCTIVE_VERB_PREFIXES.some((prefix) => verb.startsWith(prefix));

  if (CONSENT_COMMANDS.has(name) || isDestructiveVerb) {
    return { tier: 'consent' };
  }

  if (ALLOWED_COMMANDS.has(name)) {
    return { tier: 'allowed' };
  }

  return { tier: 'consent', reason: UNITY_COMMAND_MESSAGES.unrecognised };
}

/**
 * The tier of a normalised `job batch`: the highest tier of its inner commands. A batch without an operations list, an
 * entry without a command name and a nested batch (in any spelling) all ask first.
 * @param params - The batch's normalised parameters.
 * @returns The tier, with a reason when the batch itself asks first.
 */
function classifyBatch(params: Record<string, unknown>): TierDecision {
  const operations = params[BATCH_OPERATIONS_PARAMETER];

  if (!Array.isArray(operations)) {
    return { tier: 'consent', reason: UNITY_COMMAND_MESSAGES.batchWithoutList };
  }

  let highest: TierDecision = { tier: 'allowed' };

  for (const entry of operations) {
    // Normalising moved every legacy entry `name` to `command`, so `command` is the only name left to read.
    const innerName: unknown = isPlainRecord(entry) ? entry.command : undefined;

    if (typeof innerName !== 'string') {
      return { tier: 'consent', reason: UNITY_COMMAND_MESSAGES.batchEntryWithoutName };
    }

    // A nested batch is never unwrapped: its entries were normalised one level only, so `batch` is `job batch` here.
    if (innerName === JOB_BATCH_COMMAND) {
      return { tier: 'consent', reason: UNITY_COMMAND_MESSAGES.nestedBatch };
    }

    const inner = classifyCommandName(innerName);

    if (COMMAND_TIER_RANK[inner.tier] > COMMAND_TIER_RANK[highest.tier]) {
      highest = inner;
    }
  }

  return highest;
}

/**
 * The tier of a `unity.command`: its name and parameters are normalised to 1.x first, then classified.
 * @param name - The command name the model sent (1.x or a 0.x legacy name).
 * @param params - The parameters the model sent.
 * @returns The tier.
 */
function classifyCommand(name: string, params: unknown): TierDecision {
  const command = normalizeUnityCommand(name, params);

  return command.name === JOB_BATCH_COMMAND ? classifyBatch(command.params) : classifyCommandName(command.name);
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
