/**
 * The Guided Tour wizard (SPEC §4.7) — the non-developer front door.
 *
 * Five steps: game platform → game type → vibe → mechanics → your twist. It compiles to a first
 * message and drops the user into the builder with generation already streaming (target: first
 * playable change in under 90 seconds).
 *
 * The first step, **Game platform** (`game-platform-pill` T5), is pre-set from the landing pill and IS
 * the pill: choosing here sets it too, so the tour and the prompt box can never disagree about where
 * the project is created. The game types and the features follow it — a Toolkit-backed feature is
 * offered on BabylonJS only (`mechanicsFor`). A platform that cannot be created on shows its own reason, as
 * in the pill's panel (`gamePlatformBlock`); one the Desktop Client Bridge cannot build yet adds **Set up the
 * bridge**, which closes the tour and opens the bridge dialog (validate-desktop-client-bridge T5), and the
 * tour cannot move past a platform that is blocked.
 *
 * **Online services** (`backend`) unlocks the features that need a Game Backend (`requires: "gameBackend"`): they show
 * only while it is chosen, and building with it chosen opens the new project's Supabase section in the Game Backend
 * panel (supabase-game-backend T11, D60).
 *
 * It is reached ONLY by explicit request, or when a prompt is too vacuous to act on — and even then
 * it is offered, never forced (§4.4a Path C). Content is data (`app/config/wizard.json`), so genres,
 * vibes and mechanics change without a deploy.
 */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@nanostores/react';
import { Dialog, DialogRoot } from '~/components/ui/Dialog';
import { classNames } from '~/utils/classNames';
import type { GamePlatformId, GameRegistryEntry } from '~/types/game-registry';
import {
  WIZARD_CONFIG,
  type WizardMechanic,
  type WizardSelection,
  mechanicsFor,
  summarizeSelection,
} from '~/lib/registry/wizard';
import { pendingBackendSectionStore } from '~/lib/stores/game-backend-panel';
import { GAME_PLATFORMS, entriesForPlatform, platformOfEntry } from '~/lib/registry/platforms';
import { bridgeReadinessStore, refreshBridgeReadiness } from '~/lib/stores/bridge-readiness';
import {
  chosenGamePlatformStore,
  gamePlatformAvailabilityStore,
  gamePlatformBlock,
  setGamePlatform,
} from '~/lib/stores/game-platform';
import {
  BRIDGE_SETUP_ATTR,
  SET_UP_BRIDGE_LABEL,
  blockBadge,
  offersBridgeSetup,
  openBridgeSetup,
} from './GamePlatformPanel';

interface GuidedTourProps {
  open: boolean;
  entries: GameRegistryEntry[];
  onClose: () => void;
  onComplete: (selection: WizardSelection) => void;
}

/** The tour's steps, in order. Exported so a spec can pin that it opens on Game platform. */
export const STEPS = ['Game platform', 'Game type', 'Vibe', 'Features', 'Your twist'] as const;

/** Step indexes, named so the render below reads as the steps rather than as numbers. */
const PLATFORM_STEP = 0;
const GAME_TYPE_STEP = 1;
const VIBE_STEP = 2;
const FEATURES_STEP = 3;
const TWIST_STEP = 4;

/** The *Online services* feature: choosing it offers the features that need a Game Backend. */
export const BACKEND_MECHANIC_ID = 'backend';

/** The `requires` value of a feature that needs a Game Backend. */
const GAME_BACKEND_REQUIREMENT = 'gameBackend';

/**
 * The features the Features step shows: every ungated one, and those that need a Game Backend only while *Online
 * services* is chosen. A feature gated on anything else stays hidden.
 * @param mechanics - The features offered for the game type and platform.
 * @param selectedIds - The features chosen so far.
 * @returns The features to show, in their order.
 */
export function visibleMechanics(mechanics: WizardMechanic[], selectedIds: readonly string[]): WizardMechanic[] {
  const backendChosen = selectedIds.includes(BACKEND_MECHANIC_ID);

  return mechanics.filter(
    (mechanic) => !mechanic.requires || (mechanic.requires === GAME_BACKEND_REQUIREMENT && backendChosen),
  );
}

/**
 * Chooses or unchooses a feature. Unchoosing *Online services* also unchooses every feature that needs it.
 * @param mechanics - The features offered for the game type and platform.
 * @param selectedIds - The features chosen so far.
 * @param toggledId - The feature clicked.
 * @returns The features chosen now.
 */
export function toggleMechanicSelection(
  mechanics: WizardMechanic[],
  selectedIds: readonly string[],
  toggledId: string,
): string[] {
  if (!selectedIds.includes(toggledId)) {
    return [...selectedIds, toggledId];
  }

  const remaining = selectedIds.filter((id) => id !== toggledId);

  if (toggledId !== BACKEND_MECHANIC_ID) {
    return remaining;
  }

  const needsBackend = new Set(
    mechanics.filter((mechanic) => mechanic.requires === GAME_BACKEND_REQUIREMENT).map((mechanic) => mechanic.id),
  );

  return remaining.filter((id) => !needsBackend.has(id));
}

/**
 * Whether the tour may move on from a step: the platform step needs a platform that can be created on, the
 * game type step a picked game type; every other step is optional.
 * @param step - The current step index.
 * @param hasEntry - Whether a game type is picked.
 * @param platformBlocked - Whether the chosen platform is blocked (Coming soon or the bridge).
 * @returns True when Next is enabled.
 */
function advanceAllowed(step: number, hasEntry: boolean, platformBlocked: boolean): boolean {
  if (step === PLATFORM_STEP) {
    return !platformBlocked;
  }

  if (step === GAME_TYPE_STEP) {
    return hasEntry;
  }

  return true;
}

export function GuidedTour({ open, entries, onClose, onComplete }: GuidedTourProps) {
  const [step, setStep] = useState(0);
  const [entry, setEntry] = useState<GameRegistryEntry | null>(null);
  const [vibeId, setVibeId] = useState<string | undefined>();
  const [mechanicIds, setMechanicIds] = useState<string[]>([]);
  const [twist, setTwist] = useState('');
  const platformId = useStore(chosenGamePlatformStore);
  const availability = useStore(gamePlatformAvailabilityStore);
  const readiness = useStore(bridgeReadinessStore);
  const bridgeEnabled = readiness?.enabled ?? true;

  // Opening the tour re-checks the bridge, like opening the pill's panel.
  useEffect(() => {
    if (open) {
      void refreshBridgeReadiness();
    }
  }, [open]);

  const platformEntries = useMemo(() => entriesForPlatform(entries, platformId), [entries, platformId]);

  const offeredMechanics = useMemo(
    () => (entry ? mechanicsFor(entry.id, WIZARD_CONFIG, platformOfEntry(entry)) : []),
    [entry],
  );

  // A gated feature (an online leaderboard, a shop …) shows only while Online services is chosen.
  const mechanics = useMemo(() => visibleMechanics(offeredMechanics, mechanicIds), [offeredMechanics, mechanicIds]);

  const selection: WizardSelection | null = entry ? { entry, vibeId, mechanicIds, twist } : null;
  const chosenBlocked = gamePlatformBlock(platformId, availability, readiness) !== null;
  const canAdvance = advanceAllowed(step, Boolean(entry), chosenBlocked);

  /**
   * Chooses the platform — the pill's choice too. A game type and features picked on another platform
   * no longer apply, so they are cleared.
   * @param nextPlatformId - The platform clicked.
   */
  const choosePlatform = (nextPlatformId: GamePlatformId) => {
    if (!setGamePlatform(nextPlatformId)) {
      return;
    }

    if (entry && platformOfEntry(entry) !== nextPlatformId) {
      setEntry(null);
      setMechanicIds([]);
    }
  };

  const reset = () => {
    setStep(0);
    setEntry(null);
    setVibeId(undefined);
    setMechanicIds([]);
    setTwist('');
  };

  const close = () => {
    reset();
    onClose();
  };

  /** Closes the tour and opens the bridge dialog for pairing — no project needed. */
  const setUpBridge = () => {
    close();
    openBridgeSetup();
  };

  const toggleMechanic = (id: string) => {
    setMechanicIds((current) => toggleMechanicSelection(offeredMechanics, current, id));
  };

  /**
   * Hands the finished tour to the caller. With Online services chosen, the new project's Game Backend panel opens
   * at its Supabase section once the project is open (D60).
   * @param completed - The finished selection.
   */
  const complete = (completed: WizardSelection) => {
    if (completed.mechanicIds.includes(BACKEND_MECHANIC_ID)) {
      pendingBackendSectionStore.set('supabase');
    }

    reset();
    onComplete(completed);
  };

  const optionClass = (selected: boolean) =>
    classNames(
      'w-full text-left p-3 rounded-lg border transition-theme',
      selected
        ? 'border-bolt-elements-focus bg-bolt-elements-item-backgroundAccent text-bolt-elements-item-contentAccent'
        : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 hover:bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary',
    );

  return (
    <DialogRoot open={open} onOpenChange={(next) => !next && close()}>
      <Dialog onClose={close} className="max-w-2xl">
        <div className="p-6 flex flex-col gap-5">
          <div>
            <h2 className="text-lg font-medium text-bolt-elements-textPrimary">Let&apos;s build your game</h2>
            <p className="text-sm text-bolt-elements-textSecondary mt-1">
              Step {step + 1} of {STEPS.length} — {STEPS[step]}
            </p>
          </div>

          <div className="flex gap-1">
            {STEPS.map((label, index) => (
              <div
                key={label}
                className={classNames(
                  'h-1 flex-1 rounded-full transition-theme',
                  index <= step ? 'bg-bolt-elements-focus' : 'bg-bolt-elements-borderColor',
                )}
              />
            ))}
          </div>

          <div className="min-h-64 max-h-96 overflow-y-auto flex flex-col gap-2">
            {step === PLATFORM_STEP &&
              GAME_PLATFORMS.map((platform) => {
                const block = gamePlatformBlock(platform.id, availability, readiness);
                const isAvailable = block === null;

                return (
                  <div key={platform.id} className="flex flex-col gap-1">
                    <button
                      type="button"
                      disabled={!isAvailable}
                      data-platform-id={platform.id}
                      onClick={() => choosePlatform(platform.id)}
                      className={classNames(
                        optionClass(platformId === platform.id),
                        isAvailable ? '' : 'opacity-60 cursor-not-allowed',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 text-sm font-medium">
                        {platform.label}
                        {block && <span className="text-[10px] uppercase tracking-wide">{blockBadge(block)}</span>}
                      </div>
                      <div className="text-xs opacity-80 mt-0.5">{block ? block.reason : platform.description}</div>
                    </button>
                    {offersBridgeSetup(block, bridgeEnabled) && (
                      <button
                        type="button"
                        onClick={setUpBridge}
                        className="self-start inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium border border-bolt-elements-borderColor text-bolt-elements-item-contentAccent hover:bg-bolt-elements-item-backgroundActive transition-theme"
                        {...{ [BRIDGE_SETUP_ATTR]: '' }}
                      >
                        <div className="i-ph:plugs-connected text-sm" />
                        {SET_UP_BRIDGE_LABEL}
                      </button>
                    )}
                  </div>
                );
              })}

            {step === GAME_TYPE_STEP &&
              platformEntries.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={() => setEntry(candidate)}
                  className={optionClass(entry?.id === candidate.id)}
                >
                  <div className="text-sm font-medium">{candidate.title}</div>
                  <div className="text-xs opacity-80 mt-0.5">{candidate.description}</div>
                </button>
              ))}

            {step === VIBE_STEP &&
              WIZARD_CONFIG.vibes.map((vibe) => (
                <button
                  key={vibe.id}
                  type="button"
                  onClick={() => setVibeId(vibeId === vibe.id ? undefined : vibe.id)}
                  className={optionClass(vibeId === vibe.id)}
                >
                  <div className="text-sm font-medium">{vibe.label}</div>
                  <div className="text-xs opacity-80 mt-0.5">{vibe.description}</div>
                </button>
              ))}

            {step === FEATURES_STEP &&
              (mechanics.length === 0 ? (
                <p className="text-sm text-bolt-elements-textSecondary">
                  A blank canvas has no presets — tell us what you want in the next step.
                </p>
              ) : (
                mechanics.map((mechanic) => (
                  <button
                    key={mechanic.id}
                    type="button"
                    onClick={() => toggleMechanic(mechanic.id)}
                    className={optionClass(mechanicIds.includes(mechanic.id))}
                  >
                    <div className="text-sm font-medium">{mechanic.label}</div>
                  </button>
                ))
              ))}

            {step === TWIST_STEP && (
              <div className="flex flex-col gap-3">
                <textarea
                  value={twist}
                  onChange={(event) => setTwist(event.target.value)}
                  rows={3}
                  placeholder="the cars are shopping carts"
                  className={classNames(
                    'w-full p-3 rounded-lg resize-none outline-none',
                    'border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2',
                    'text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary',
                    'focus:border-bolt-elements-focus',
                  )}
                />
                {selection && (
                  <div className="p-3 rounded-lg bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor">
                    <div className="text-xs text-bolt-elements-textTertiary mb-1">We&apos;ll build</div>
                    <div className="text-sm text-bolt-elements-textPrimary">{summarizeSelection(selection)}</div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-between items-center">
            <button
              type="button"
              onClick={step === PLATFORM_STEP ? close : () => setStep(step - 1)}
              className="text-sm text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
            >
              {step === PLATFORM_STEP ? 'Cancel' : 'Back'}
            </button>

            <button
              type="button"
              disabled={!canAdvance}
              onClick={() => {
                if (step < STEPS.length - 1) {
                  setStep(step + 1);
                  return;
                }

                if (selection) {
                  complete(selection);
                }
              }}
              className={classNames(
                'px-4 py-2 rounded-lg text-sm font-medium transition-theme',
                canAdvance
                  ? 'bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text hover:bg-bolt-elements-button-primary-backgroundHover'
                  : 'bg-bolt-elements-background-depth-3 text-bolt-elements-textTertiary cursor-not-allowed',
              )}
            >
              {step === STEPS.length - 1 ? 'Build my game' : 'Next'}
            </button>
          </div>
        </div>
      </Dialog>
    </DialogRoot>
  );
}
