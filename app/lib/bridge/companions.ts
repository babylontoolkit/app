/**
 * The companion projects the Desktop Client Bridge works in: which editors they belong to, the one a game remembers,
 * and how a project is named. Every project is named by its name — or `<folder>/<name>` when two share one — and
 * never by a path, because the helper reports names only.
 *
 * This module is client-safe: it imports types only.
 */
import type { GamePlatformId } from '~/types/game-registry';
import type { BridgeHello } from './protocol';

/** The editor a companion project belongs to. */
export type CompanionEngine = 'blender' | 'unity' | 'unreal';

/** The companion of one game, kept in its `.btk/project.json` and sent with each agent request. */
export interface ProjectCompanion {
  engine: CompanionEngine;

  /** The project's name, or `<folder>/<name>` when two projects share a name. Never a path. */
  project: string;
}

/** Every companion engine, in the order the status lists them. */
export const COMPANION_ENGINES: readonly CompanionEngine[] = Object.freeze(['unity', 'unreal', 'blender']);

/** What each engine's projects are called in text the user and the model read. */
export const ENGINE_LABELS: Readonly<Record<CompanionEngine, string>> = Object.freeze({
  blender: 'Blender',
  unity: 'Unity',
  unreal: 'Unreal',
});

/**
 * The editor each game platform keeps its 3D content in. The one table: every other place reads this one.
 * `null` means the platform has no companion project — a Generic Engine game is any HTML page and a Phaser game is
 * 2D code, both built without an editor — and every
 * caller skips its companion line or check for it. Typed so a new platform must still answer.
 */
export const COMPANION_ENGINE_BY_PLATFORM: Readonly<Record<GamePlatformId, CompanionEngine | null>> = Object.freeze({
  generic: null,
  threejs: 'blender',
  babylonjs: 'unity',
  phaser: null,
  unity: 'unity',
  unreal: 'unreal',
});

/**
 * A project of an engine, with its article.
 * @param engine - The engine.
 * @returns For example `a Unity project` or `an Unreal project`.
 */
export function projectOfEngine(engine: CompanionEngine): string {
  return `${engine === 'unreal' ? 'an' : 'a'} ${ENGINE_LABELS[engine]} project`;
}

/**
 * Whether two companions are the same project.
 * @param left - A companion, if any.
 * @param right - Another one, if any.
 * @returns True when both name the same project of the same engine.
 */
export function isSameCompanion(left: ProjectCompanion | undefined, right: ProjectCompanion | undefined): boolean {
  return left?.engine === right?.engine && left?.project === right?.project;
}

/** The longest name a companion is created under: the limit of Unreal's and Blender's project names. */
export const MAX_COMPANION_NAME_CHARS = 20;

/** The name of a companion whose game has no letter or digit in its name. */
export const FALLBACK_COMPANION_NAME = 'MyGame';

/** Put before a name that would start with a digit. */
const LETTER_FIRST_PREFIX = 'Game';

/** A letter, then letters and digits: the names every editor accepts. */
const COMPANION_NAME = new RegExp(`^[A-Za-z][A-Za-z0-9]{0,${MAX_COMPANION_NAME_CHARS - 1}}$`);

/**
 * Whether a value is a name a companion can be created under in every editor.
 * @param value - The candidate name.
 * @returns True for a letter followed by up to 19 letters and digits.
 */
export function isCompanionName(value: unknown): value is string {
  return typeof value === 'string' && COMPANION_NAME.test(value);
}

/**
 * The name a game's companion is created under: the game's own name, in letters and digits.
 * @param gameName - The game's name, as the user wrote it.
 * @returns For example `KartRacer` for "Kart Racer!"; always a name every editor accepts.
 */
export function companionNameFor(gameName: string): string {
  // Accented letters keep their base letter: "Café" is `Cafe`, not `Caf`.
  const plainName = gameName.normalize('NFD').replace(/\p{M}/gu, '');
  const words = plainName.match(/[A-Za-z0-9]+/g) ?? [];
  const joined = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');

  if (!joined) {
    return FALLBACK_COMPANION_NAME;
  }

  const name = /^\d/.test(joined) ? `${LETTER_FIRST_PREFIX}${joined}` : joined;

  return name.slice(0, MAX_COMPANION_NAME_CHARS);
}

/**
 * A companion name no known project has: the name itself, else the name with the next free digit.
 * @param name - The name the game suggests.
 * @param projects - The projects of the engine the bridge knows. Names that differ only in case are the same folder
 *   on macOS and Windows, so they count as taken.
 * @returns A free name, still within the length every editor accepts.
 */
export function freeCompanionName(name: string, projects: readonly NamedProject[]): string {
  const taken = new Set(projects.map((project) => project.name.toLowerCase()));
  let candidate = name;

  for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix += 1) {
    candidate = `${name.slice(0, MAX_COMPANION_NAME_CHARS - String(suffix).length)}${suffix}`;
  }

  return candidate;
}

/** The part of a project in the helper's hello that names it. */
export interface NamedProject {
  name: string;

  /** The parent folder's name, present only when another project of the same engine has the same name. */
  folder?: string;
}

/** The projects of each engine in the helper's hello, by engine. */
interface KnownProjects {
  blender: NonNullable<BridgeHello['blenderProjects']>;
  unity: BridgeHello['unityProjects'];
  unreal: NonNullable<BridgeHello['unrealProjects']>;
}

/**
 * The name a project is addressed by in every bridge call.
 * @param project - A project of the hello.
 * @returns Its name, or `<folder>/<name>` when another project shares the name.
 */
export function projectReference(project: NamedProject): string {
  return project.folder ? `${project.folder}/${project.name}` : project.name;
}

/**
 * Whether a project answers to the name a call used.
 * @param project - A project of the hello.
 * @param reference - The name, or `<folder>/<name>`.
 * @returns True when the call may mean this project.
 */
export function answersToName(project: NamedProject, reference: string | undefined): boolean {
  return project.name === reference || projectReference(project) === reference;
}

/**
 * The projects of one engine the helper knows, wherever they are on the computer.
 * @param hello - The helper's latest hello, if any.
 * @param engine - The engine.
 * @returns The projects; empty when the hello carries none.
 */
export function knownProjects<Engine extends CompanionEngine>(
  hello: BridgeHello | undefined,
  engine: Engine,
): KnownProjects[Engine] {
  const projectsByEngine = {
    blender: hello?.blenderProjects,
    unity: hello?.unityProjects,
    unreal: hello?.unrealProjects,
  };
  const projects: unknown = projectsByEngine[engine];

  return (Array.isArray(projects) ? projects : []) as KnownProjects[Engine];
}

/**
 * One project the helper knows, by the name a call used.
 * @param hello - The helper's latest hello, if any.
 * @param engine - The engine the project belongs to.
 * @param reference - The project's name, or `<folder>/<name>`.
 * @returns The project, or undefined when none or more than one answers to that name.
 */
export function findKnownProject<Engine extends CompanionEngine>(
  hello: BridgeHello | undefined,
  engine: Engine,
  reference: string | undefined,
): KnownProjects[Engine][number] | undefined {
  const projects: NamedProject[] = knownProjects(hello, engine);
  const matches = projects.filter((project) => answersToName(project, reference));

  return matches.length === 1 ? (matches[0] as KnownProjects[Engine][number]) : undefined;
}

/**
 * The name a project the helper ran a job in is listed under. The helper accepts more than the app's own lookups do:
 * another case on macOS and Windows, and a folder that no longer tells two projects apart.
 * @param hello - The helper's latest hello, if any.
 * @param engine - The engine the project belongs to.
 * @param reference - The name the job carried.
 * @returns The listed name, or the job's own when the list has no single project for it.
 */
export function listedProjectName(hello: BridgeHello | undefined, engine: CompanionEngine, reference: string): string {
  const exact = findKnownProject(hello, engine, reference);

  if (exact) {
    return projectReference(exact);
  }

  const folded = (text: string): string => text.normalize('NFC').toLowerCase();
  const wanted = folded(reference);
  const matches = (knownProjects(hello, engine) as NamedProject[]).filter(
    (project) =>
      folded(projectReference(project)) === wanted || (!project.folder && wanted.endsWith(`/${folded(project.name)}`)),
  );

  return matches.length === 1 ? projectReference(matches[0]) : reference;
}

/**
 * The companion a game really has: one of another editor than its platform's is none, whoever wrote it down, and a
 * game on a platform with no companion (Phaser, Generic Engine) has none.
 * @param companion - The companion the game's file names, if any.
 * @param platform - The game's platform.
 * @returns The companion, or undefined when the game has none it can work in.
 */
export function companionOnPlatform(
  companion: ProjectCompanion | undefined,
  platform: GamePlatformId,
): ProjectCompanion | undefined {
  return companion?.engine === COMPANION_ENGINE_BY_PLATFORM[platform] ? companion : undefined;
}

/**
 * The known projects a game's companion may be. A name with a folder still means the project when no other shares the
 * name any more: the helper then reports it without one.
 * @param companion - The game's companion.
 * @param projects - The projects of its engine the bridge knows.
 * @returns The projects that answer to its name: none when it is not on this computer, several when the name is shared.
 */
export function projectsOfCompanion(companion: ProjectCompanion, projects: readonly NamedProject[]): NamedProject[] {
  const matches = projects.filter((project) => answersToName(project, companion.project));

  return matches.length > 0
    ? matches
    : projects.filter((project) => !project.folder && companion.project.endsWith(`/${project.name}`));
}
