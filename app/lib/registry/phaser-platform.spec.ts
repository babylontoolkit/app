// @vitest-environment jsdom
/**
 * THE PHASER GAME PLATFORM IN THE APP BUILDER (2026-12-15, toolkit 2026-12-16).
 *
 * Phaser is a canvas platform modeled after ThreeJS: its starter (`codewrxai/PhaserTemplate`) ships a read-only
 * class library under `src/phaser/classes/`, and creation copies the Blank Canvas game mode into `src/scripts/` and
 * registers it with a side-effect import in `src/phaser/system/phaser.tsx` — the same rule ThreeJS uses, so the
 * scaffold needs no Phaser branch. Since `@phaserjs-toolkit/next` the Blank Canvas `DefaultGameMode` is a
 * `SceneController` (as on ThreeJS) that imports the toolkit by package name and its `PlayerMover` component relatively. Pinned here: the registry row and its fallback entry, the scaffold's copy and
 * registration on Phaser's folders, the companion table (none), the per-turn note, the creation steps, the starter
 * note, and the `check_game` probe that reads the running `Phaser.Game` out of `window.GameManager.DebugState`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The executor boots the sandbox and the preview bridge on import; the probe under test needs neither.
vi.mock('~/lib/sandbox', () => ({ sandbox: Promise.resolve({}) }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: {} }));
vi.mock('~/lib/stores/preview-reload', () => ({ requestPreviewReload: vi.fn() }));
vi.mock('~/lib/preview/bridge', () => ({
  evaluateInPreview: vi.fn(),
  readPreviewErrors: vi.fn(),
  capturePreviewScreenshot: vi.fn(),
  isPreviewBridgeReady: vi.fn(() => true),
  notifyPreviewReloading: vi.fn(),
}));

import registryData from '~/config/game-registry.json';
import { playProbeFor } from '~/lib/agent-workspace/executor';
import { gameNotRunningSentence } from '~/lib/.server/agent/workspace-tools';
import { gamePlatformNote, PLATFORM_REFERENCE_DOCS } from '~/lib/.server/agent-managed/message';
import { COMPANION_ENGINE_BY_PLATFORM } from '~/lib/bridge/companions';
import { platformNeedsBridge } from '~/lib/stores/bridge-readiness';
import { phaseTaskFor } from '~/lib/agent/creation-plan';
import { starterGameTypeNote } from '~/lib/agent/starter-note';
import { fallbackEntryFor, findPlatform, isFramePlatform, parseDefaultPlatform } from './platforms';
import { registerGameModeForPlatform, scaffoldGameMode } from './scaffold';

/** The starter's registration file, as the contract fixes its import form. */
const PHASER_REGISTRATION = [
  '"use client";',
  '',
  'import { useCallback } from "react";',
  'import { SceneController, SceneManager } from "@phaserjs-toolkit/next/scenemanager";',
  "// Registers the template's classes by name. Add an import here for each game mode you write.",
  'import "../classes/DefaultGameMode";',
  '',
  'export default function PhaserSceneViewer() {',
  '  return null;',
  '}',
  '',
].join('\n');

/** The library game mode in the starter's shape: a toolkit `SceneController` with a relatively imported component. */
const PHASER_DEFAULT_GAME_MODE = [
  'import Phaser from "phaser";',
  'import { SceneController, SceneManager } from "@phaserjs-toolkit/next/scenemanager";',
  'import type { ScriptComponentProperties, ToolkitNode } from "@phaserjs-toolkit/next/scenemanager";',
  'import { PlayerMover } from "./PlayerMover";',
  '',
  'export class DefaultGameMode extends SceneController {',
  '  constructor(transform: ToolkitNode, scene: Phaser.Scene, properties: ScriptComponentProperties = {}, alias: string = "DefaultGameMode") {',
  '    super(transform, scene, properties, alias);',
  '  }',
  '',
  '  protected loadAssets(_load: Phaser.Loader.LoaderPlugin, _data?: unknown): void {}',
  '',
  '  protected async createScene(_data?: unknown): Promise<void> {',
  '    new PlayerMover(this.scene.add.zone(0, 0, 1, 1), this.scene, { speed: 320 });',
  '  }',
  '}',
  '',
  'SceneManager.RegisterClass("DefaultGameMode", DefaultGameMode);',
  '',
].join('\n');

/**
 * The starter's real library game mode, when this workspace sits beside `StarterProjects/` (the monorepo checkout);
 * a standalone App Builder checkout has no starter beside it and skips the test that reads it.
 */
const STARTER_DEFAULT_GAME_MODE_PATH = resolve(
  process.cwd(),
  '../StarterProjects/PhaserTemplate/src/phaser/classes/DefaultGameMode.ts',
);

/**
 * Evaluates a probe expression in this jsdom window, as the preview would.
 * @param expression - The probe's expression.
 * @returns What the probe answered.
 */
function runProbe(expression: string): unknown {
  return new Function(`return ${expression};`)();
}

afterEach(() => {
  delete (window as unknown as { GameManager?: unknown }).GameManager;
  document.body.innerHTML = '';
});

describe('the Phaser platform row', () => {
  it('matches the contract: label, tag, starter, folders, class library and registration file', () => {
    const phaser = findPlatform('phaser');

    expect(phaser).toMatchObject({
      label: 'Phaser',
      tag: '2D · WebGL',
      starter_repo: 'codewrxai/PhaserTemplate',
      framework_dir: 'src/phaser',
      read_only_dirs: ['src/phaser/classes', 'src/phaser/system'],
      class_library_dir: 'src/phaser/classes',
      globals_path: 'src/phaser/system/phaser.tsx',
    });
    expect(phaser?.sentinel_files).toEqual(['package.json', 'src/phaser/globals.ts', 'src/phaser/system/phaser.tsx']);
    expect(phaser?.description).not.toMatch(/webgpu/i);
  });

  it('is first on the card, is a canvas platform, never needs the bridge and is never the configured default', () => {
    const order = (registryData.platforms as Array<{ id: string }>).map((platform) => platform.id);

    expect(order[0]).toBe('phaser');
    expect(platformNeedsBridge('phaser')).toBe(false);
    expect(isFramePlatform('phaser')).toBe(false);
    expect(parseDefaultPlatform('phaser')).toBeNull();
  });

  it('has one active Blank Canvas fallback that copies DefaultGameMode.ts and registers with SceneManager.RegisterClass', () => {
    expect(fallbackEntryFor('phaser')).toMatchObject({
      id: 'gm_phaser_blank_v1',
      title: 'Blank Canvas',
      source_class: 'DefaultGameMode.ts',
    });
  });

  it('has no companion engine', () => {
    expect(COMPANION_ENGINE_BY_PLATFORM.phaser).toBeNull();
  });
});

describe('scaffolding a Phaser project', () => {
  it('copies the toolkit SceneController into src/scripts/, renamed, its component import re-based onto src/phaser/', () => {
    const copy = scaffoldGameMode({
      sourceClassFile: 'DefaultGameMode.ts',
      sourceContent: PHASER_DEFAULT_GAME_MODE,
      className: 'StarHopperMode',
      classLibraryDir: 'src/phaser/classes',
    });

    expect(copy.path).toBe('src/scripts/StarHopperMode.ts');
    expect(copy.content).toContain(
      'import { SceneController, SceneManager } from "@phaserjs-toolkit/next/scenemanager";',
    );
    expect(copy.content).toContain('import { PlayerMover } from "../phaser/classes/PlayerMover";');
    expect(copy.content).toContain('export class StarHopperMode extends SceneController {');
    expect(copy.content).toContain('alias: string = "StarHopperMode"');
    expect(copy.content).toContain('SceneManager.RegisterClass("StarHopperMode", StarHopperMode);');
    expect(copy.content).not.toContain('DefaultGameMode');
    expect(copy.content).not.toContain('@threejs-toolkit');
  });

  it.skipIf(!existsSync(STARTER_DEFAULT_GAME_MODE_PATH))(
    "copies the starter's real DefaultGameMode, a toolkit SceneController, and registers it with SceneManager.RegisterClass",
    () => {
      const sourceContent = readFileSync(STARTER_DEFAULT_GAME_MODE_PATH, 'utf8');
      const copy = scaffoldGameMode({
        sourceClassFile: 'DefaultGameMode.ts',
        sourceContent,
        className: 'StarHopperMode',
        classLibraryDir: 'src/phaser/classes',
      });

      expect(sourceContent).toContain('extends SceneController');
      expect(sourceContent).toContain('from "@phaserjs-toolkit/next/scenemanager"');
      expect(copy.content).toContain('export class StarHopperMode extends SceneController');
      expect(copy.content).toContain('SceneManager.RegisterClass("StarHopperMode", StarHopperMode);');
      expect(copy.content).toContain('from "../phaser/classes/PlayerMover"');
      expect(copy.content).not.toContain('DefaultGameMode');
      expect(copy.content).not.toMatch(/from "\.\.?\/(?!phaser\/)/);
    },
  );

  it('registers the copy with a side-effect import after the library imports in phaser.tsx', () => {
    const registered = registerGameModeForPlatform(
      PHASER_REGISTRATION,
      'StarHopperMode',
      'src/phaser/system/phaser.tsx',
    );

    expect(registered).toContain('import "../classes/DefaultGameMode";\nimport "../../scripts/StarHopperMode";');
    expect(registerGameModeForPlatform(registered, 'StarHopperMode', 'src/phaser/system/phaser.tsx')).toBe(registered);
  });
});

describe('what the agent is told on a Phaser project', () => {
  it('points every turn at the Phaser document, its read-only folders and its play contract', () => {
    const note = gamePlatformNote('phaser');

    expect(PLATFORM_REFERENCE_DOCS.phaser).toBe('phaser-game-platform.md');
    expect(note).toContain('[Game platform: Phaser — NOT BabylonJS.');
    expect(note).toContain('references/phaser-game-platform.md');
    expect(note).toContain('src/phaser/classes/**, src/phaser/system/**');
    expect(note).toContain('SceneController from @phaserjs-toolkit/next/scenemanager');
    expect(note).toContain('ScriptComponent');
    expect(note).toContain('NetworkRunner');
    expect(note).toContain('A plain Phaser.Scene subclass registered the same way still works');
    expect(note).not.toContain('src/phaser/system/scenemanager');
    expect(note).toContain("navigate('/play', { gameMode: '<Name>' })");
    expect(note).not.toMatch(/webgpu/i);
  });

  it('builds the game as a toolkit SceneController and checks it with the game mode', () => {
    const task = phaseTaskFor('game', 'phaser');

    expect(task).toContain('`SceneController` from `@phaserjs-toolkit/next/scenemanager`');
    expect(task).toContain('`ScriptComponent`');
    expect(task).toContain('references/phaser-game-platform.md');
    expect(task).toContain("pass the game mode's registered name");
    expect(phaseTaskFor('frontend', 'phaser')).toContain("navigate('/play', { gameMode })");
  });

  it('says where the scaffolded game mode came from and where it is registered', () => {
    const note = starterGameTypeNote({ title: 'Blank Canvas', sourceClass: 'DefaultGameMode.ts', platform: 'phaser' });

    expect(note).toContain('`src/phaser/classes/DefaultGameMode.ts`');
    expect(note).toContain('`src/phaser/system/phaser.tsx`');
    expect(note).toContain('`SceneController` from `@phaserjs-toolkit/next`');
    expect(note).toContain('`loadAssets(load)`');
    expect(note).not.toContain('@threejs-toolkit');
  });

  it('names the Phaser game, not a Babylon scene, when /play never ran', () => {
    const sentence = gameNotRunningSentence('phaser', 'StarHopperMode');

    expect(sentence).toContain('The Phaser game did not start on /play for StarHopperMode');
    expect(sentence).not.toContain('Babylon');
  });
});

describe('the Phaser check_game probe', () => {
  const probe = playProbeFor('phaser');

  /**
   * Installs a development GameManager whose DebugState holds a game in the given state.
   * @param state - The game's running flag, loop frame and display-list size, or null for no scene.
   */
  function installGame(state: { running: boolean; frame: number; objects: number; scene?: boolean }): void {
    const scene = state.scene === false ? null : { children: { list: new Array(state.objects).fill({}) } };
    (window as unknown as { GameManager: unknown }).GameManager = {
      DebugState: { game: { isRunning: state.running, loop: { frame: state.frame } }, scene },
    };
  }

  it('passes once the game runs, its scene exists and the loop has drawn more than one frame', () => {
    installGame({ running: true, frame: 12, objects: 7 });

    const answer = probe.read(runProbe(probe.expression), 0);

    expect(answer).toMatchObject({ hasScene: true, ready: true, meshes: 7, source: 'debug-state' });
    expect(answer && probe.isSettled(answer, 0)).toBe(true);
  });

  it('is not settled on the first frame, nor before the game mode created its scene', () => {
    installGame({ running: true, frame: 1, objects: 3 });

    const firstFrame = probe.read(runProbe(probe.expression), 0);
    expect(firstFrame && probe.isSettled(firstFrame, 0)).toBe(false);

    installGame({ running: true, frame: 40, objects: 0, scene: false });

    const noScene = probe.read(runProbe(probe.expression), 0);
    expect(noScene).toMatchObject({ hasScene: false, ready: false });
  });

  it('is not settled while the game is stopped', () => {
    installGame({ running: false, frame: 40, objects: 3 });

    const stopped = probe.read(runProbe(probe.expression), 0);

    expect(stopped && probe.isSettled(stopped, 0)).toBe(false);
  });

  it('falls back to a sized canvas when there is no debug state', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    document.body.appendChild(canvas);

    expect(probe.read(runProbe(probe.expression), 0)).toMatchObject({ hasScene: true, ready: true, source: 'canvas' });
  });

  it('reports nothing running with neither a debug state nor a canvas', () => {
    expect(probe.read(runProbe(probe.expression), 0)).toMatchObject({ hasScene: false, ready: false, source: 'none' });
  });
});
