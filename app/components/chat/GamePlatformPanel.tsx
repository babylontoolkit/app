/**
 * The game platform picker (SPEC §4.4, `game-platform-pill` T4) — which platform the next project is
 * created on: ThreeJS, BabylonJS, Unity Engine or Unreal Engine (BabylonJS is the default).
 *
 * Opened by the landing composer's `GamePlatformPill`. It mirrors `EffortPanel`: anchored above the
 * pill, closed by Escape, the close button or a click outside. Each platform shows its label and its
 * one-line description. A platform that cannot be created on is disabled and says why, so the picker
 * never offers a creation that would fail (`gamePlatformBlock`, a reason per platform):
 *
 *  - its starter is not served yet (`/api/registry` reports it unavailable) → **Coming soon**;
 *  - its game is a build of a companion project and the Desktop Client Bridge cannot build it yet
 *    (Unity Engine, Unreal Engine — validate-desktop-client-bridge T5; ThreeJS and BabylonJS never need it) → the bridge's reason and
 *    a **Set up the bridge** button that opens the bridge dialog, no project needed (when the bridge is
 *    online and only the engine is missing, the reason names the engine and there is no Set up button).
 *
 * The bridge is checked each time the panel opens (never polled). Picking a platform applies it and closes
 * the panel, like the model tier picker.
 */
import { useEffect, useRef } from 'react';
import { useStore } from '@nanostores/react';
import { IconButton } from '~/components/ui/IconButton';
import { GAME_PLATFORMS } from '~/lib/registry/platforms';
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

/** Marks the pill, so a click on it is not also an "outside click" that closes the panel it is toggling. */
export const GAME_PLATFORM_PILL_ATTR = 'data-game-platform-pill';

/** The one-line reason a Coming soon platform cannot be picked (kept here for the existing importers). */
export { COMING_SOON_REASON };

/** The label of the button that opens the bridge dialog from a gated platform. */
export const SET_UP_BRIDGE_LABEL = 'Set up the bridge';

/** Marks the Set up the bridge buttons (the panel's and the tour's). */
export const BRIDGE_SETUP_ATTR = 'data-bridge-setup';

/** The small badge beside a blocked platform's label, by why it is blocked. */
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
      className="self-start ml-2 mb-1 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium border border-bolt-elements-borderColor text-bolt-elements-item-contentAccent hover:bg-bolt-elements-item-backgroundActive transition-theme"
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
  const bridgeEnabled = readiness?.enabled ?? true;

  // Each opening re-checks the bridge, so a helper that came online since enables its platforms.
  useEffect(() => {
    if (open) {
      void refreshBridgeReadiness();
    }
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
   * Applies a pick and closes the panel. A refused pick (Coming soon) leaves both unchanged.
   * @param platformId - The platform the user clicked.
   */
  const choosePlatform = (platformId: string) => {
    if (setGamePlatform(platformId)) {
      gamePlatformPanelOpen.set(false);
    }
  };

  return (
    <div className="relative">
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Game platform"
          className="absolute bottom-full right-0 mb-2 w-80 z-50 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 shadow-lg p-4 text-sm text-bolt-elements-textPrimary"
        >
          <div className="flex items-center justify-between mb-1">
            <span className="font-medium">Game platform</span>
            <IconButton title="Close" className="transition-all" onClick={() => gamePlatformPanelOpen.set(false)}>
              <div className="i-ph:x text-base" />
            </IconButton>
          </div>
          <p className="mb-3 text-xs leading-snug text-bolt-elements-textSecondary">
            Your new project is created on this platform.
          </p>
          <div role="radiogroup" aria-label="Game platform" className="flex flex-col gap-1">
            {GAME_PLATFORMS.map((platform) => {
              const block = gamePlatformBlock(platform.id, availability, readiness);
              const isAvailable = block === null;
              const isSelected = platform.id === chosen;

              return (
                <div key={platform.id} className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={!isAvailable}
                    data-platform-id={platform.id}
                    onClick={() => choosePlatform(platform.id)}
                    className={classNames(
                      'w-full text-left rounded-md px-2 py-1.5 border transition-theme',
                      isSelected
                        ? 'border-bolt-elements-focus bg-bolt-elements-item-backgroundAccent'
                        : 'border-transparent',
                      isAvailable ? 'hover:bg-bolt-elements-item-backgroundActive' : 'opacity-60 cursor-not-allowed',
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span
                        className={classNames(
                          'text-xs font-medium',
                          isSelected ? 'text-bolt-elements-item-contentAccent' : 'text-bolt-elements-textPrimary',
                        )}
                      >
                        {platform.label}
                      </span>
                      {block && (
                        <span className="text-[10px] uppercase tracking-wide text-bolt-elements-textTertiary">
                          {blockBadge(block)}
                        </span>
                      )}
                    </span>
                    <span className="block mt-0.5 text-[11px] leading-snug text-bolt-elements-textSecondary">
                      {block ? block.reason : platform.description}
                    </span>
                  </button>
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
