/**
 * The game platform picker (SPEC §4.4, `game-platform-pill` T4) — which platform the next project is
 * created on. BabylonJS is the default; the card lists every platform in `game-registry.json`'s order.
 *
 * Opened by the landing composer's `GamePlatformPill`. It mirrors `EffortPanel`: anchored above the
 * pill, closed by Escape, the close button or a click outside.
 *
 * 🔴 COMPACT BY DESIGN. The card used to stack every platform's two-line description, so each new
 * platform made it taller. Now each platform is one tile in a three-column grid (icon, label, a short
 * tag), and ONE detail area under the grid describes the platform the pointer or keyboard focus is on —
 * the chosen platform until then. The detail keeps the last platform shown when the pointer leaves the
 * grid, so its Set up the bridge button can be reached. Every platform's detail shares one grid cell, so the
 * card keeps one size whichever tile is shown. Arrow keys move between tiles (ARIA radio group).
 *
 * A platform that cannot be created on stays on the card, dimmed, with its badge in place of its tag, so
 * the picker never offers a creation that would fail (`gamePlatformBlock`, a reason per platform):
 *
 *  - its starter is not served yet (`/api/registry` reports it unavailable) → **Coming soon**;
 *  - its game is a build of a companion project and the Desktop Client Bridge cannot build it yet
 *    (Unity Engine, Unreal Engine — validate-desktop-client-bridge T5 — and Generic Engine, owner 2026-12-15;
 *    the other platforms never need it) → the bridge's reason and a **Set up the bridge** button that opens the bridge dialog, no
 *    project needed (when the bridge is online and only the engine is missing, the reason names the
 *    engine and there is no Set up button).
 *
 * The bridge is checked each time the panel opens (never polled). Picking a platform applies it and closes
 * the panel, like the model tier picker.
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useStore } from '@nanostores/react';
import { IconButton } from '~/components/ui/IconButton';
import { findPlatform, GAME_PLATFORMS, platformOrDefault } from '~/lib/registry/platforms';
import { bridgeReadinessStore, refreshBridgeReadiness } from '~/lib/stores/bridge-readiness';
import {
  chosenGamePlatformStore,
  COMING_SOON_REASON,
  gamePlatformAvailabilityStore,
  gamePlatformBlock,
  gamePlatformPanelOpen,
  setGamePlatform,
  type GamePlatformBlock,
} from '~/lib/stores/game-platform';
import { bridgeDialogStore } from '~/lib/stores/unity-bridge';
import { classNames } from '~/utils/classNames';
import { platformIcon } from './platform-icons';

/** Marks the pill, so a click on it is not also an "outside click" that closes the panel it is toggling. */
export const GAME_PLATFORM_PILL_ATTR = 'data-game-platform-pill';

/** The one-line reason a Coming soon platform cannot be picked (kept here for the existing importers). */
export { COMING_SOON_REASON };

/** The label of the button that opens the bridge dialog from a gated platform. */
export const SET_UP_BRIDGE_LABEL = 'Set up the bridge';

/** Marks the Set up the bridge buttons (the panel's and the tour's). */
export const BRIDGE_SETUP_ATTR = 'data-bridge-setup';

/** How many tiles each row of the card holds; the arrow keys move by this much up and down. */
const TILE_COLUMNS = 3;

/** The id of the detail area every tile is described by. */
const DETAIL_ID = 'game-platform-detail';

/** How far each arrow key moves the focus through the tiles. */
const ARROW_STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: TILE_COLUMNS,
  ArrowUp: -TILE_COLUMNS,
};

/** The small badge in place of a blocked platform's tag, by why it is blocked. */
const BLOCK_BADGE: Record<GamePlatformBlock['kind'], string> = {
  'coming-soon': 'Coming soon',
  bridge: 'Needs the bridge',
  engine: 'Engine missing',
};

/**
 * The badge text for a blocked platform.
 * @param block - Why the platform is blocked.
 * @returns The badge's text.
 */
export function blockBadge(block: GamePlatformBlock): string {
  return BLOCK_BADGE[block.kind];
}

/**
 * Whether a block can be fixed by setting up the bridge — true for a bridge block (off-line or unpaired),
 * except when the bridge is turned off on the server (nothing the user can set up). An engine block — the
 * bridge is online and only the engine is missing — is fixed on the computer, not here.
 * @param block - Why the platform is blocked, or null.
 * @param bridgeEnabled - Whether the server's bridge flag is on (true while unknown).
 * @returns True when the Set up the bridge button belongs beside the platform.
 */
export function offersBridgeSetup(block: GamePlatformBlock | null, bridgeEnabled: boolean): boolean {
  return block?.kind === 'bridge' && bridgeEnabled;
}

/**
 * Opens the Desktop Client Bridge dialog for pairing and setup — no project needed — and closes the platform
 * panel so the dialog is not drawn under it.
 */
export function openBridgeSetup(): void {
  gamePlatformPanelOpen.set(false);
  bridgeDialogStore.set('bridge');
}

/**
 * The Set up the bridge button, shown under a platform the bridge cannot build yet.
 * @returns The button.
 */
export function SetUpBridgeButton() {
  return (
    <button
      type="button"
      onClick={openBridgeSetup}
      className="self-start mt-2 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium border border-bolt-elements-borderColor text-bolt-elements-item-contentAccent hover:bg-bolt-elements-item-backgroundActive transition-theme"
      {...{ [BRIDGE_SETUP_ATTR]: '' }}
    >
      <div className="i-ph:plugs-connected text-xs" />
      {SET_UP_BRIDGE_LABEL}
    </button>
  );
}

/**
 * The panel. Always renders its zero-width anchor so opening it never shifts the composer row (§4.1a);
 * only the popup is conditional.
 * @returns The anchor, with the popup inside it while open.
 */
export function GamePlatformPanel() {
  const chosen = useStore(chosenGamePlatformStore);
  const availability = useStore(gamePlatformAvailabilityStore);
  const readiness = useStore(bridgeReadinessStore);
  const open = useStore(gamePlatformPanelOpen);
  const panelRef = useRef<HTMLDivElement>(null);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [shownPlatformId, setShownPlatformId] = useState<string | null>(null);
  const bridgeEnabled = readiness?.enabled ?? true;

  /*
   * Each opening re-checks the bridge, so a helper that came online since enables its platforms, and puts
   * the keyboard focus on the chosen tile so the arrow keys work at once. Closing forgets the tile the
   * detail area was showing.
   */
  useEffect(() => {
    if (!open) {
      setShownPlatformId(null);
      return;
    }

    void refreshBridgeReadiness();

    const chosenIndex = GAME_PLATFORMS.findIndex((platform) => platform.id === chosen);
    tileRefs.current[Math.max(chosenIndex, 0)]?.focus();
  }, [open]);

  /*
   * Escape and outside clicks close it — bound while open only. A pointerdown on the pill is excluded:
   * the pill's own click toggles the panel, and closing here first would make that click re-open it.
   */
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        gamePlatformPanelOpen.set(false);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;

      if (!target || panelRef.current?.contains(target) || target.closest?.(`[${GAME_PLATFORM_PILL_ATTR}]`)) {
        return;
      }

      gamePlatformPanelOpen.set(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  /**
   * Applies a pick and closes the panel. A refused pick (a blocked platform) leaves both unchanged.
   * @param platformId - The platform the user clicked.
   */
  const choosePlatform = (platformId: string) => {
    if (setGamePlatform(platformId)) {
      gamePlatformPanelOpen.set(false);
    }
  };

  /**
   * Moves the keyboard focus to the neighbouring tile for an arrow key; other keys pass through.
   * @param event - The key event on a tile.
   * @param tileIndex - The index of the tile the event came from.
   */
  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>, tileIndex: number) => {
    const step = ARROW_STEPS[event.key];

    if (step === undefined) {
      return;
    }

    event.preventDefault();

    const nextIndex = tileIndex + step;

    if (nextIndex >= 0 && nextIndex < GAME_PLATFORMS.length) {
      tileRefs.current[nextIndex]?.focus();
    }
  };

  const shownPlatform = findPlatform(shownPlatformId) ?? platformOrDefault(chosen);

  return (
    <div className="relative">
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Game platform"
          className="absolute bottom-full right-0 mb-2 w-[22rem] z-50 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 shadow-lg p-3 text-sm text-bolt-elements-textPrimary"
        >
          <div className="flex items-center justify-between mb-2 pl-1">
            <span className="font-medium">Game platform</span>
            <IconButton title="Close" className="transition-all" onClick={() => gamePlatformPanelOpen.set(false)}>
              <div className="i-ph:x text-base" />
            </IconButton>
          </div>
          <div role="radiogroup" aria-label="Game platform" className="grid grid-cols-3 gap-1.5">
            {GAME_PLATFORMS.map((platform, tileIndex) => {
              const block = gamePlatformBlock(platform.id, availability, readiness);
              const isAvailable = block === null;
              const isSelected = platform.id === chosen;

              return (
                <button
                  key={platform.id}
                  ref={(element) => {
                    tileRefs.current[tileIndex] = element;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-disabled={!isAvailable}
                  aria-describedby={DETAIL_ID}
                  tabIndex={isSelected ? 0 : -1}
                  data-platform-id={platform.id}
                  onClick={() => isAvailable && choosePlatform(platform.id)}
                  onMouseEnter={() => setShownPlatformId(platform.id)}
                  onFocus={() => setShownPlatformId(platform.id)}
                  onKeyDown={(event) => moveFocus(event, tileIndex)}
                  className={classNames(
                    'relative flex flex-col items-center gap-1 rounded-md border px-1 pt-2.5 pb-2 text-center transition-theme outline-none focus-visible:ring-2 focus-visible:ring-bolt-elements-focus',
                    isSelected
                      ? 'border-bolt-elements-focus bg-bolt-elements-item-backgroundAccent'
                      : 'border-bolt-elements-borderColor',
                    isAvailable ? 'hover:bg-bolt-elements-item-backgroundActive' : 'opacity-60 cursor-not-allowed',
                  )}
                >
                  {isSelected && (
                    <div
                      aria-hidden="true"
                      className="i-ph:check-circle-fill absolute top-1 right-1 text-xs text-bolt-elements-item-contentAccent"
                    />
                  )}
                  <div
                    aria-hidden="true"
                    className={classNames(
                      platformIcon(platform.id),
                      'text-xl',
                      isSelected ? 'text-bolt-elements-item-contentAccent' : 'text-bolt-elements-textSecondary',
                    )}
                  />
                  <span
                    className={classNames(
                      'text-xs font-medium leading-tight',
                      isSelected ? 'text-bolt-elements-item-contentAccent' : 'text-bolt-elements-textPrimary',
                    )}
                  >
                    {platform.label}
                  </span>
                  <span
                    className={classNames(
                      'text-[10px] leading-tight',
                      block ? 'text-amber-500' : 'text-bolt-elements-textTertiary',
                    )}
                  >
                    {block ? blockBadge(block) : platform.tag}
                  </span>
                </button>
              );
            })}
          </div>
          {/*
           * Every platform's detail is drawn into the SAME grid cell and only the shown one is visible (the
           * `EffortPill` technique, §4.1a), so the area is always as tall as the longest detail and the card never
           * changes size while the pointer moves across the tiles. `visibility: hidden` also keeps the hidden
           * details, and their Set up buttons, out of the accessibility tree and the tab order.
           */}
          <div
            id={DETAIL_ID}
            aria-live="polite"
            className="mt-3 border-t border-bolt-elements-borderColor pt-2.5 px-1 grid"
          >
            {GAME_PLATFORMS.map((platform) => {
              const block = gamePlatformBlock(platform.id, availability, readiness);
              const isShown = platform.id === shownPlatform.id;

              return (
                <div
                  key={platform.id}
                  data-detail-for={platform.id}
                  aria-hidden={!isShown}
                  className={classNames('[grid-area:1/1] flex flex-col', isShown ? 'visible' : 'invisible')}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <div aria-hidden="true" className={classNames(platformIcon(platform.id), 'text-sm')} />
                    {platform.label}
                    {block && (
                      <span className="text-[10px] font-normal uppercase tracking-wide text-amber-500">
                        {blockBadge(block)}
                      </span>
                    )}
                  </span>
                  <span className="mt-1 text-[11px] leading-snug text-bolt-elements-textSecondary">
                    {block ? block.reason : platform.description}
                  </span>
                  {offersBridgeSetup(block, bridgeEnabled) && <SetUpBridgeButton />}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
