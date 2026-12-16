/**
 * The game registry (SPEC §4.4).
 *
 * Genres are registry DATA, not repos: there is ONE starter per game platform (`codewrxai/AppTemplate`
 * for BabylonJS, ThreeTemplate, PhaserTemplate, UnrealTemplate, UnityTemplate, WindowTemplate for Generic Engine — all private to `codewrxai`, fetched server-side
 * with the platform's GitHub token), and a genre is a row that names its
 * platform and which demo class to copy out of that starter's read-only library. Adding a genre is
 * adding a row — never a new repo, never a new snapshot pipeline.
 *
 * Field names are snake_case because these rows become a Supabase table verbatim in Stage 3. Keeping
 * the shape identical now means the swap is a store implementation, not a refactor of every caller.
 */
/** The five game platforms a project can be built on (SPEC §4.4). BabylonJS is the default. */
export type GamePlatformId = 'generic' | 'babylonjs' | 'threejs' | 'phaser' | 'unreal' | 'unity';

/**
 * Optional hosted sample build an Unreal Engine or Unity Engine project points its viewer at. Written into the
 * project's `.env` as `VITE_SCENE_BASE_URL` / `VITE_SCENE_LIST` when set; empty means the starter's
 * own defaults stay.
 */
export interface GamePlatformSampleGame {
  /** Base URL the viewer loads the pixel-streamed or WebGL build from (`VITE_SCENE_BASE_URL`). */
  scene_base_url: string;

  /** Comma-separated scene list the viewer offers (`VITE_SCENE_LIST`). */
  scene_list: string;
}

/**
 * One game platform row: which starter repo a project of this platform is cloned from, and the
 * folder layout creation, validation and the agent rely on. All five starters are the same React
 * app shell; only the viewer folder (`framework_dir`) differs.
 */
export interface GamePlatform {
  /** Stable id stored on the project row. */
  id: GamePlatformId;

  /** Display name ("Unreal Engine"). */
  label: string;

  /** One-line description for non-developers. */
  description: string;

  /** A two- or three-word tag the platform card shows under the label ("3D · Full Engine"). */
  tag?: string;

  /** GitHub `owner/repo` of the platform's starter (the pin / snapshot key). */
  starter_repo: string;

  /** The vendored viewer folder whose presence makes a snapshot valid (`src/three`). */
  framework_dir: string;

  /** Framework folders the project never edits. */
  read_only_dirs: string[];

  /** Files that must exist in a valid snapshot (and must be visible after the mount). */
  sentinel_files: string[];

  /** Where the §4.4b scaffold copies its `source_class` from. Absent for Generic Engine, Unreal Engine and Unity Engine. */
  class_library_dir?: string;

  /** The file the scaffold registers the copied class in. Absent for Generic Engine, Unreal Engine and Unity Engine. */
  globals_path?: string;

  /** Optional hosted sample build (Unreal Engine / Unity Engine). */
  sample_game?: GamePlatformSampleGame;
}

export interface GameRegistryEntry {
  /** Stable id (`gm_racing_v1`) — referenced by `wizard.json` and, later, by project rows. */
  id: string;

  /** The game platform this entry belongs to. Absent reads as `babylonjs`. */
  platform?: GamePlatformId;

  /** Card title shown to the user ("Arcade Racing"). */
  title: string;

  genre: string;

  /** Card copy — written for non-developers, no class names (spec/wizard-config.md). */
  description: string;

  /**
   * The file in the platform's `class_library_dir` to COPY (§4.4b). NEVER the class the project
   * runs: the project's GameMode is the renamed copy in `src/scripts/`. The library stays pristine.
   * An empty string for Unreal Engine and Unity Engine, whose starters have no class library — kept a required
   * string so every reader of the row (starter note, handoff) keeps one shape.
   */
  source_class: string;

  /** Optional scene the framework preloads before the mode runs (Unreal-style). */
  scene_url?: string;

  /** Powers Path A prompt seeding (§4.4a). Lowercase; matched as whole words. */
  match_keywords: string[];

  thumbnail_url?: string;

  /** Icon class for the card (UnoCSS `i-ph:*`) — a thumbnail stand-in until art exists. */
  icon?: string;

  /** Ties a row to its `wizard.json` genre block. */
  wizard_config_ref?: string;

  toolkit_version?: string;

  is_active: boolean;

  /**
   * The fallback row (Blank Canvas). Exactly one entry per platform carries this: it is what a specific prompt
   * with no genre match seeds from, so that we never block on ambiguity when intent is clear.
   * It must never win a keyword match on its own.
   */
  is_fallback?: boolean;
}
