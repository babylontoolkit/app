/**
 * The GAME PLATFORM PILL (SPEC §4.4, `game-platform-pill` T4) — the always-visible readout of which game
 * platform the next project is created on, and the trigger for `GamePlatformPanel`.
 *
 * It sits in the landing composer's right group, before the effort and model pills, and renders only
 * while no project exists: a project's platform is fixed when it is created, so once one is open the
 * choice no longer means anything. The choice is explicit user input — nothing infers a platform from
 * the words of a prompt (§4.4a).
 *
 * 🔴 FIXED WIDTH (§4.1a — "a right-aligned toolbar must not RESIZE"). The label changes with the
 * platform ("Unity Engine" → "Unreal Engine"), and a pill sized to its text would shift every control to its
 * left on each change. Every label is rendered into the SAME grid cell and only the current one is
 * visible — the `EffortPill` technique — so the pill is always as wide as the widest label.
 *
 * A remembered platform that cannot be created on right now (e.g. Unity Engine while the Desktop Client Bridge
 * is offline — validate-desktop-client-bridge T5) keeps its label and gains a small amber dot, drawn over the
 * icon's corner so the width never changes, with the reason in the tooltip.
 */
import { useStore } from '@nanostores/react';
import { GAME_PLATFORMS, platformOrDefault } from '~/lib/registry/platforms';
import { bridgeReadinessStore } from '~/lib/stores/bridge-readiness';
import {
  chosenGamePlatformStore,
  gamePlatformAvailabilityStore,
  gamePlatformBlock,
  gamePlatformPanelOpen,
} from '~/lib/stores/game-platform';
import { classNames } from '~/utils/classNames';
import { EFFORT_PILL_CLASS } from './EffortPill';
import { GAME_PLATFORM_PILL_ATTR } from './GamePlatformPanel';

/**
 * The pill: an icon and the chosen platform's label, in the effort pill's look.
 * @returns The pill button.
 */
export function GamePlatformPill() {
  const chosen = useStore(chosenGamePlatformStore);
  const open = useStore(gamePlatformPanelOpen);
  const availability = useStore(gamePlatformAvailabilityStore);
  const readiness = useStore(bridgeReadinessStore);
  const label = platformOrDefault(chosen).label;
  const block = gamePlatformBlock(chosen, availability, readiness);
  const blockNote = block ? ` ${block.reason}.` : '';

  return (
    <button
      type="button"
      title={`Game platform: ${label}.${blockNote} Click to change.`}
      aria-label={`Game platform: ${label}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      className={classNames(EFFORT_PILL_CLASS, {
        '!bg-bolt-elements-item-backgroundAccent !text-bolt-elements-item-contentAccent': open,
      })}
      onClick={() => gamePlatformPanelOpen.set(!gamePlatformPanelOpen.get())}
      {...{ [GAME_PLATFORM_PILL_ATTR]: '' }}
    >
      <span className="relative flex">
        <div className="i-ph:cube text-base" />
        {block && (
          <span
            aria-hidden="true"
            data-testid="game-platform-pill-blocked"
            className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500"
          />
        )}
      </span>
      <span className="grid text-xs whitespace-nowrap" data-testid="game-platform-pill-label">
        {GAME_PLATFORMS.map((platform) => (
          <span
            key={platform.id}
            aria-hidden={platform.id !== chosen}
            className={classNames('[grid-area:1/1] text-left', platform.id === chosen ? 'visible' : 'invisible')}
          >
            {platform.label}
          </span>
        ))}
      </span>
    </button>
  );
}
