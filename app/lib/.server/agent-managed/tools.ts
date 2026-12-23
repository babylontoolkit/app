/**
 * The managed agent's CUSTOM tool definitions (`_specs/managed-agents-engine_plan.md` D3, T3).
 *
 * Definitions only — the dispatcher that answers `agent.custom_tool_use` is T5's (and T8's for media).
 * Two rules shape this file:
 *
 * 1. **Argument names are the legacy tools' names.** The dispatcher passes `input` straight into
 *    today's executes (`workspace-tools.ts` write_file/edit_file/run_command/check_game/update_todos,
 *    `preview-tools.ts`, `media-tools.ts`, `file-tools.ts` read_file), so a renamed argument here would
 *    reach an execute that does not read it — a silently empty write, not an error. `tools.spec.ts`
 *    pins the names.
 * 2. **The array is hashed** (provisioning skips an unchanged agent, `provision.ts`), so it is a
 *    constant with a fixed order and fixed key order, and NOTHING gateway-dependent may appear in it:
 *    the legacy media descriptions name the active gateway's default model, which would make the agent
 *    definition change whenever `MEDIA_PROVIDER` does. Here the model is simply "leave unset for the
 *    default" and the dispatcher resolves it at call time.
 *
 * Paths are PROJECT-RELATIVE (`src/pages/Home.tsx`). The `project_` prefix is what keeps the user's
 * project apart from the Agent Reference, which the agent reads with the built-in read/glob/grep under
 * `/workspace/agent` (D4, D12).
 */
import type { BetaManagedAgentsCustomToolParams } from '@anthropic-ai/sdk/resources/beta/agents/agents';
import {
  BLENDER_PATHS_RELATIVE_TO,
  BRIDGE_TOOL_DESCRIPTIONS,
  type BridgeToolName,
  PROJECT_PATH_DESCRIPTIONS,
  PROJECT_TARGET_DESCRIPTIONS,
  UNITY_COMMAND_NAME_DESCRIPTION,
  UNITY_PROJECT_NAME_DESCRIPTION,
  UNREAL_ARGUMENT_DESCRIPTIONS,
} from '~/lib/.server/agent/bridge-tools';
import { SOUND_GATEWAY_FACTS } from '~/lib/media/provider-defaults';

/**
 * The per-second effect length the managed `duration` text quotes — read from fal's sound facts, never
 * typed, so the two cannot drift. A constant of the code, so the provisioned text stays deterministic.
 */
const FAL_EFFECT_SECONDS = SOUND_GATEWAY_FACTS.FAL.effectSeconds ?? { min: 0.5, max: 22, default: 5 };

type JsonSchema = Record<string, unknown>;

const str = (description: string): JsonSchema => ({ type: 'string', description });
const int = (description: string): JsonSchema => ({ type: 'integer', description });
const num = (description: string): JsonSchema => ({ type: 'number', description });
const bool = (description: string): JsonSchema => ({ type: 'boolean', description });

function custom(
  name: string,
  description: string,
  properties: Record<string, JsonSchema>,
  required: string[] = [],
): BetaManagedAgentsCustomToolParams {
  return {
    type: 'custom',
    name,
    description,
    input_schema: { type: 'object', properties, required },
  };
}

const PATH = 'Project-relative path, e.g. src/pages/Home.tsx';

/**
 * Appended to every bridge tool's shared description on the managed engine. The tools are declared on every
 * session whether or not a computer is connected (D-P1), so the text says when they work — in constant words,
 * never a device name, because this array is hashed.
 */
const BRIDGE_AVAILABILITY_NOTE =
  " A Desktop Client Bridge tool: it runs on the user's own computer, and only on a turn whose message says " +
  'the Desktop Client Bridge is connected — otherwise it answers that the bridge is unavailable and runs nothing.';

/**
 * Declares one Desktop Client Bridge tool with its shared description (`BRIDGE_TOOL_DESCRIPTIONS`).
 * @param name - The bridge tool, named exactly as `createBridgeTools` names it.
 * @param properties - Its arguments, named exactly as the legacy zod schema names them.
 * @returns The constant custom-tool definition.
 */
function bridgeTool(name: BridgeToolName, properties: Record<string, JsonSchema>): BetaManagedAgentsCustomToolParams {
  /*
   * Nothing is required: the legacy executes validate every argument themselves and answer a missing one
   * with a sentence the model can act on (`bridge-tools.ts`, "Never fatal").
   */
  return custom(name, `${BRIDGE_TOOL_DESCRIPTIONS[name]}${BRIDGE_AVAILABILITY_NOTE}`, properties);
}

/** The argument every project-scoped tool names its project with, last in each tool as in the zod schemas. */
const PROJECT_ARGUMENT = { project: str(PROJECT_TARGET_DESCRIPTIONS.project) };

/**
 * The Desktop Client Bridge tools (SPEC §4.17, unreal-engine-control D-P1) — the legacy `createBridgeTools` set,
 * declared as constant JSON-schema custom tools. The dispatcher runs each through that same execute, so the
 * argument names here are the legacy zod names (`managed-bridge.spec.ts` compares them). Adding a bridge tool
 * is one entry here and one in `createBridgeTools`; the dispatcher routes every name in this list.
 */
export const MANAGED_BRIDGE_TOOLS: readonly BetaManagedAgentsCustomToolParams[] = Object.freeze([
  bridgeTool('unity_project', {
    action: str('"list" (default), "open" or "create".'),
    name: str(UNITY_PROJECT_NAME_DESCRIPTION),
    path: str(PROJECT_PATH_DESCRIPTIONS.unity_project),
    companion: bool(PROJECT_TARGET_DESCRIPTIONS.companion),
  }),
  bridgeTool('unity_list_commands', {
    query: str('Filter the command list, e.g. "transform".'),
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unity_command', {
    name: str(UNITY_COMMAND_NAME_DESCRIPTION),
    params: { type: 'object', description: "The command's parameters as a JSON object." },
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unity_cli', {
    args: {
      type: 'array',
      items: { type: 'string' },
      description: 'The arguments after "unity" as a list of strings, e.g. ["status"].',
    },
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unity_run_script', {
    source: str('The C# source of the script.'),
    entry: str('The static method to call, as "Class.Method".'),
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('blender_run_script', {
    source: str('The Python (bpy) source of the script.'),
    inputs: {
      type: 'array',
      items: { type: 'string' },
      description: `Input files (a list), ${BLENDER_PATHS_RELATIVE_TO}.`,
    },
    outputs: {
      type: 'array',
      items: { type: 'string' },
      description: `Output files the script must write (a list), ${BLENDER_PATHS_RELATIVE_TO}.`,
    },
    timeoutSeconds: num('Timeout in seconds (default 600).'),
    ...PROJECT_ARGUMENT,
    engine: str(PROJECT_TARGET_DESCRIPTIONS.engine),
  }),

  /* The Blender companion tools (validate-desktop-client-bridge T4): setup, the companion project, and serving it. */
  bridgeTool('blender_setup', {
    action: str('"status" (default), "install", "update" or "remove".'),
    replaceUserInstall: bool(
      'For install and update: replace a Blender the user installed (true or false; asks the user first).',
    ),
  }),
  bridgeTool('blender_project', {
    action: str('"list" (default), "create", "adopt" or "select".'),
    name: str('The Blender project name, for create, adopt and select (e.g. "Forest").'),
    path: str(PROJECT_PATH_DESCRIPTIONS.blender_project),
    companion: bool(PROJECT_TARGET_DESCRIPTIONS.companion),
  }),
  bridgeTool('blender_serve', { action: str('"status" (default), "start" or "stop".'), ...PROJECT_ARGUMENT }),
  bridgeTool('unity_capture', {
    view: str('Which view to capture: "game" (default) or "scene".'),
    width: int('Width in pixels (default 1024, max 1024).'),
    height: int('Height in pixels (default 576, max 1024).'),
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unity_dev_server', {
    action: str('"status" (default) or "start".'),
    port: int('Port for start (optional).'),
    auto: bool('Let the dev server pick a free port (optional, true or false).'),
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unity_editor', { action: str('"status" (default), "open" or "close".'), ...PROJECT_ARGUMENT }),

  /* The Unreal tools (unreal-engine-control D-P2): the editor's own tools are never declared one by one. */
  bridgeTool('unreal_project', {
    action: str('"list" (default), "status", "create", "open", "adopt", "origins", "build_level" or "run_script".'),
    name: str('The Unreal project name, for create and open (e.g. "SpaceRace").'),
    path: str(PROJECT_PATH_DESCRIPTIONS.unreal_project),
    origins: {
      type: 'array',
      items: { type: 'string' },
      description:
        'For create and origins: the web origins the game is served from, e.g. ["https://mygame.example.com"].',
    },

    /* headless-unreal-control T5: appended after the existing arguments, in the zod order. */
    scene: { type: 'object', description: UNREAL_ARGUMENT_DESCRIPTIONS.scene },
    overwrite: bool(UNREAL_ARGUMENT_DESCRIPTIONS.overwrite),
    source: str(UNREAL_ARGUMENT_DESCRIPTIONS.source),
    timeoutSeconds: num(UNREAL_ARGUMENT_DESCRIPTIONS.timeoutSeconds),
    project: str(PROJECT_TARGET_DESCRIPTIONS.unrealProject),
    companion: bool(PROJECT_TARGET_DESCRIPTIONS.companion),
  }),
  bridgeTool('unreal_editor', {
    action: str('"status" (default), "start", "stop", "switch" or "takeover".'),
    window: str(UNREAL_ARGUMENT_DESCRIPTIONS.window),
    name: str(UNREAL_ARGUMENT_DESCRIPTIONS.takeoverName),
    path: str(UNREAL_ARGUMENT_DESCRIPTIONS.takeoverPath),
    project: str(PROJECT_TARGET_DESCRIPTIONS.unrealEditorProject),
  }),
  bridgeTool('unreal_tools', {
    toolset: str('Only this toolset, e.g. "LevelToolset" (optional).'),
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unreal_call', {
    tool: str('The exact tool name, as unreal_tools lists it.'),
    arguments: { type: 'object', description: "The tool's arguments as a JSON object." },
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unreal_package', {
    release: bool(UNREAL_ARGUMENT_DESCRIPTIONS.release),
    mobile: bool(UNREAL_ARGUMENT_DESCRIPTIONS.mobile),
    ...PROJECT_ARGUMENT,
  }),
  bridgeTool('unreal_serve', { action: str('"status" (default), "start" or "stop".'), ...PROJECT_ARGUMENT }),
  bridgeTool('bridge_job', {
    action: str('"status" (default), "wait" or "cancel".'),
    jobId: str('The job id, e.g. "brg_…".'),
    maxSeconds: num('How long to wait, in seconds (default 60, max 90).'),
  }),
]);

/** The Desktop Client Bridge tool names, in declaration order — what the dispatcher routes to `createBridgeTools`. */
export const MANAGED_BRIDGE_TOOL_NAMES: readonly string[] = Object.freeze(
  MANAGED_BRIDGE_TOOLS.map((toolDefinition) => toolDefinition.name),
);

export const MANAGED_CUSTOM_TOOLS: readonly BetaManagedAgentsCustomToolParams[] = Object.freeze([
  custom(
    'project_list',
    "List the files in the user's game project as project-relative paths. Pass `path` to list one directory.",
    { path: str('Optional project-relative directory, e.g. src/scripts') },
  ),
  custom(
    'project_read',
    "Read a file from the user's game project. Returns numbered lines; use offset/limit for long files.",
    {
      path: str(PATH),
      offset: int('1-based line to start from (optional)'),
      limit: int('Number of lines to return (optional)'),
    },
    ['path'],
  ),
  custom(
    'project_write',
    "Create a file, or replace a whole file, in the user's game project. Pass the COMPLETE file content — " +
      'never a fragment or a placeholder. Prefer project_edit to change part of an existing file. Text ' +
      'files only: images, audio and video come from the generate_* tools.',
    { path: str(PATH), content: str('The complete file content') },
    ['path', 'content'],
  ),
  custom(
    'project_edit',
    'Change part of an existing project file by replacing an exact string. `old_string` must match the ' +
      'file EXACTLY (whitespace and indentation included) and be unique in it — include surrounding lines, ' +
      'or pass `replace_all: true` to change every occurrence. Read the file first.',
    {
      path: str(PATH),
      old_string: str('The exact text to replace'),
      new_string: str('The replacement text'),
      replace_all: bool('Replace every occurrence (default false)'),
    },
    ['path', 'old_string', 'new_string'],
  ),
  custom(
    'project_grep',
    "Search the user's game project with a JavaScript regular expression. Returns file:line matches.",
    { pattern: str('JavaScript regular expression'), path: str('Optional project-relative directory to search') },
    ['pattern'],
  ),
  custom(
    'project_run',
    "Run an npm command in the project's sandbox and get its exit code and output. Allowed: " +
      '`npm install <pkg>` and `npm run <script>` (e.g. `npm run build`). Never `npm run dev` or ' +
      '`npm run preview` — the dev server is already running and the preview updates on its own.',
    { command: str('e.g. npm install @babylonjs/loaders') },
    ['command'],
  ),
  custom(
    'check_game',
    'Verify the game actually works: type-checks the project, loads the landing page, enters /play and checks ' +
      "the game runs the project's game platform's way — on BabylonJS, ThreeJS and Phaser with `gameMode` (the " +
      'registered game mode, which must create and draw its scene); on Generic Engine, Unreal Engine and Unity Engine `gameMode` is ' +
      'optional and the game frame is checked (loaded, and its bridge connected or the no-bridge fallback ' +
      'reported). Collects runtime errors and returns a screenshot. Call it after you change files, fix what it ' +
      'reports, and call it again until it passes. Your turn is not done until it passes.',
    {
      gameMode: str(
        'The registered game mode to play, e.g. KartRacerMode — needed on BabylonJS, ThreeJS and Phaser, optional on Generic Engine, Unreal Engine and Unity Engine',
      ),
      sceneUrl: str(
        'Optional scene URL to play (Generic Engine / Unreal Engine / Unity Engine: defaults to the first listed scene)',
      ),
    },
  ),
  custom(
    'update_todos',
    'Replace your todo list for this turn — the user sees it as a live checklist. Call it with every step ' +
      'before your first write, then as you go: exactly one item `in_progress` while you work on it, ' +
      '`completed` as soon as it is done.',
    {
      items: {
        type: 'array',
        description: 'The whole list, in order',
        items: {
          type: 'object',
          properties: {
            content: str('What this step does'),
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    ['items'],
  ),
  custom(
    'evaluate_in_game',
    'Run a JavaScript expression inside the RUNNING game in the preview and return its value — how you ' +
      'verify something works rather than inferring it from the code. `await` is supported; several ' +
      'statements need an explicit `return`. The project is ESM, so nothing is on `window`: reach the scene ' +
      'through the Babylon core module the page already loaded, by its exact URL: ' +
      "`const core = await import(performance.getEntriesByType('resource').map(e => e.name)" +
      ".find(n => n.includes('/@babylonjs/core/index.js') || n.includes('@babylonjs_core.js'))); " +
      'const scene = core.EngineStore.LastCreatedScene; return scene.meshes.length;`. To import a project ' +
      "module use its served path WITH the extension, e.g. `await import('/src/scripts/GemPickup.ts')`. " +
      'Large objects are truncated, so ask one narrow question.',
    { expression: str('A JavaScript expression, e.g. scene.meshes.length') },
    ['expression'],
  ),
  custom(
    'capture_game_screenshot',
    'Capture the current game frame and SEE it (a downscaled JPEG). `blank: true` means every sampled pixel ' +
      'is one colour; a blank frame is NOT proof the game renders nothing — check get_game_errors and ' +
      'inspect the scene with evaluate_in_game before concluding anything.',
    {},
  ),
  custom(
    'get_game_errors',
    'Uncaught exceptions and unhandled promise rejections thrown by the running game, newest last, with ' +
      'stack traces. Check this FIRST when a game looks broken — a runtime crash does not fail the build.',
    {},
  ),
  custom('get_game_console', 'Console output from the running game (log/info/warn/error/debug), newest last.', {
    level: { type: 'string', enum: ['log', 'info', 'warn', 'error', 'debug'], description: 'Filter to one level.' },
  }),
  custom(
    'generate_image',
    'Generate an image with the built-in AI image generator and save it into the project under ' +
      'public/assets/generated/. Returns the path to reference in code right away; the render finishes in ' +
      'the background — never wait or poll. Costs the user credits. Use for textures, sprites, backgrounds, ' +
      'logos, UI art.',
    {
      prompt: str('What to generate. Detailed and style-specific works best.'),
      model: str('Image model. Leave unset for the default.'),
      resolution: str('1K, 2K or 4K (8K on models that offer it). Default 2K. 1K is cheaper; larger costs more.'),
      aspect_ratio: str('e.g. 16:9, 1:1, 9:16, 4:3. Default 16:9.'),
      transparent: bool(
        'Set true when the art must sit OVER other content with nothing behind it (a logo over a hero, an ' +
          'emblem, a sprite, a UI icon): it is delivered as a real RGBA PNG — rendered with native alpha where ' +
          'the gateway has a model for it (the request may move to that model, at its price), otherwise cut ' +
          'out in a second pass for a couple of extra credits. ' +
          'Never ask for a transparent background in the prompt text — the generator paints a fake ' +
          'checkerboard; this flag is the only thing that produces real transparency.',
      ),
      output_format: str('png or jpg. Normally leave unset — opaque art defaults to jpg, transparent art is png.'),
      file_name: str('Preferred file name (without extension).'),
    },
    ['prompt'],
  ),
  custom(
    'generate_video',
    'Generate a video clip with the built-in AI video generator and save it into the project under ' +
      'public/assets/generated/. Returns the path to reference right away; renders take minutes and finish ' +
      'in the background. Expensive (hundreds of credits) — only when the user asked for video.',
    {
      prompt: str('What happens in the video.'),
      model: str('Video model. Leave unset for the default.'),
      mode: str('Quality mode, where the model has one. Leave unset for the default.'),
      sound: bool('Generate audio with the video. Default false.'),
      duration_seconds: num('Clip length in seconds. Default 5.'),
      resolution: str('Output resolution, where the model has a choice. Leave unset for the default.'),
      aspect_ratio: str('16:9, 9:16 or 1:1. Default 16:9.'),
      file_name: str('Preferred file name (without extension).'),
    },
    ['prompt'],
  ),
  custom(
    'generate_sound',
    'Generate a sound effect, a line of speech, or a music track and save it into the project under ' +
      'public/assets/generated/ as an MP3. Costs the user credits. kind=sound_effect (default) for gameplay ' +
      'audio — jumps, pickups, engines, impacts, UI clicks, ambience. kind=speech for spoken lines. ' +
      'kind=music only when the user asked for music (several times the price of an effect). Pass ONLY the ' +
      'fields that belong to the chosen kind. Renders happen in the background: reference the returned path now.',
    {
      prompt: str(
        'Effects: describe the sound (max 500 chars). Speech: the exact words (max 5000). Music: describe the track (max 3000).',
      ),
      kind: str('sound_effect (default), speech, or music.'),
      model: str('Leave unset for the default.'),
      file_name: str('Preferred file name (without extension).'),
      loop: bool('Effects only: make it loopable (ambience, engines).'),
      tempo: num('Effects only: requested BPM, 1-300.'),
      key: str('Effects only: musical key such as C or Am. Omit for any.'),
      voice: str('Speech only: ElevenLabs voice name or id.'),
      stability: num('Speech only: 0-1.'),
      similarity_boost: num('Speech only: 0-1.'),
      speech_style: num('Speech only: style exaggeration, 0-1. Not every speech model takes it.'),
      speed: num('Speech only: 0.7-1.2. Not every speech model takes it.'),
      language_code: str('Speech only, on the models that take one: two-letter ISO 639-1 code.'),
      instrumental: bool('Music only: no vocals. Default true.'),
      custom_mode: bool('Music only: exact lyrics/style mode; needs style+title.'),
      style: str('Custom music only: genre/mood.'),
      title: str('Custom music only: track title.'),
      negative_tags: str('Custom music only: styles to avoid.'),
      vocal_gender: str('Custom vocal music only: m or f.'),

      // Gateway-neutral on purpose: the managed agent is provisioned once, for every media gateway.
      duration: num(
        `Seconds. Effects, where the gateway prices them per second: ${FAL_EFFECT_SECONDS.min}-` +
          `${FAL_EFFECT_SECONDS.max}, default ${FAL_EFFECT_SECONDS.default}. ` +
          'Custom music on a Suno gateway (V5_5 only): 10-360.',
      ),
    },
    ['prompt'],
  ),

  /*
   * The project's MCP tools (§4.14, `_specs/managed-only_plan.md` D4). TWO constant tools rather than one
   * custom tool per MCP tool: the agent's tool list is hashed and fixed per rung, and a per-project list
   * would mean an idle-session update and a cold cache on every turn. The dispatcher resolves `mcp_call` by
   * (server, tool) exactly and relays it to the user's sandbox; the servers themselves validate arguments.
   */
  custom(
    'mcp_list_tools',
    "List the MCP tools running in the user's sandbox for this project, with each tool's server, " +
      'description and input schema. Call it when the user mentions an MCP tool or the turn message says ' +
      'MCP tools are available.',
    {},
  ),
  custom(
    'mcp_call',
    "Run one of the project's MCP tools in the user's sandbox and get its result. Pass the EXACT server and " +
      "tool names from mcp_list_tools — two servers may expose the same tool name — and the tool's arguments " +
      'as an object matching its input schema.',
    {
      server: str('The MCP server that owns the tool, exactly as mcp_list_tools reports it'),
      tool: str('The tool name, exactly as mcp_list_tools reports it'),
      arguments: { type: 'object', description: "The tool's arguments, matching its input schema" },
    },
    ['server', 'tool'],
  ),

  /*
   * The Desktop Client Bridge tools (§4.17, D-P1): ALWAYS declared, last, so the array stays one constant per
   * deploy. Whether a turn may use them is decided at dispatch (a connected computer, a Build turn, not the
   * first build), never by changing this list.
   */
  ...MANAGED_BRIDGE_TOOLS,
]);

export const MANAGED_CUSTOM_TOOL_NAMES: readonly string[] = Object.freeze(MANAGED_CUSTOM_TOOLS.map((t) => t.name));

/**
 * The built-in toolset (D4): everything off except read/glob/grep, which the agent uses on the Agent
 * Reference mounted under `/workspace/agent`. bash/write/edit stay DISABLED so nothing the model writes
 * can land anywhere but the project (SPEC §5).
 */
export const MANAGED_BUILTIN_TOOLSET = Object.freeze({
  type: 'agent_toolset_20260401' as const,
  default_config: { enabled: false },
  configs: [
    { name: 'read' as const, enabled: true },
    { name: 'glob' as const, enabled: true },
    { name: 'grep' as const, enabled: true },
  ],
});
