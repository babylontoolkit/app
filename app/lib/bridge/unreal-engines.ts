/**
 * What the server and the App Builder say about the Unreal Engine installations a Desktop Agent reports
 * (unreal-engine-control T5/T7): the Wasm warning, the "no usable engine" sentence, and which
 * engine an Unreal operation runs on.
 *
 * `WASM_MISSING_WARNING` is word for word the helper's `unreal/discover.js` copy (the sentence of
 * `unreal-engine-platform.md` §3 step 1) — change both together.
 *
 * This module is client-safe: it imports nothing outside `app/lib/bridge/`.
 */
import { findKnownProject } from './companions';
import { BRIDGE_UPDATE_HELPER_MESSAGE, type BridgeHello, type UnrealEngineInfo } from './protocol';

/** The oldest Unreal Engine with Unreal MCP and the ToolsetRegistry toolsets. */
export const MIN_UNREAL_VERSION = '5.9';

/**
 * The one-sentence warning for an engine without the Wasm target platform: the text of unreal-engine-platform.md
 * §3 step 1, with the engine's version in it and the launcher fix spelled out.
 * @param version - The engine version as the launcher shows it, for example `5.9`.
 * @returns The warning sentence.
 */
export function WASM_MISSING_WARNING(version: string): string {
  return (
    `Your Unreal Engine ${version} does not have the Wasm target platform installed, so it cannot package web builds. ` +
    `Enable it in the Epic Games Launcher: Unreal Engine → Library → ${version} ▾ → Options → Target Platforms → tick Wasm → Apply, ` +
    'and let the download finish. (A source build: build its Wasm platform.)'
  );
}

/**
 * The refusal of `unreal.project create` on a computer with no usable engine (T7). Nothing is created.
 * @param computerName - The paired computer's name, as the user named it.
 * @returns The refusal sentence.
 */
export function noUsableUnrealEngineSentence(computerName: string): string {
  return (
    `No Unreal Engine ${MIN_UNREAL_VERSION} or newer with Unreal MCP was found on ${computerName} — ` +
    `install UE ${MIN_UNREAL_VERSION}+ from the Epic Games Launcher.`
  );
}

/**
 * The refusal of `unreal.package` with `release` or `mobile` on a Desktop Agent that does not know them: it would
 * ignore both and make the quick test package, so nothing is packaged instead.
 */
export const UNREAL_PACKAGE_OPTIONS_MISSING =
  'The Desktop Agent on this computer is too old to package with release or mobile, so nothing was packaged. ' +
  `${BRIDGE_UPDATE_HELPER_MESSAGE} Without them, unreal_package still makes the quick test package for computers.`;

/**
 * An engine version as the Epic Games Launcher shows it: `major.minor` (`5.9.0` → `5.9`).
 * @param version - A dotted engine version.
 * @returns The first two parts, or the version unchanged when it has fewer.
 */
export function launcherVersion(version: string): string {
  return version.split('.').slice(0, 2).join('.');
}

/**
 * The engine an Unreal project runs on: the usable engine its `EngineAssociation` names, else the first usable engine
 * the helper found. The helper resolves the same way (`resolveEngineAssociation`).
 * @param hello - The helper's latest hello.
 * @param project - The project's name; leave it out for a project that does not exist yet.
 * @returns The engine, or undefined when no usable engine was found.
 */
export function unrealEngineFor(hello: BridgeHello | undefined, project?: string): UnrealEngineInfo | undefined {
  const usable = (hello?.unrealEngines ?? []).filter((engine) => engine.usable);
  const association = findKnownProject(hello, 'unreal', project)?.engineAssociation;
  const associated = association ? usable.find((engine) => matchesAssociation(engine, association)) : undefined;

  return associated ?? usable[0];
}

/**
 * Whether an engine is the one a `.uproject` `EngineAssociation` names: the same GUID, or the same `major.minor`.
 * @param engine - A discovered engine.
 * @param association - The project's `EngineAssociation`.
 * @returns True when they match.
 */
function matchesAssociation(engine: UnrealEngineInfo, association: string): boolean {
  if (engine.association.length > 0 && engine.association.toLowerCase() === association.toLowerCase()) {
    return true;
  }

  return launcherVersion(engine.version) === launcherVersion(association);
}
