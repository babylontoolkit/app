/**
 * The Unity command vocabulary the Desktop Client Bridge speaks: Unity Pipeline 1.1.0's grouped names
 * (`gameobject set_transform`, `editor.playmode start`) and how a 0.x flat name (`set_transform`) or a legacy
 * parameter key (`dry_run`, `timeout_ms`) is normalised to them before anything is classified or run.
 *
 * The tables are the feature's shared tier tables (`unity-pipeline-1-1-bridge-migration_tier-tables.json`),
 * embedded verbatim — the Desktop Agent's `lib/bridge` carries the same tables. Change both together.
 *
 * Pure and client-safe; never mutates its inputs.
 */

/** The 0.x flat command names and the 1.x grouped names they became. `bt_<name>` is a rule, not an entry. */
export const LEGACY_COMMAND_NAMES: Readonly<Record<string, string>> = Object.freeze({
  add_animator_layer: 'animation.animator add_layer',
  add_animator_parameter: 'animation.animator add_parameter',
  add_animator_state: 'animation.animator add_state',
  add_animator_transition: 'animation.animator add_transition',
  add_component: 'component add',
  add_scene_to_build: 'scene add_to_build',
  add_timeline_clip: 'animation.timeline add_clip',
  add_timeline_track: 'animation.timeline add_track',
  apply_prefab_overrides: 'prefab apply_overrides',
  attach_script: 'script attach',
  audit: 'diagnostics run_audit',
  audit_status: 'diagnostics audit_status',
  bake_lighting: 'lighting bake',
  bake_navmesh: 'navmesh bake',
  bake_navmesh_surfaces: 'navmesh bake_surfaces',
  bake_occlusion_culling: 'occlusion bake',
  batch: 'job batch',
  build: 'build run',
  build_player: 'build run',
  build_status: 'build status',
  cancel_lighting_bake: 'lighting cancel_bake',
  cancel_navmesh_bake: 'navmesh cancel_bake',
  cancel_occlusion_bake: 'occlusion cancel_bake',
  cancel_tests: 'test cancel',
  capture_game_view: 'capture game_view',
  capture_scene_view: 'capture scene_view',
  clear_baked_lighting: 'lighting clear_bake',
  clear_console: 'console clear',
  clear_navmesh: 'navmesh clear_bake',
  clear_occlusion_culling: 'occlusion clear_bake',
  console: 'console get',
  console_status: 'console status',
  copy_asset: 'asset copy',
  create_animation_clip: 'animation.clip create',
  create_animator_controller: 'animation.animator create_controller',
  create_asset: 'asset create',
  create_folder: 'asset create_folder',
  create_gameobject: 'gameobject create',
  create_gameobjects: 'gameobject create_many',
  create_prefab: 'prefab create',
  create_prefab_variant: 'prefab create_variant',
  create_scene: 'scene create',
  create_script: 'script create',
  create_timeline: 'animation.timeline create',
  delete_asset: 'asset delete',
  delete_gameobject: 'gameobject delete',
  editor_focus: 'editor focus',
  editor_pause: 'editor.playmode pause',
  editor_play: 'editor.playmode start',
  editor_status: 'editor status',
  editor_stop: 'editor.playmode stop',
  eval: 'script eval',
  eval_file: 'script eval',
  find_assets: 'asset find',
  find_gameobjects: 'gameobject find',
  get_animation_clip: 'animation.clip get',
  get_animator_controller: 'animation.animator get_controller',
  get_audio_settings: 'settings.audio get',
  get_authoring_root: 'authoring get_root',
  get_build_settings: 'build get_settings',
  get_component_properties: 'component get_properties',
  get_graphics_settings: 'settings.graphics get',
  get_import_settings: 'asset get_import_settings',
  get_input_settings: 'settings.input get',
  get_lighting_settings: 'lighting get_settings',
  get_material_properties: 'material get_properties',
  get_navmesh_settings: 'navmesh get_settings',
  get_performance_stats: 'diagnostics get_performance',
  get_physics_settings: 'settings.physics get',
  get_player_settings: 'settings.player get',
  get_quality_settings: 'settings.quality get',
  get_runtime_pipeline_settings: 'settings.runtime_pipeline get',
  get_scene_hierarchy: 'scene get_hierarchy',
  get_selection: 'gameobject get_selection',
  get_serialized_fields: 'component get_fields',
  get_shader_properties: 'material get_shader_properties',
  get_tags_layers: 'settings.tags_layers get',
  get_time_settings: 'settings.time get',
  get_timeline: 'animation.timeline get',
  import_asset: 'asset import',
  instantiate_prefab: 'prefab instantiate',
  lighting_bake_status: 'lighting bake_status',
  list_build_profiles: 'build list_profiles',
  list_build_targets: 'build.target list',
  list_open_scenes: 'scene list_open',
  list_shaders: 'material list_shaders',
  list_tests: 'test list',
  menu: 'editor invoke_menu',
  move_asset: 'asset move',
  navmesh_bake_status: 'navmesh bake_status',
  occlusion_bake_status: 'occlusion bake_status',
  open_scene: 'scene open',
  package_add: 'package add',
  package_list: 'package list',
  package_remove: 'package remove',
  package_resolve: 'package resolve',
  package_search: 'package search',
  package_status: 'package status',
  read_text_file: 'asset read_text',
  recompile: 'script recompile',
  recompile_status: 'script recompile_status',
  reload_file: 'script.methodreload reload',
  reload_file_editor_interpreter: 'script.methodreload reload_editor',
  reload_file_player_interpreter: 'script.methodreload reload_player',
  remove_animation_curve: 'animation.clip remove_curve',
  remove_component: 'component remove',
  remove_scene_from_build: 'scene remove_from_build',
  rename_asset: 'asset rename',
  rename_gameobject: 'gameobject rename',
  revert_prefab_overrides: 'prefab revert_overrides',
  run: 'script run',
  run_script: 'script run',
  run_tests: 'test run',
  save_all: 'editor save_all',
  save_prefab_contents: 'prefab save_contents',
  save_scene: 'scene save',
  screenshot: 'capture game_view',
  search: 'editor search',
  set_active: 'gameobject set_active',
  set_active_scene: 'scene set_active',
  set_animation_curve: 'animation.clip set_curve',
  set_audio_settings: 'settings.audio set',
  set_authoring_root: 'authoring set_root',
  set_autotick: 'editor set_auto_tick',
  set_build_settings: 'build set_settings',
  set_component_properties: 'component set_properties',
  set_graphics_settings: 'settings.graphics set',
  set_import_settings: 'asset set_import_settings',
  set_input_settings: 'settings.input set',
  set_layer: 'gameobject set_layer',
  set_lighting_settings: 'lighting set_settings',
  set_material_properties: 'material set_properties',
  set_navmesh_settings: 'navmesh set_settings',
  set_parent: 'gameobject set_parent',
  set_physics_settings: 'settings.physics set',
  set_player_settings: 'settings.player set',
  set_quality_settings: 'settings.quality set',
  set_runtime_pipeline_settings: 'settings.runtime_pipeline set',
  set_selection: 'gameobject set_selection',
  set_serialized_field: 'component set_field',
  set_tag: 'gameobject set_tag',
  set_tags_layers: 'settings.tags_layers set',
  set_time_settings: 'settings.time set',
  set_transform: 'gameobject set_transform',
  switch_build_target: 'build.target switch',
  switch_build_target_status: 'build.target switch_status',
  test_status: 'test status',
  unpack_prefab: 'prefab unpack',
  wait_cancel: 'job wait_cancel',
  wait_for: 'job wait',
  wait_status: 'job wait_status',
  write_text_file: 'asset write_text',
});

/** The 0.x prefix of a Babylon Toolkit command: `bt_export_level` is `bt export_level` in 1.x. */
export const LEGACY_TOOLKIT_PREFIX = 'bt_';

/** The 1.x group every Babylon Toolkit command belongs to. */
export const TOOLKIT_GROUP = 'bt';

/** Per 1.x command name, the legacy parameter keys it still accepts and the 1.x key each becomes. */
export const LEGACY_PARAMETER_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  'animation.animator add_layer': {
    blendingMode: 'blending-mode',
    dry_run: 'dry-run',
  },
  'animation.animator add_parameter': {
    defaultValue: 'default-value',
    dry_run: 'dry-run',
  },
  'animation.animator add_state': {
    dry_run: 'dry-run',
    isDefault: 'is-default',
  },
  'animation.animator add_transition': {
    dry_run: 'dry-run',
    exitTime: 'exit-time',
    fromState: 'from-state',
    hasExitTime: 'has-exit-time',
    hasFixedDuration: 'has-fixed-duration',
    toState: 'to-state',
  },
  'animation.animator create_controller': {
    dry_run: 'dry-run',
  },
  'animation.clip create': {
    dry_run: 'dry-run',
    frameRate: 'frame-rate',
  },
  'animation.clip get': {
    includeKeys: 'include-keys',
  },
  'animation.clip remove_curve': {
    dry_run: 'dry-run',
  },
  'animation.clip set_curve': {
    dry_run: 'dry-run',
  },
  'animation.timeline add_clip': {
    dry_run: 'dry-run',
  },
  'animation.timeline add_track': {
    dry_run: 'dry-run',
    parentTrack: 'parent-track',
    trackType: 'track-type',
  },
  'animation.timeline create': {
    dry_run: 'dry-run',
    frameRate: 'frame-rate',
  },
  'asset copy': {
    dry_run: 'dry-run',
  },
  'asset create': {
    dry_run: 'dry-run',
  },
  'asset delete': {
    dry_run: 'dry-run',
  },
  'asset find': {
    search_in: 'search-in',
  },
  'asset import': {
    dry_run: 'dry-run',
  },
  'asset move': {
    dry_run: 'dry-run',
  },
  'asset read_text': {
    max_bytes: 'max-bytes',
  },
  'asset rename': {
    dry_run: 'dry-run',
    new_name: 'new-name',
  },
  'asset set_import_settings': {
    dry_run: 'dry-run',
  },
  'asset write_text': {
    dry_run: 'dry-run',
  },
  'build run': {
    dry_run: 'dry-run',
    outputPath: 'output-path',
    profileName: 'profile-name',
  },
  'build set_settings': {
    dry_run: 'dry-run',
  },
  'capture game_view': {
    include_inline_image: 'include-inline-image',
    max_resolution: 'max-resolution',
    output: 'output-path',
    save_path: 'output-path',
  },
  'capture scene_view': {
    include_inline_image: 'include-inline-image',
    max_resolution: 'max-resolution',
    output: 'output-path',
    save_path: 'output-path',
  },
  'console get': {
    since_session: 'since-session',
  },
  'diagnostics run_audit': {
    output: 'output-path',
  },
  'editor set_auto_tick': {
    enable: 'enabled',
    interval_ms: 'interval-ms',
  },
  'gameobject find': {
    hierarchy_path: 'hierarchy-path',
    include_inactive: 'include-inactive',
  },
  'gameobject set_parent': {
    world_position_stays: 'world-position-stays',
  },
  'gameobject set_selection': {
    instance_ids: 'instance-ids',
  },
  'job batch': {
    commands: 'operations',
    dry_run: 'dry-run',
    on_error: 'on-error',
    result_fields: 'result-fields',
  },
  'job wait': {
    on_met: 'on-met',
    poll_interval_ms: 'poll-interval-ms',
    return_history: 'return-history',
    timeout_s: 'timeout',
    tolerate_missing: 'tolerate-missing',
  },
  'job wait_cancel': {
    wait_id: 'wait-id',
  },
  'job wait_status': {
    wait_id: 'wait-id',
  },
  'lighting bake': {
    dry_run: 'dry-run',
  },
  'lighting clear_bake': {
    dry_run: 'dry-run',
    include_disk_cache: 'include-disk-cache',
  },
  'lighting set_settings': {
    dry_run: 'dry-run',
  },
  'material list_shaders': {
    includeBuiltin: 'include-builtin',
  },
  'material set_properties': {
    disableKeywords: 'disable-keywords',
    dry_run: 'dry-run',
    enableKeywords: 'enable-keywords',
    renderQueue: 'render-queue',
  },
  'navmesh bake': {
    dry_run: 'dry-run',
  },
  'navmesh clear_bake': {
    dry_run: 'dry-run',
  },
  'navmesh set_settings': {
    dry_run: 'dry-run',
  },
  'occlusion bake': {
    backface_threshold: 'backface-threshold',
    dry_run: 'dry-run',
    smallest_hole: 'smallest-hole',
    smallest_occluder: 'smallest-occluder',
  },
  'occlusion clear_bake': {
    dry_run: 'dry-run',
  },
  'package add': {
    dry_run: 'dry-run',
    identifier: 'name',
  },
  'package list': {
    include_indirect: 'include-indirect',
  },
  'package remove': {
    dry_run: 'dry-run',
    identifier: 'name',
  },
  'prefab instantiate': {
    scene_path: 'scene-path',
  },
  'prefab save_contents': {
    new_name: 'new-name',
    rename_child: 'rename-child',
    set_active_child: 'set-active-child',
  },
  'script create': {
    base_class: 'base-class',
  },
  'script run': {
    dry_run: 'dry-run',
  },
  'script.methodreload reload': {
    assemblyDir: 'assembly-dir',
  },
  'script.methodreload reload_editor': {
    assemblyDir: 'assembly-dir',
  },
  'settings.audio set': {
    dry_run: 'dry-run',
  },
  'settings.graphics set': {
    dry_run: 'dry-run',
  },
  'settings.input set': {
    dry_run: 'dry-run',
  },
  'settings.physics set': {
    dry_run: 'dry-run',
  },
  'settings.player set': {
    dry_run: 'dry-run',
  },
  'settings.quality set': {
    dry_run: 'dry-run',
  },
  'settings.runtime_pipeline set': {
    dry_run: 'dry-run',
  },
  'settings.tags_layers set': {
    dry_run: 'dry-run',
  },
  'settings.time set': {
    dry_run: 'dry-run',
  },
  'test run': {
    async_tests: 'async-tests',
    filter_type: 'filter-type',
    include_explicit: 'include-explicit',
  },
});

/**
 * Legacy parameter keys renamed for every command, after the command's own table: every table entry for `dry_run` maps
 * it to `dry-run`, and the spec states the rename for all commands — including those whose 0.x form had no dry run in
 * the catalog (`gameobject delete`, named case 68).
 */
export const UNIVERSAL_LEGACY_PARAMETER_NAMES: Readonly<Record<string, string>> = Object.freeze({
  dry_run: 'dry-run',
});

/**
 * Legacy millisecond parameters and the seconds parameter they become: `Math.ceil(milliseconds / 1000)`. An explicit
 * `timeout` (already in seconds) always wins and is never multiplied.
 */
export const MILLISECOND_PARAMETERS: Readonly<Record<string, string>> = Object.freeze({
  timeout_ms: 'timeout',
  time_budget_ms: 'timeout',
});

/** The exact sentences and tier reasons both ends give, word for word. */
export const UNITY_COMMAND_MESSAGES = Object.freeze({
  invalidName:
    'The command name must be a lower-case Unity command name such as "gameobject set_transform" — call unity_list_commands to see them.',
  unrecognised: 'unrecognised command — asking first',
  batchWithoutList: 'a batch without an operations list — asking first',
  batchEntryWithoutName: 'a batch entry without a command name — asking first',
  nestedBatch: 'a nested job batch — asking first',
});

/** A 1.x command name: a group (dotted subgroups allowed), one space, a verb. */
export const GROUPED_COMMAND_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)* [a-z][a-z0-9_]*$/;

/** A 0.x flat command name, still accepted and normalised. */
export const LEGACY_FLAT_COMMAND_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** The longest command name, grouped or flat, in characters. */
export const MAX_COMMAND_NAME_CHARS = 64;

/** The 1.x name of the command that runs a list of commands in one editor call. */
export const JOB_BATCH_COMMAND = 'job batch';

/** The parameter a `job batch` reads its inner list from. */
export const BATCH_OPERATIONS_PARAMETER = 'operations';

/** The 0.x capture command whose `view` parameter chose the view; 1.x has a command per view instead. */
const SCREENSHOT_COMMAND = 'screenshot';

/** Milliseconds in one second, for converting a legacy millisecond timeout. */
const MILLISECONDS_PER_SECOND = 1000;

/** A command after normalisation: its 1.x name and parameters, and the legacy name the model sent, if any. */
export interface NormalizedUnityCommand {
  /** The 1.x command name, such as `gameobject delete`. */
  name: string;

  /** The parameters with every legacy key renamed and every millisecond value converted to seconds. */
  params: Record<string, unknown>;

  /** The 0.x name the model used, when it was not already the 1.x name. */
  legacyName?: string;
}

/** A command name split into the group it belongs to and its verb. */
export interface CommandNameParts {
  /** The group, such as `editor.playmode`; empty for a flat (0.x) name. */
  group: string;

  /** The verb, such as `start`; the whole name for a flat (0.x) name. */
  verb: string;
}

/**
 * Whether a record has its own property of a name (never one inherited, such as `constructor`).
 * @param record - The record.
 * @param key - The property name.
 * @returns True when the record itself holds the key.
 */
function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Whether a value is a plain JSON object (not an array, null or a class instance).
 * @param value - The value.
 * @returns True for `{…}`.
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

/**
 * Whether a command name is one the bridge accepts: a 1.x grouped name of at most {@link MAX_COMMAND_NAME_CHARS}
 * characters, or a 0.x flat name. Extra whitespace, upper case, a third word or an option is refused, never repaired.
 * @param name - The name the model sent.
 * @returns True for a well-formed name.
 */
export function isUnityCommandName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length > MAX_COMMAND_NAME_CHARS) {
    return false;
  }

  return GROUPED_COMMAND_NAME.test(name) || LEGACY_FLAT_COMMAND_NAME.test(name);
}

/**
 * Splits a command name at its last space into its group and verb.
 * @param name - A command name.
 * @returns `{ group: 'editor.playmode', verb: 'start' }` for `editor.playmode start`; `{ group: '', verb: name }` for a
 *   flat name.
 */
export function splitCommandName(name: string): CommandNameParts {
  const separatorIndex = name.lastIndexOf(' ');

  if (separatorIndex < 0) {
    return { group: '', verb: name };
  }

  return { group: name.slice(0, separatorIndex), verb: name.slice(separatorIndex + 1) };
}

/**
 * The 1.x name of a command: the legacy table's entry, the `bt_<name>` → `bt <name>` rule, or the name unchanged.
 * @param name - The name the model sent.
 * @returns The 1.x name.
 */
function resolveCommandName(name: string): string {
  if (hasOwn(LEGACY_COMMAND_NAMES, name)) {
    return LEGACY_COMMAND_NAMES[name];
  }

  const toolkitVerb = name.startsWith(LEGACY_TOOLKIT_PREFIX) ? name.slice(LEGACY_TOOLKIT_PREFIX.length) : '';

  return toolkitVerb.length > 0 ? `${TOOLKIT_GROUP} ${toolkitVerb}` : name;
}

/**
 * Renames legacy keys in place, walking the rename table in its own order (the helper's `renameKeys`): the first table
 * entry for a 1.x key wins, a 1.x key already given wins over every legacy key, and the legacy key is dropped either
 * way. A renamed key moves to the end, as it does on the helper, so the CLI call lists parameters in the same order.
 * @param params - The caller's own copy of the parameters; changed in place.
 * @param renames - Legacy keys and their 1.x keys, in table order.
 */
function renameKeys(params: Record<string, unknown>, renames: Readonly<Record<string, string>>): void {
  for (const [legacyKey, newKey] of Object.entries(renames)) {
    if (!hasOwn(params, legacyKey)) {
      continue;
    }

    if (!hasOwn(params, newKey)) {
      params[newKey] = params[legacyKey];
    }

    delete params[legacyKey];
  }
}

/**
 * A copy of a command's parameters with every legacy key renamed: the command's own table, then the renames every
 * command shares.
 * @param commandName - The 1.x command name.
 * @param params - The parameters as sent.
 * @returns A new parameter object.
 */
function renameLegacyParameters(commandName: string, params: Record<string, unknown>): Record<string, unknown> {
  const renamed: Record<string, unknown> = { ...params };

  if (hasOwn(LEGACY_PARAMETER_NAMES, commandName)) {
    renameKeys(renamed, LEGACY_PARAMETER_NAMES[commandName]);
  }

  renameKeys(renamed, UNIVERSAL_LEGACY_PARAMETER_NAMES);

  return renamed;
}

/**
 * Converts every legacy millisecond parameter to its seconds parameter, rounding up. An explicit seconds value wins and
 * the millisecond key is dropped; a millisecond value that is not a number is left for the command to refuse.
 * @param params - Parameters after the legacy keys are renamed; changed in place (the caller's own copy).
 * @returns The same object.
 */
function convertMillisecondParameters(params: Record<string, unknown>): Record<string, unknown> {
  for (const [millisecondKey, secondsKey] of Object.entries(MILLISECOND_PARAMETERS)) {
    const milliseconds = params[millisecondKey];

    if (!hasOwn(params, millisecondKey) || typeof milliseconds !== 'number' || !Number.isFinite(milliseconds)) {
      continue;
    }

    delete params[millisecondKey];

    if (!hasOwn(params, secondsKey)) {
      params[secondsKey] = Math.ceil(milliseconds / MILLISECONDS_PER_SECOND);
    }
  }

  return params;
}

/**
 * Normalises one command's name and parameters, without looking inside a batch's list. The 0.x `screenshot` becomes
 * `capture scene_view` when its `view` is `scene`, else `capture game_view`; its `view` is dropped either way.
 * @param name - The name the model sent.
 * @param params - The parameters the model sent.
 * @returns The normalised command.
 */
function normalizeSingleCommand(name: string, params: Record<string, unknown>): NormalizedUnityCommand {
  let sentParams: Record<string, unknown> = params;
  let commandName = resolveCommandName(name);

  if (name === SCREENSHOT_COMMAND) {
    const { view, ...paramsWithoutView } = params;

    commandName = view === 'scene' ? LEGACY_COMMAND_NAMES.capture_scene_view : LEGACY_COMMAND_NAMES.capture_game_view;
    sentParams = paramsWithoutView;
  }

  const normalizedParams = convertMillisecondParameters(renameLegacyParameters(commandName, sentParams));

  return commandName === name
    ? { name: commandName, params: normalizedParams }
    : { name: commandName, params: normalizedParams, legacyName: name };
}

/**
 * The command name a batch entry carries: its `command`, or the bridge's legacy `name`.
 * @param entry - One entry of a batch's list.
 * @returns The name, or undefined when the entry names none.
 */
function batchEntryCommandName(entry: unknown): string | undefined {
  if (!isPlainRecord(entry)) {
    return undefined;
  }

  if (typeof entry.command === 'string') {
    return entry.command;
  }

  return typeof entry.name === 'string' ? entry.name : undefined;
}

/**
 * Normalises one entry of a batch's list: its name moves to `command` in its 1.x spelling and its parameters are
 * renamed. A nested batch's own list is left as it is, for the classifier to refuse.
 * @param entry - One entry as sent.
 * @returns A new entry, or the entry itself when it names no command.
 */
function normalizeBatchEntry(entry: unknown): unknown {
  const commandName = batchEntryCommandName(entry);

  if (commandName === undefined || !isPlainRecord(entry)) {
    return entry;
  }

  const entryParams = isPlainRecord(entry.params) ? entry.params : {};
  const normalized = normalizeSingleCommand(commandName, entryParams);
  const normalizedEntry: Record<string, unknown> = { ...entry, command: normalized.name };

  // The legacy `name` moved to `command`; when the entry already had a `command`, `name` is left as it was.
  if (typeof entry.command !== 'string') {
    delete normalizedEntry.name;
  }

  if (isPlainRecord(entry.params)) {
    normalizedEntry.params = normalized.params;
  }

  return normalizedEntry;
}

/**
 * Normalises a Unity command to its 1.x name and parameters before it is classified, described or run: a 0.x flat name
 * through {@link LEGACY_COMMAND_NAMES} (and `bt_<name>` → `bt <name>`), legacy parameter keys through
 * {@link LEGACY_PARAMETER_NAMES}, and millisecond timeouts to seconds. A `job batch` (or legacy `batch`) also has its
 * list normalised one level deep: legacy `commands` → `operations`, each entry's `name` → `command`. A 1.x name passes
 * through, though its parameters are still normalised. The inputs are never changed.
 * @param name - The command name the model sent.
 * @param params - The parameters the model sent; anything but a plain object counts as none.
 * @returns The 1.x command, with `legacyName` when the model used a 0.x name.
 * @example
 * normalizeUnityCommand('delete_gameobject', { target: 'Crate' });
 * // → { name: 'gameobject delete', params: { target: 'Crate' }, legacyName: 'delete_gameobject' }
 */
export function normalizeUnityCommand(name: string, params: unknown): NormalizedUnityCommand {
  const normalized = normalizeSingleCommand(name, isPlainRecord(params) ? params : {});
  const operations = normalized.params[BATCH_OPERATIONS_PARAMETER];

  if (normalized.name !== JOB_BATCH_COMMAND || !Array.isArray(operations)) {
    return normalized;
  }

  const normalizedOperations: unknown[] = operations.map(normalizeBatchEntry);

  return { ...normalized, params: { ...normalized.params, [BATCH_OPERATIONS_PARAMETER]: normalizedOperations } };
}
