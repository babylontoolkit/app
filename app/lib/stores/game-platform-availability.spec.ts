// @vitest-environment jsdom
/** What the pill does when `/api/registry` reports a starter nobody has loaded (SPEC §4.4a). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const info = vi.hoisted(() => vi.fn());
vi.mock('react-toastify', () => ({ toast: { info } }));

import {
  chosenGamePlatformStore,
  GAME_PLATFORM_STORAGE_KEY,
  gamePlatformBlock,
  loadGamePlatformChoice,
  reconcileGamePlatformAvailability,
} from './game-platform';

beforeEach(() => {
  localStorage.clear();
  info.mockClear();
});

describe('reconcileGamePlatformAvailability', () => {
  it('blocks an unloaded default without claiming a saved choice was dropped', () => {
    loadGamePlatformChoice();
    reconcileGamePlatformAvailability([{ id: 'babylonjs', available: false }]);

    expect(chosenGamePlatformStore.get()).toBe('babylonjs');
    expect(gamePlatformBlock('babylonjs')?.kind).toBe('coming-soon');
    expect(info).not.toHaveBeenCalled();
  });

  it('moves a saved choice that is not loaded back to the default, with one notice', () => {
    localStorage.setItem(GAME_PLATFORM_STORAGE_KEY, 'threejs');
    loadGamePlatformChoice();
    reconcileGamePlatformAvailability([
      { id: 'babylonjs', available: true },
      { id: 'threejs', available: false },
    ]);

    expect(chosenGamePlatformStore.get()).toBe('babylonjs');
    expect(info).toHaveBeenCalledTimes(1);
  });
});
