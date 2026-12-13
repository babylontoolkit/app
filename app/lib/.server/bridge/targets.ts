/**
 * Which project a bridge job runs in (SPEC §4.17). The model names one, or the job runs in the game's own companion;
 * with neither, no job is sent and the model is asked to name, open or create a project. Nothing here depends on what
 * an earlier call opened, so two projects can be worked in from one call to the next.
 */
import {
  answersToName,
  COMPANION_ENGINES,
  ENGINE_LABELS,
  knownProjects,
  projectReference,
  type CompanionEngine,
  type ProjectCompanion,
} from '~/lib/bridge/companions';
import type { BridgeHello, BridgeOperation, BridgeTarget } from '~/lib/bridge/protocol';
import { isUnsafePath, requiresTarget, targetEnginesOf } from '~/lib/bridge/validate';

/** The project a tool call asked for, as the model sent it. Both parts are optional. */
export interface RequestedProject {
  /** Only `blender_run_script` takes one: every other tool works in one engine's projects. */
  engine?: CompanionEngine;
  project?: string;

  /** For create, open, adopt and select: the user wants this project for this game, instead of the one it has. */
  companion?: boolean;
}

/** What the project of a job is decided from. */
interface TargetSources {
  requested: RequestedProject;

  /** The game's own companion, when it has one. */
  companion?: ProjectCompanion;
  hello?: BridgeHello;
}

/** An operation ready to be checked and sent, or the sentence that answers the model instead. */
export type TargetedResult = { op: BridgeOperation } | { sentence: string };

/** How the model opens or creates a project of each engine. */
const PROJECT_TOOLS: Readonly<Record<CompanionEngine, string>> = {
  blender: 'blender_project',
  unity: 'unity_project',
  unreal: 'unreal_project',
};

/** At most this many project names ride in the sentence that asks for one. */
const MAX_NAMES_SUGGESTED = 10;

/**
 * Puts the project a job runs in on its operation.
 * @param op - The operation as the tool built it.
 * @param sources - What the model asked for, the game's companion and the helper's latest hello.
 * @returns The operation with its target (unchanged when it needs none), or the sentence that asks for a project.
 */
export function targetOperation(op: BridgeOperation, sources: TargetSources): TargetedResult {
  const engines = targetEnginesOf(op);

  if (engines.length === 0) {
    return { op };
  }

  const { requested, companion } = sources;

  if (requested.project && isPath(requested.project)) {
    return { sentence: pathAsProjectSentence(requested.project, requested.engine ?? engines) };
  }

  if (requested.project) {
    const engine = requested.engine ?? engineOfProject(requested.project, engines, sources);

    return engine
      ? { op: withTarget(op, { engine, project: requested.project }) }
      : { sentence: ambiguousEngineSentence(requested.project) };
  }

  const acceptedEngines = requested.engine ? [requested.engine] : engines;

  if (companion && acceptedEngines.includes(companion.engine)) {
    return { op: withTarget(op, { engine: companion.engine, project: companion.project }) };
  }

  return requiresTarget(op) ? { sentence: noProjectSentence(acceptedEngines, sources.hello) } : { op };
}

/**
 * Adds the target to an operation that works inside a project.
 * @param op - An operation `targetEnginesOf` gives engines for.
 * @param target - The project it runs in.
 * @returns A copy of the operation with its target.
 */
function withTarget(op: BridgeOperation, target: BridgeTarget): BridgeOperation {
  return { ...op, target } as BridgeOperation;
}

/**
 * Whether the model sent a location where a name belongs.
 * @param project - The `project` argument.
 * @returns True for an absolute, home-relative or `..` path, a Windows path or a `.uproject` file.
 */
function isPath(project: string): boolean {
  return isUnsafePath(project) || project.includes('\\') || project.toLowerCase().endsWith('.uproject');
}

/**
 * The engine of a project named without one: the only engine that can run the job, else the one engine that knows a
 * project of that name, with the game's companion deciding between several.
 * @param project - The project's name.
 * @param engines - The engines the job can run in.
 * @param sources - The game's companion and the helper's latest hello.
 * @returns The engine, or null when several engines know the name and nothing decides between them.
 */
function engineOfProject(
  project: string,
  engines: readonly CompanionEngine[],
  { companion, hello }: TargetSources,
): CompanionEngine | null {
  if (engines.length === 1) {
    return engines[0];
  }

  if (companion?.project === project && engines.includes(companion.engine)) {
    return companion.engine;
  }

  const owners = engines.filter((engine) =>
    knownProjects(hello, engine).some((known) => answersToName(known, project)),
  );

  if (owners.length > 1) {
    return companion && owners.includes(companion.engine) ? companion.engine : null;
  }

  // A name no engine knows still goes to the helper, whose refusal says how to open or create the project.
  return owners[0] ?? companion?.engine ?? 'blender';
}

/**
 * The answer to a path sent as `project`.
 * @param path - The path as the model sent it.
 * @param engines - The engine the model named, or the engines the job can run in.
 * @returns The sentence, naming the tool that opens a project by its path.
 */
function pathAsProjectSentence(path: string, engines: CompanionEngine | readonly CompanionEngine[]): string {
  const tools = [engines].flat().map(openByPathText);

  return refusal(
    `"${path}" is a path, not a project name — open the project once by its path (${tools.join(', or ')}), then use the name it answers with.`,
  );
}

/**
 * The call that opens a project by its path, in words.
 * @param engine - The engine.
 * @returns For example `unity_project open with path`.
 */
function openByPathText(engine: CompanionEngine): string {
  return `${PROJECT_TOOLS[engine]} ${engine === 'blender' ? 'select' : 'open'} with path`;
}

/**
 * The answer when several engines have a project of the name the model gave.
 * @param project - The project's name.
 * @returns The sentence, asking for the engine.
 */
function ambiguousEngineSentence(project: string): string {
  return refusal(
    `more than one editor has a project named "${project}" — pass engine ("${COMPANION_ENGINES.join('", "')}") with it.`,
  );
}

/**
 * The answer when the model named no project and the game has no companion the job can run in.
 * @param engines - The engines the job can run in.
 * @param hello - The helper's latest hello: the projects it knows are suggested by name.
 * @returns The sentence, asking for a name, or for a project to be opened or created.
 */
function noProjectSentence(engines: readonly CompanionEngine[], hello: BridgeHello | undefined): string {
  const companionText = engines.length === 1 ? `${ENGINE_LABELS[engines[0]]} companion project` : 'companion project';
  const tools = engines.map((engine) => PROJECT_TOOLS[engine]).join(' or ');
  const known = engines.flatMap((engine) => knownProjects(hello, engine).map(projectReference));
  const suggestions = known.length > 0 ? ` — the bridge knows ${known.slice(0, MAX_NAMES_SUGGESTED).join(', ')}` : '';

  return refusal(
    `no project was named, and this game has no ${companionText} yet. Pass project with a project's name${suggestions}. Or open or create one first with ${tools}.`,
  );
}

/**
 * A refusal in the bridge's words.
 * @param reason - Why no job was sent.
 * @returns The sentence the model reads.
 */
function refusal(reason: string): string {
  return `The Desktop Client Bridge refused this: ${reason} Nothing ran.`;
}
