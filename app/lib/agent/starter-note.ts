/**
 * 🔴 THE STARTER GAME TYPE REACHES THE MODEL (owner, 2026-08-14).
 *
 * *"They are just influenced by the game card info, like what source to copy as the game mode script
 * and what (if any) is the base scene url to load."*
 *
 * Half of that was already true and half of it had never been built. `source_class` is COPIED at
 * creation — renamed, re-based and registered in `globals.ts` — so it reaches the project as code and
 * the model finds it by reading `src/scripts/`. `scene_url` reached nothing: it was declared on
 * `GameRegistryEntry`, set on three rows, and read by no code and no prompt anywhere in the repo. A
 * base scene cannot influence a build nobody tells about it, so picking a card decided the controller
 * and never the world it ran in.
 *
 * SPEC §4.4b step 4 has said *"wire the app's navigation `gameMode` to `<ProjectClassName>` (+
 * `sceneUrl` if the entry defines one)"* since the registry was designed. Step 4 was the one step of
 * that pipeline never written.
 *
 * ## Why a note and not code
 *
 * The scene URL is an argument to a `navigate('/play', …)` call that the model WRITES and then rewrites
 * — the front-end phase authors it, and any later landing-page pass replaces the file it lives in. So
 * baking it into a file at creation buys one build and loses it on the next redesign, while a fact in
 * context is true on every turn that could rewrite the call.
 *
 * It also must not become an import. `src/scripts/` is game code, `src/pages/` is UI, and UI importing
 * game code drags the whole Babylon runtime into the main bundle — the one thing the play contract
 * exists to prevent. A string the model inlines has no such edge.
 *
 * ## Placement
 *
 * The VOLATILE TAIL, past the last cache breakpoint — the same rule as `discussNote` and
 * `creationPhaseNote`. It is per-project rather than per-turn, so it would survive a breakpoint
 * happily; it sits in the tail anyway because it is small and because a note that changes when the
 * project changes has no business sitting in front of a 110k-token file-context entry.
 */
import { isFramePlatform, platformOfEntry, platformOrDefault, type FramePlatformId } from '~/lib/registry/platforms';
import type { GamePlatformId, GameRegistryEntry } from '~/types/game-registry';

export interface StarterGameType {
  /** The card's title — "Arcade Racing". What the user picked, in their words. */
  title: string;

  /** The library file COPIED into `src/scripts/` at creation (§4.4b). Already on disk. */
  sourceClass: string;

  /** The base scene the play contract preloads, when the row defines one. */
  sceneUrl?: string;

  /**
   * The game platform the entry belongs to (game-platform-pill T6). Absent reads as BabylonJS, whose
   * note is unchanged; ThreeJS and Phaser copy from their own class library, and Generic Engine / Unreal Engine / Unity Engine copy no class.
   */
  platform?: GamePlatformId;
}

/** Narrow a registry row to the three facts a build needs. */
export function starterGameTypeFrom(entry: GameRegistryEntry | null | undefined): StarterGameType | null {
  if (!entry) {
    return null;
  }

  const platform = platformOfEntry(entry);

  return {
    title: entry.title,
    sourceClass: entry.source_class,
    ...(entry.scene_url ? { sceneUrl: entry.scene_url } : {}),
    ...(platform === 'babylonjs' ? {} : { platform }),
  };
}

/** Where an engine platform's game comes from: the engine build an external server hosts. */
const ENGINE_BUILD_SOURCE =
  'there is none to write. The game is the engine build the /play frame loads through VITE_SCENE_BASE_URL ' +
  '(.env), with its scenes listed in `src/config/scenes.ts` (VITE_SCENE_LIST).';

/**
 * Where each frame platform's game comes from, as the starter note says it. A Generic Engine game is the project's own page in
 * `game/`, so its note must never steer the agent into setting `VITE_SCENE_BASE_URL` for it.
 */
const FRAME_GAME_SOURCE: Record<FramePlatformId, string> = {
  generic:
    "the game itself is written in the project's own game page, `game/index.html` + `game/main.ts` — served " +
    'same-origin by the dev server and built by `npm run build` — which the default scene in ' +
    '`src/config/scenes.ts` already opens. VITE_SCENE_BASE_URL (with VITE_SCENE_LIST) only points the frame at an ' +
    'externally served game instead; leave it unset for the game in `game/`.',
  unreal: ENGINE_BUILD_SOURCE,
  unity: ENGINE_BUILD_SOURCE,
};

/**
 * The note for a Generic Engine, Unreal Engine or Unity Engine starter, which copies no game class: the game is the game
 * page in `game/` or the engine build the frame loads, so there is no class name to read or navigate to.
 * @param starter - The starter game type.
 * @param platformId - The frame platform the starter belongs to.
 * @returns The note.
 */
function frameStarterNote(starter: StarterGameType, platformId: FramePlatformId): string {
  const label = platformOrDefault(platformId).label;

  return [
    `# This project's starter game type: ${starter.title}`,
    '',
    `This is a ${label} project: no game class was copied at creation, and ${FRAME_GAME_SOURCE[platformId]} ` +
      'Play a listed scene through the play contract — no `gameMode` is needed:',
    '',
    '```ts',
    "navigate('/play', { sceneUrl: sceneUrlOf(scene) });",
    '```',
  ].join('\n');
}

/**
 * The sentence that says where the project's game mode came from — the library file it was copied from,
 * and where it is registered, in the platform's own folders. A starter with no source class says so
 * instead of citing an empty file name.
 * @param starter - The starter game type.
 * @returns The sentence.
 */
function scaffoldSentence(starter: StarterGameType): string {
  if (!starter.sourceClass) {
    return (
      'No GameMode was copied at creation. Write the game mode in `src/scripts/` and register it the way ' +
      "the project's game platform document describes."
    );
  }

  if (starter.platform === 'threejs') {
    return (
      `Its game mode was scaffolded for you at creation from \`src/three/classes/${starter.sourceClass}\` — ` +
      'copied into `src/scripts/`, renamed, and registered by an import in `src/three/system/three.tsx` ' +
      '(its `SceneManager.RegisterClass` call runs on import). It is already on disk and already registered. ' +
      'It is a `SceneController` from `@threejs-toolkit/next`: put set-up in `createScene`, per-frame work in ' +
      '`update`. Read that file for its REAL registered name and navigate to that name; never invent one, ' +
      'and never point the ' +
      'play contract at the library class it was copied from (`src/three/classes/**` is read-only).'
    );
  }

  if (starter.platform === 'phaser') {
    return (
      `Its game mode was scaffolded for you at creation from \`src/phaser/classes/${starter.sourceClass}\` — ` +
      'copied into `src/scripts/`, renamed, and registered by an import in `src/phaser/system/phaser.tsx` ' +
      '(its `SceneManager.RegisterClass` call runs on import). It is already on disk and already registered. ' +
      'It is a `SceneController` from `@phaserjs-toolkit/next` (not a `Phaser.Scene`; the toolkit runs it in its ' +
      '`ToolkitScene`): load art and sounds in `loadAssets(load)`, build the scene in `createScene`, per-frame work in ' +
      'the `update` of a `ScriptComponent` (as its `PlayerMover` does). Read that file for its REAL registered ' +
      'name and navigate to that name; never invent one, and never point the play contract at the library class ' +
      'it was copied from (`src/phaser/classes/**` is read-only).'
    );
  }

  return (
    `Its GameMode was scaffolded for you at creation from \`${starter.sourceClass}\` — copied into ` +
    '`src/scripts/`, renamed, and registered in `globals.ts`. It is already on disk and already ' +
    'registered. Read that file for its REAL class name and navigate to that name; never invent one, ' +
    'and never point the play contract at the library class it was copied from.'
  );
}

/**
 * What this project's starter game type decided, as a system note.
 *
 * 🔴 **The two branches are the whole point, and the ABSENT one is not a smaller version of the
 * present one.** *"If the card does not have a scene_url then don't pass anything for it in the
 * navigate."* A `sceneUrl: undefined` left in the call, or an invented URL standing in for a scene the
 * starter does not have, both produce a `/play` route that resolves nothing — so the no-scene branch
 * says plainly to omit the key and build the world in code.
 */
export function starterGameTypeNote(starter: StarterGameType | null | undefined): string | null {
  if (!starter) {
    return null;
  }

  if (starter.platform && isFramePlatform(starter.platform)) {
    return frameStarterNote(starter, starter.platform);
  }

  const lines = [`# This project's starter game type: ${starter.title}`, '', scaffoldSentence(starter), ''];

  if (starter.sceneUrl) {
    lines.push(
      `This starter loads a base scene: \`${starter.sceneUrl}\`. Pass it as \`sceneUrl\` through the ` +
        'play contract, alongside the mode:',
      '',
      '```ts',
      `navigate('/play', { gameMode: '<TheScaffoldedClassName>', sceneUrl: '${starter.sceneUrl}' });`,
      '```',
      '',

      /*
       * The baked prompt says, in bold, that the playground models and scenes the reference docs teach
       * with are examples and never a default — and this URL may well be one of them. That rule is
       * about a doc DEMONSTRATING an API with a Mustang; this is a scene the operator configured on
       * the starter the user chose. Without the distinction stated the model reads the two as the same
       * instruction and drops a scene it was deliberately given, which is the failure that looks most
       * like the feature simply not working.
       */
      'This scene is configured on the starter the user picked, so the "demo assets are an example, ' +
        'never a default" rule does not apply to it — that rule is about the models and levels the ' +
        "reference documents teach APIs with. Build the game's own content on top of this scene.",
    );
  } else {
    lines.push(
      'This starter loads NO base scene. Call the play contract with `gameMode` only — omit `sceneUrl` ' +
        'entirely rather than passing an empty or invented one — and build the world in code.',
      '',
      '```ts',
      "navigate('/play', { gameMode: '<TheScaffoldedClassName>' });",
      '```',
    );
  }

  return lines.join('\n');
}
