/**
 * Per-turn Desktop Client Bridge notes (SPEC §4.17, D37) — what the model is told about the user's machine this
 * turn: the paired device is online (the Unity, Unreal and Blender projects it knows, wherever they are, what it
 * runs, and whether scripts may run — D58) or offline, which project is this game's companion (or the name to create it
 * under), which bridge jobs finished since the last turn, and — from the helper's own report only (D55) — which Unity
 * projects' scene servers are running. Every project is named by its name, and every call that works in one names it.
 *
 * 🔴 PLACEMENT: the proxy pushes these AFTER the last cache breakpoint (immediately after the discuss
 * note). They change turn to turn — presence, job rows — so anywhere ahead of a breakpoint would
 * re-write a cached entry at the 2x cache-write rate every time a helper connects or a job finishes.
 *
 * They live here rather than in `buildProjectNotes` because they need per-turn SERVER state (presence
 * and the job rows) that `buildProjectNotes`'s pure inputs do not carry. Pure: no I/O.
 */
import {
  COMPANION_ENGINE_BY_PLATFORM,
  ENGINE_LABELS,
  FALLBACK_COMPANION_NAME,
  freeCompanionName,
  knownProjects,
  projectReference,
  projectsOfCompanion,
  type CompanionEngine,
  type NamedProject,
  type ProjectCompanion,
} from '~/lib/bridge/companions';
import {
  blenderServeUrl,
  MIN_BLENDER_VERSION,
  type BridgeBlenderInfo,
  type BridgeBlenderProject,
  type BridgeHello,
  type BridgeUnityProject,
  type BridgeUnrealOpenEditor,
  type BridgeUnrealProject,
  type UnrealEngineInfo,
} from '~/lib/bridge/protocol';
import { unityStateLine } from '~/lib/bridge/unity-editors';
import {
  launcherVersion,
  MIN_UNREAL_VERSION,
  unrealEngineFor,
  WASM_MISSING_WARNING,
} from '~/lib/bridge/unreal-engines';
import { isScriptsAllowed } from '~/lib/.server/bridge/store';
import { blenderReferenceFor } from '~/lib/.server/prompt/sources';
import type { GamePlatformId } from '~/types/game-registry';

export interface BridgeTurnNotesInput {
  bridgeTurn: {
    state: 'none' | 'disabled' | 'offline' | 'online';
    device?: { name: string; allowScripts?: boolean };
    hello?: BridgeHello;
  };
  finishedJobs: Array<{ id: string; operation: string; status: string; resultText?: string; error?: string }>;

  /** The project's game platform: an Unreal project's note also states the computer's Unreal state (T7). */
  gamePlatform?: GamePlatformId;

  /** The game's companion project, when it has one. */
  companion?: ProjectCompanion;

  /** The name to create the companion under, made from the game's name. */
  companionName?: string;
}

/** At most this many project names ride in the note; the rest are counted. */
const MAX_PROJECT_NAMES = 20;

/** At most this many of a scene server's scenes ride in the note. */
const MAX_SCENE_NAMES = 20;

/**
 * One engine's projects as the note lists them: at most `MAX_PROJECT_NAMES`, the rest counted.
 * @param engine - The engine the projects belong to.
 * @param projects - Each project, already in words.
 * @returns For example `Unity projects: Racer (Toolkit 9.29.0), Kart.` or `Blender projects: none yet.`
 */
function projectsLine(engine: CompanionEngine, projects: readonly string[]): string {
  const shown = projects.slice(0, MAX_PROJECT_NAMES).join(', ') || 'none yet';
  const more = projects.length - MAX_PROJECT_NAMES;

  return `${ENGINE_LABELS[engine]} projects: ${shown}${more > 0 ? ` (and ${more} more)` : ''}.`;
}

/**
 * A project's name with the facts about it in brackets.
 * @param project - A project of the hello.
 * @param facts - What is worth knowing about it now; empty entries are dropped.
 * @returns For example `Arena (editor ready, hidden window)`, or the bare name.
 */
function projectWithFacts(
  project: BridgeUnityProject | BridgeUnrealProject | BridgeBlenderProject,
  facts: ReadonlyArray<string | undefined>,
): string {
  const known = facts.filter(Boolean).join('; ');

  return known ? `${projectReference(project)} (${known})` : projectReference(project);
}

/**
 * The Unity projects line: every project the helper knows, with its Babylon Toolkit version.
 * @param hello - The helper's latest hello.
 * @returns The line.
 */
function unityProjectsLine(hello: BridgeHello | undefined): string {
  const projects = knownProjects(hello, 'unity').map((project) =>
    projectWithFacts(project, [project.toolkitVersion && `Toolkit ${project.toolkitVersion}`]),
  );

  return projectsLine('unity', projects);
}

/**
 * The Unreal projects line: every project the helper knows, with its editor and web export server while they run.
 * @param hello - The helper's latest hello.
 * @returns The line.
 */
function unrealProjectsLine(hello: BridgeHello | undefined): string {
  const projects = knownProjects(hello, 'unreal').map((project) =>
    projectWithFacts(project, [unrealEditorFact(project), unrealServeFact(project)]),
  );

  return projectsLine('unreal', projects);
}

/**
 * The state of an Unreal project's editor, in words.
 * @param project - A project of the hello.
 * @returns For example `editor ready, hidden window`, or undefined while no editor of it runs.
 */
function unrealEditorFact({ editor }: BridgeUnrealProject): string | undefined {
  if (!editor || editor.state === 'stopped') {
    return undefined;
  }

  return `editor ${editor.state}${editor.window ? `, ${editor.window} window` : ''}`;
}

/**
 * Where an Unreal project's packaged web export is served, in words.
 * @param project - A project of the hello.
 * @returns For example `web export served at http://localhost:9010`, or undefined while it is not served.
 */
function unrealServeFact({ serve }: BridgeUnrealProject): string | undefined {
  return serve?.running && serve.origin ? `web export served at ${serve.origin}` : undefined;
}

/**
 * The Blender projects line: every project the helper knows, and where the `export/` of each served one is.
 * @param hello - The helper's latest hello.
 * @returns The line.
 */
function blenderProjectsLine(hello: BridgeHello | undefined): string {
  const projects = knownProjects(hello, 'blender').map((project) =>
    projectWithFacts(project, [project.serve && `export/ served at ${blenderServeUrl(project.serve.port)}`]),
  );

  return projectsLine('blender', projects);
}

/** How a call says which project it works in. Paths in a call are always relative to that project. */
export const NAME_THE_PROJECT_NOTE =
  "Every call that works in a project names it: pass project with a name listed below. Without project the call works in this game's companion project, when it has one. Paths are relative to the project the call works in. A call can name any of these projects; none has to be opened first.";

/**
 * The `--no-scripts` sentence (D58) — word for word the helper's refusal. It names the switch as having no effect
 * so the model never tells the user to turn on a switch that is already on (verifier, 2026-09-29).
 */
export const SCRIPTS_DISABLED_LOCALLY_NOTE =
  'Scripts are disabled on this computer (--no-scripts) — the Allow scripts switch has no effect; the user must re-run the install command from the Desktop Client Bridge dialog without --no-scripts.';

/**
 * Projects can live anywhere on the user's computer (open-anywhere): the model opens one by the path the user gives,
 * which asks the user once, and by name after that. The hello carries names only, never paths (D7).
 */
export const OPEN_ANYWHERE_NOTE =
  "Projects can live anywhere on this computer: when the user gives a project's path, open it with that path (the user is asked once); after that it is listed and named like the others.";

/** Replies are for the user: plain words, never a tool name or a job id (verifier, 2026-09-29). */
export const PLAIN_WORDS_NOTE =
  'Speak to the user in plain words — never name these tools (unity_command, unity_project, …) or internal job ids in replies.';

/**
 * The scripts state in one line (D58). The helper's `--no-scripts` wins over the switch (it refuses on the
 * computer whatever the dispatch says); otherwise it reads the switch exactly as the dispatch does
 * (`isScriptsAllowed` — ON unless explicitly `false`), or the note would tell the model the opposite of what runs. The model is told where the switch
 * is so it can tell the user — never to run a command.
 */
export function scriptsStateLine(
  device: { allowScripts?: boolean } | undefined,
  hello: Pick<BridgeHello, 'scriptsDisabledLocally'> | undefined,
): string {
  if (hello?.scriptsDisabledLocally) {
    return SCRIPTS_DISABLED_LOCALLY_NOTE;
  }

  if (isScriptsAllowed(device)) {
    return 'Scripts: on.';
  }

  return 'Scripts: off — the user can turn on Allow scripts in the Desktop Client Bridge dialog (the cube icon).';
}

/**
 * One engine as the Unreal note lists it: its version, and why it cannot be used when it cannot.
 * @param engine - A discovered engine.
 * @returns For example `Unreal Engine 5.9.0` or `Unreal Engine 5.8.1 (not usable: …)`.
 */
function engineText(engine: UnrealEngineInfo): string {
  const name = `Unreal Engine ${engine.version}`;

  if (!engine.usable) {
    return `${name} (not usable: ${engine.reason ?? 'no reason given'})`;
  }

  return engine.hasWasmPlatform ? name : `${name} (no Wasm platform)`;
}

/**
 * What stops Unreal work on this computer, in one sentence, or null when nothing does: no engine, no usable engine
 * (too old, or no Unreal MCP), or — for packaging only — no usable engine with the Wasm platform.
 * @param hello - The helper's latest hello.
 * @returns The sentence, or null.
 */
function unrealProblem(hello: BridgeHello | undefined): string | null {
  const engines = hello?.unrealEngines ?? [];

  if (engines.length === 0) {
    return `No Unreal Engine was found on this computer — the user must install Unreal Engine ${MIN_UNREAL_VERSION} or newer from the Epic Games Launcher before any Unreal work.`;
  }

  const engine = unrealEngineFor(hello);

  if (!engine) {
    const reasons = engines.map((unusable) => unusable.reason ?? `Unreal Engine ${unusable.version} cannot be used.`);

    return `No usable Unreal Engine on this computer: ${reasons.join(' ')}`;
  }

  const canPackage = engines.some(({ usable, hasWasmPlatform }) => usable && hasWasmPlatform);

  return canPackage ? null : WASM_MISSING_WARNING(launcherVersion(engine.version));
}

/**
 * The Unreal note of an Unreal-platform project's turn (unreal-engine-control T7): the engines and their versions,
 * the projects the bridge knows with the state of each one's editor, the projects open in an editor, and what is
 * missing.
 * @param hello - The helper's latest hello.
 * @returns The note.
 */
export function unrealStateNote(hello: BridgeHello | undefined): string {
  const engines = (hello?.unrealEngines ?? []).map(engineText);
  const lines = [
    `Engines: ${engines.join(', ') || 'none'}.`,
    unrealProjectsLine(hello),
    openUnrealEditorsText(hello?.unrealOpenEditors),
    hiddenEditorAvailabilityText(hello?.unrealHiddenEditor),
    unrealProblem(hello),
  ];

  return `# Unreal on this computer\n\n${lines.filter(Boolean).join(' ')}`;
}

/**
 * The open-projects line of the Unreal note (headless-unreal-control D7): every Unreal project open in an engine
 * process, by name, with who opened it and whether its MCP server is reachable.
 * @param openEditors - The hello's open editors, when it reports them.
 * @returns The line, or null when the helper does not report open editors.
 */
function openUnrealEditorsText(openEditors: BridgeUnrealOpenEditor[] | undefined): string | null {
  if (!openEditors) {
    return null;
  }

  const entries = openEditors.map(openUnrealEditorEntry);

  return `Open Unreal projects: ${entries.length > 0 ? entries.join(', ') : 'none'}.`;
}

/**
 * One open project as the note lists it.
 * @param openEditor - One entry of the hello's open editors.
 * @returns For example `AgentDemo (your editor; no MCP — takeover asks first)`.
 */
function openUnrealEditorEntry(openEditor: BridgeUnrealOpenEditor): string {
  const mcpText = openEditor.servesMcp ? 'serves MCP' : 'no MCP — takeover asks first';

  return `${openEditor.name} (${openEditorOwner(openEditor)}; ${mcpText})`;
}

/**
 * Who holds an open project, in the note's words.
 * @param openEditor - One entry of the hello's open editors.
 * @returns `headless job`, `started by the bridge` or `your editor`.
 */
function openEditorOwner(openEditor: BridgeUnrealOpenEditor): string {
  if (openEditor.headless) {
    return 'headless job';
  }

  return openEditor.openedBy === 'bridge' ? 'started by the bridge' : 'your editor';
}

/**
 * The hidden-editor line of the Unreal note (D2/D6).
 * @param hiddenEditor - The hello's `unrealHiddenEditor`, when it reports it.
 * @returns The line, or null when the helper does not report it.
 */
function hiddenEditorAvailabilityText(hiddenEditor: boolean | undefined): string | null {
  if (hiddenEditor === undefined) {
    return null;
  }

  return hiddenEditor
    ? 'Hidden editor: available.'
    : 'Hidden editor: not available on this computer — live editor tools need the visible editor.';
}

/**
 * Whether a Blender version (`major.minor[.patch]`) is at least another.
 * @param version - The version the helper reported, e.g. "4.2.1".
 * @param minimum - The minimum, e.g. `MIN_BLENDER_VERSION`.
 * @returns False when either is not a version.
 */
function isVersionAtLeast(version: string, minimum: string): boolean {
  const [major, minor = 0] = version.split('.').map(Number);
  const [minimumMajor, minimumMinor = 0] = minimum.split('.').map(Number);

  if (![major, minor, minimumMajor, minimumMinor].every(Number.isFinite)) {
    return false;
  }

  return major === minimumMajor ? minor >= minimumMinor : major > minimumMajor;
}

/**
 * Why the helper's Blender cannot be used, in the note's words.
 * @param blender - A Blender the helper reported as not usable.
 * @returns `too old (needs 5.3)`, or `not usable (<the helper's reason>)`.
 */
function unusableBlenderText(blender: BridgeBlenderInfo): string {
  if (!isVersionAtLeast(blender.version, MIN_BLENDER_VERSION)) {
    return `too old (needs ${MIN_BLENDER_VERSION})`;
  }

  return `not usable (${blender.reason ?? 'no reason given'})`;
}

/**
 * The Blender line of the bridge note (validate-desktop-client-bridge T4): the version the helper uses, whether it is
 * usable and who installed it, and what to call when it is missing or unusable.
 * @param hello - The helper's latest hello.
 * @returns For example `Blender 5.3.1 — usable, managed by the bridge.`
 */
export function blenderStateLine(hello: BridgeHello | undefined): string {
  const blender = hello?.blender;

  if (!blender) {
    return 'Blender not found; call blender_setup install.';
  }

  if (blender.usable) {
    const owner = blender.managed ? 'managed by the bridge' : "the user's own install";

    return `Blender ${blender.version} — usable, ${owner}.`;
  }

  return `Blender ${blender.version} — ${unusableBlenderText(blender)}; call blender_setup install.`;
}

/**
 * Whether the helper's Blender is known to be usable for modelling now.
 * @param hello - The helper's latest hello.
 * @returns True only for a usable Blender the helper reported as such.
 */
function isBlenderUsable(hello: BridgeHello | undefined): boolean {
  return hello?.blender?.usable === true;
}

/**
 * The ThreeJS Blender note of a connected turn (validate-desktop-client-bridge T4): the next Blender step from the
 * helper's state, where the files go, and the Blender reference to read (`blenderReferenceFor`). The workflow itself is the ThreeJS play
 * contract (`message.ts`), which every ThreeJS turn carries.
 * @param hello - The helper's latest hello.
 * @returns The note.
 */
export function threeBlenderNote(hello: BridgeHello | undefined): string {
  const reference = blenderReferenceFor('threejs', true);
  const readLine = reference
    ? `Read ${reference.path} in the Agent Reference before your first blender_run_script (bpy, export settings).`
    : '';
  const firstStep = isBlenderUsable(hello)
    ? 'Blender is usable.'
    : 'Before modelling, make Blender usable: call blender_setup install (update when the bridge installed an older one) and wait on the job.';
  const workflow =
    "Save .blend sources in this game's Blender project, export GLBs to export/ (outputs such as export/Tree.glb), serve them with blender_serve " +
    "start and set VITE_SCENE_BASE_URL in .env to the serve URL while developing, unless the user wants the GLBs in the app's public/ folder.";

  return `# Blender for this ThreeJS game

${[firstStep, workflow, readLine].filter(Boolean).join(' ')}`;
}

/** The call that makes a project known to the bridge, for each engine: create a new one, or open one by its path. */
const COMPANION_CALLS: Readonly<Record<CompanionEngine, { create: string; open: string }>> = {
  blender: { create: 'blender_project create', open: 'blender_project select' },
  unity: { create: 'unity_project create', open: 'unity_project open' },
  unreal: { create: 'unreal_project create', open: 'unreal_project open' },
};

/** How a game is moved to another companion. The bridge keeps the first one unless the user asks. */
const CHANGE_COMPANION_TEXT = 'with companion true';

/**
 * What the model is told about a game that has no companion yet.
 * @param engine - The engine of the game's platform.
 * @param suggestedName - The name made from the game's name.
 * @param projects - The projects of that engine the bridge knows.
 * @returns When to create it, under which name and where.
 */
function noCompanionText(engine: CompanionEngine, suggestedName: string, projects: readonly NamedProject[]): string {
  const { create, open } = COMPANION_CALLS[engine];
  const name = freeCompanionName(suggestedName, projects);
  const takenText = name === suggestedName ? '' : ` ("${suggestedName}" is another project)`;

  return [
    `This game has no companion project yet: the ${ENGINE_LABELS[engine]} project that holds its 3D content.`,
    `When the work first needs it, call ${create} with the name "${name}"${takenText} — not before, and without asking where: it goes to the editor's own projects folder.`,
    'Only when the user names another place, pass that folder as path.',
    `When the user names a project they already have for this game, create none: name it in your calls, or ${open} it by its path when it is not listed. The first project you create, open or work in becomes this game's companion by itself, so never work in another game's project.`,
  ].join(' ');
}

/**
 * What the model is told about the companion a game has.
 * @param companion - The game's companion.
 * @param suggestedName - The name made from the game's name, for a new one.
 * @param projects - The projects of its engine the bridge knows.
 * @returns Its name, and what to do when the bridge does not know it or cannot tell it from another.
 */
function companionText(companion: ProjectCompanion, suggestedName: string, projects: readonly NamedProject[]): string {
  const { create, open } = COMPANION_CALLS[companion.engine];
  const project = `${ENGINE_LABELS[companion.engine]} project "${companion.project}"`;
  const matches = projectsOfCompanion(companion, projects);

  if (matches.length === 1) {
    return `This game's companion is the ${project}: calls that name no project work in it. When the user wants another project for this game, ${create} or ${open} that one ${CHANGE_COMPANION_TEXT}.`;
  }

  if (matches.length > 1) {
    const names = matches.map(projectReference).join(', ');

    return `This game's companion is the ${project}, but several projects have that name: ${names}. Ask the user which one is this game's, then ${open} it by that name ${CHANGE_COMPANION_TEXT}.`;
  }

  return `This game's companion is the ${project}, but the bridge does not know it on this computer: it may be on another computer, or have been moved. Tell the user before working in it. When they give its path, ${open} it with that path ${CHANGE_COMPANION_TEXT}; when they want a new one, ${create} "${freeCompanionName(suggestedName, projects)}" ${CHANGE_COMPANION_TEXT}.`;
}

/**
 * The note of the game's own companion project: which one it is, or that there is none yet and how to make it.
 * @param input - The turn's hello, the game's platform, its companion and the name suggested for one.
 * @returns The note, or an empty string when the game's platform is not known or has no companion (Phaser, Generic Engine).
 */
function companionNote({ bridgeTurn, gamePlatform, companion, companionName }: BridgeTurnNotesInput): string {
  if (!gamePlatform) {
    return '';
  }

  const engine = COMPANION_ENGINE_BY_PLATFORM[gamePlatform];

  // A platform with no companion (Phaser, Generic Engine) has no note to give.
  if (!engine) {
    return '';
  }

  const projects = knownProjects(bridgeTurn.hello, engine);
  const suggestedName = companionName ?? FALLBACK_COMPANION_NAME;
  const text = companion
    ? companionText(companion, suggestedName, projects)
    : noCompanionText(engine, suggestedName, projects);

  return `# This game's companion project\n\n${text}`;
}

/**
 * The note of a connected computer: what it runs, whether scripts may run, how a call names its project, and every
 * project the bridge knows there.
 * @param bridgeTurn - The turn's device and its latest hello.
 * @param listsUnreal - False when the turn's own Unreal note already lists the Unreal projects.
 * @returns The note.
 */
function connectedNote({ device, hello }: BridgeTurnNotesInput['bridgeTurn'], listsUnreal: boolean): string {
  const sentences = [
    `Connected to "${device?.name ?? 'your computer'}".`,
    unityStateLine(hello),
    blenderStateLine(hello),
    scriptsStateLine(device, hello),
    NAME_THE_PROJECT_NOTE,
    OPEN_ANYWHERE_NOTE,
    PLAIN_WORDS_NOTE,
  ];
  const projectLines = [
    unityProjectsLine(hello),
    listsUnreal ? unrealProjectsLine(hello) : '',
    blenderProjectsLine(hello),
  ].filter(Boolean);

  return `# Desktop Client Bridge\n\n${sentences.join(' ')}\n${projectLines.join('\n')}`;
}

/**
 * The note of the Unity scene servers that are running, one line per project.
 * @param hello - The helper's latest hello.
 * @returns The note, or an empty string when none runs.
 */
function sceneServersNote(hello: BridgeHello | undefined): string {
  const servers = knownProjects(hello, 'unity').flatMap((project) => {
    const server = project.devServer;

    if (!server?.running || !server.origin) {
      return [];
    }

    const scenes = (server.scenes ?? []).slice(0, MAX_SCENE_NAMES).join(', ') || 'unknown';

    return [
      `- "${projectReference(project)}": ${server.origin} serves exported scenes (e.g. ${server.origin}/scenes/<Name>.gltf). Scenes: ${scenes}.`,
    ];
  });

  if (servers.length === 0) {
    return '';
  }

  return `# Local scene server\n\n${servers.join('\n')}\nLoad scenes from here while developing, unless the user keeps them in the project's public/scenes/. A published game cannot reach this server: before the user publishes, the scenes must be in public/scenes/ or in a folder they host (S3 bucket, CDN or FTP) with sceneUrl pointing there — ask which they want.`;
}

/**
 * Everything the model is told about the Desktop Client Bridge on one turn.
 * @param input - The turn's device state, the jobs that finished since the last turn, the game's platform and its
 *   companion project.
 * @returns The notes, in order; empty when there is nothing to say.
 */
export function bridgeTurnNotes(input: BridgeTurnNotesInput): string[] {
  const { bridgeTurn, finishedJobs } = input;
  const notes: string[] = [];
  const deviceName = bridgeTurn.device?.name ?? 'your computer';

  if (bridgeTurn.state === 'offline') {
    notes.push(
      `Your computer "${deviceName}" is paired but the helper is not running. If the user asks for Unity, Unreal or Blender work, tell them to open the Desktop Client Bridge dialog (the cube icon in the chat box) and run the install command it shows. Never claim to have run a command on it.`,
    );
  }

  if (bridgeTurn.state === 'online') {
    notes.push(connectedNote(bridgeTurn, input.gamePlatform !== 'unreal'));
    notes.push(companionNote(input));
  }

  if (bridgeTurn.state === 'online' && input.gamePlatform === 'threejs') {
    notes.push(threeBlenderNote(bridgeTurn.hello));
  }

  if (bridgeTurn.state === 'online' && input.gamePlatform === 'unreal') {
    notes.push(unrealStateNote(bridgeTurn.hello));
  }

  if (finishedJobs.length) {
    const lines = finishedJobs.map(
      ({ id, operation, status, error, resultText }) =>
        `- ${id} ${operation}: ${status}${error ? ' — ' + error : ''}${resultText ? '\n  ' + resultText.slice(0, 400) : ''}`,
    );

    notes.push(`# Desktop Client Bridge jobs finished since your last turn\n${lines.join('\n')}`);
  }

  // Only the helper's own report, while it is online (D55).
  if (bridgeTurn.state === 'online') {
    notes.push(sceneServersNote(bridgeTurn.hello));
  }

  return notes.filter((note) => note.length > 0);
}
