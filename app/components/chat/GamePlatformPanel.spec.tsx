// @vitest-environment jsdom
/**
 * THE PLATFORM SELECTION CARD, RENDERED (2026-12-15).
 *
 * The card is a grid of one tile per platform with ONE detail area under it, so adding a platform adds a
 * tile, never another two-line description. Pinned here: every platform gets a tile in the registry's
 * order; the detail area names the chosen platform until a tile is pointed at or focused, then that one;
 * a blocked platform keeps its tile, shows its badge in place of its tag and cannot be picked; the arrow
 * keys move through the grid; and a pick applies the platform and closes the card.
 *
 * `gamePlatformPanelOpen`, `chosenGamePlatformStore` and the availability/readiness atoms are module
 * state that survives `cleanup()`, so every test resets them in `beforeEach`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('~/lib/stores/bridge-readiness', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/lib/stores/bridge-readiness')>();
  return { ...original, refreshBridgeReadiness: vi.fn(async () => undefined) };
});

import { GamePlatformPanel } from './GamePlatformPanel';
import { GAME_PLATFORMS } from '~/lib/registry/platforms';
import { bridgeReadinessStore, type BridgeReadiness } from '~/lib/stores/bridge-readiness';
import {
  chosenGamePlatformStore,
  gamePlatformAvailabilityStore,
  gamePlatformPanelOpen,
} from '~/lib/stores/game-platform';

/** A bridge that is switched on but offline: Unity Engine, Unreal Engine and Generic Engine need it, nothing else does. */
const OFFLINE_BRIDGE: BridgeReadiness = {
  enabled: true,
  online: false,
  unityCli: false,
  usableUnrealEngine: false,
  blender: null,
};

/**
 * Renders the card open.
 * @returns The card's dialog element.
 */
function renderOpenCard(): HTMLElement {
  render(<GamePlatformPanel />);
  act(() => gamePlatformPanelOpen.set(true));

  return screen.getByRole('dialog', { name: 'Game platform' });
}

/**
 * The tile of a platform.
 * @param platformId - The platform's id.
 * @returns The tile button.
 */
function tileOf(platformId: string): HTMLElement {
  const tile = document.querySelector<HTMLElement>(`[data-platform-id="${platformId}"]`);

  if (!tile) {
    throw new Error(`no tile for ${platformId}`);
  }

  return tile;
}

/**
 * The detail area's text.
 * @returns The text under the grid.
 */
function detailText(): string {
  return shownDetail()?.textContent ?? '';
}

/**
 * The one detail block that is visible: every platform's block is drawn into the same cell, the others hidden.
 * @returns The shown block, or null.
 */
function shownDetail(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#game-platform-detail [data-detail-for][aria-hidden="false"]');
}

beforeEach(() => {
  gamePlatformPanelOpen.set(false);
  chosenGamePlatformStore.set('babylonjs');
  gamePlatformAvailabilityStore.set({});
  bridgeReadinessStore.set(OFFLINE_BRIDGE);
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  gamePlatformPanelOpen.set(false);
});

describe('the platform selection card', () => {
  it('lists every platform as one tile, in the registry order, with Phaser and Generic Engine on it', () => {
    const card = renderOpenCard();
    const tiles = within(card).getAllByRole('radio');

    expect(tiles.map((tile) => tile.getAttribute('data-platform-id'))).toEqual(
      GAME_PLATFORMS.map((platform) => platform.id),
    );
    expect(tiles.map((tile) => tile.getAttribute('data-platform-id'))).toEqual([
      'phaser',
      'threejs',
      'babylonjs',
      'unity',
      'unreal',
      'generic',
    ]);
    expect(within(tileOf('generic')).getByText('Generic Engine')).toBeInTheDocument();
    expect(within(tileOf('phaser')).getByText('2D · WebGL')).toBeInTheDocument();
  });

  it('describes the chosen platform once, under the grid, and never repeats a description per tile', () => {
    renderOpenCard();

    const babylon = GAME_PLATFORMS.find((platform) => platform.id === 'babylonjs');

    expect(detailText()).toContain(babylon?.description);
    expect(tileOf('babylonjs')).toHaveAttribute('aria-checked', 'true');

    for (const platform of GAME_PLATFORMS) {
      expect(tileOf(platform.id).textContent).not.toContain(platform.description);
    }
  });

  it('describes the tile the pointer is on, and keeps it when the pointer leaves', () => {
    renderOpenCard();

    const phaser = GAME_PLATFORMS.find((platform) => platform.id === 'phaser');

    fireEvent.mouseEnter(tileOf('phaser'));
    expect(detailText()).toContain(phaser?.description);

    fireEvent.mouseLeave(tileOf('phaser'));
    expect(detailText()).toContain(phaser?.description);
  });

  it('shows a blocked platform with its badge in place of its tag, its reason in the detail and the Set up button', () => {
    renderOpenCard();

    expect(tileOf('unity')).toHaveAttribute('aria-disabled', 'true');
    expect(within(tileOf('unity')).getByText('Needs the bridge')).toBeInTheDocument();
    expect(within(tileOf('unity')).queryByText('Unity web build')).toBeNull();

    fireEvent.mouseEnter(tileOf('unity'));
    expect(detailText()).toContain('Needs the bridge');
    expect(shownDetail()?.querySelector('[data-bridge-setup]')).not.toBeNull();
  });

  it('gates Generic Engine on the Desktop Client Bridge, and lets it be picked once a helper is online', () => {
    renderOpenCard();

    expect(tileOf('generic')).toHaveAttribute('aria-disabled', 'true');
    expect(within(tileOf('generic')).getByText('Needs the bridge')).toBeInTheDocument();
    fireEvent.click(tileOf('generic'));
    expect(chosenGamePlatformStore.get()).toBe('babylonjs');

    act(() => bridgeReadinessStore.set({ ...OFFLINE_BRIDGE, online: true }));

    expect(tileOf('generic')).toHaveAttribute('aria-disabled', 'false');
    expect(tileOf('unity')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(tileOf('generic'));
    expect(chosenGamePlatformStore.get()).toBe('generic');
  });

  it('draws every platform detail into one cell with only the shown one visible, so the card never resizes', () => {
    renderOpenCard();

    const details = document.querySelectorAll('#game-platform-detail [data-detail-for]');

    expect(details).toHaveLength(GAME_PLATFORMS.length);
    expect(document.querySelectorAll('#game-platform-detail [data-detail-for][aria-hidden="false"]')).toHaveLength(1);

    for (const detail of details) {
      expect(detail.className).toContain('[grid-area:1/1]');
    }

    fireEvent.mouseEnter(tileOf('unreal'));
    expect(shownDetail()).toHaveAttribute('data-detail-for', 'unreal');
    expect(document.querySelectorAll('#game-platform-detail [data-detail-for][aria-hidden="false"]')).toHaveLength(1);
  });

  it('refuses a click on a blocked tile: the choice and the open card stay as they were', () => {
    renderOpenCard();

    fireEvent.click(tileOf('unreal'));

    expect(chosenGamePlatformStore.get()).toBe('babylonjs');
    expect(gamePlatformPanelOpen.get()).toBe(true);
  });

  it('shows a platform whose starter is not served as Coming soon, and refuses it', () => {
    gamePlatformAvailabilityStore.set({ phaser: false });
    renderOpenCard();

    expect(within(tileOf('phaser')).getByText('Coming soon')).toBeInTheDocument();
    fireEvent.click(tileOf('phaser'));
    expect(chosenGamePlatformStore.get()).toBe('babylonjs');
  });

  it('applies a pick and closes the card', () => {
    renderOpenCard();

    fireEvent.click(tileOf('phaser'));

    expect(chosenGamePlatformStore.get()).toBe('phaser');
    expect(gamePlatformPanelOpen.get()).toBe(false);
  });

  it('focuses the chosen tile on open and moves through the grid with the arrow keys, three tiles to a row', () => {
    renderOpenCard();

    expect(document.activeElement).toBe(tileOf('babylonjs'));
    expect(tileOf('babylonjs')).toHaveAttribute('tabindex', '0');
    expect(tileOf('threejs')).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(tileOf('babylonjs'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tileOf('threejs'));

    fireEvent.keyDown(tileOf('threejs'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tileOf('unreal'));

    fireEvent.keyDown(tileOf('unreal'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tileOf('unreal'));

    fireEvent.keyDown(tileOf('unreal'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tileOf('generic'));

    fireEvent.keyDown(tileOf('generic'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(tileOf('babylonjs'));
  });

  it('closes on Escape', () => {
    renderOpenCard();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(gamePlatformPanelOpen.get()).toBe(false);
  });
});
