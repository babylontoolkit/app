/**
 * Guided Tour compile step (SPEC §4.7, spec/wizard-config.md).
 *
 * The wizard's whole purpose is keeping a non-developer's FIRST generation on well-trodden ground:
 * every checkbox compiles to a fragment naming the built-in Toolkit system that fulfils it, so the
 * model is pointed at the batteries-included path instead of inventing one. A checkbox that produces
 * broken code is worse than no checkbox — which is why `backing` is required on every mechanic and
 * why the config is validated rather than trusted.
 */
import wizardConfig from '~/config/wizard.json';
import type { GamePlatformId, GameRegistryEntry } from '~/types/game-registry';
import { findRegistryEntry } from './entries';
import { DEFAULT_GAME_PLATFORM, isGamePlatformId, platformOfEntry } from './platforms';

export interface WizardMechanic {
  id: string;
  label: string;
  fragment: string;
  backing: string;

  /** Gate (e.g. `gameBackend`) — hidden until the requirement is met. */
  requires?: string;

  /**
   * The game platforms this mechanic is offered on. Absent means every platform. A mechanic whose
   * `backing` is a Babylon Toolkit system lists `babylonjs` only: on ThreeJS, Unreal Engine or Unity Engine its
   * fragment would point the model at a system the project does not have.
   */
  platforms?: GamePlatformId[];
}

export interface WizardVibe {
  id: string;
  label: string;
  description: string;
  fragment: string;
}

export interface WizardGenre {
  registryId: string;
  card: string;
  mechanics: WizardMechanic[];
}

export interface WizardConfig {
  version: number;
  preamble: string;
  vibes: WizardVibe[];
  crossGenre: WizardMechanic[];
  genres: WizardGenre[];
}

export const WIZARD_CONFIG = wizardConfig as unknown as WizardConfig;

export interface WizardSelection {
  entry: GameRegistryEntry;
  vibeId?: string;
  mechanicIds: string[];
  twist?: string;
}

/**
 * The platform a registry id belongs to, read from the bundled registry. An id it does not know is a
 * new project on the App Builder's default platform (BabylonJS); a known entry without a platform is
 * still BabylonJS (`platformOfEntry`).
 * @param registryId - A registry entry id.
 * @returns The entry's platform.
 */
function platformOfRegistryId(registryId: string): GamePlatformId {
  const entry = findRegistryEntry(registryId);

  return entry ? platformOfEntry(entry) : DEFAULT_GAME_PLATFORM;
}

/**
 * Every mechanic offered for a genre on a platform: its own, plus the cross-genre toggles, keeping
 * only those offered on that platform (Toolkit-backed mechanics are BabylonJS-only).
 * @param registryId - The genre's registry entry id.
 * @param config - The wizard config; the bundled one by default.
 * @param platform - The project's game platform; by default the entry's own platform.
 * @returns The mechanics to offer, genre-specific first.
 */
export function mechanicsFor(
  registryId: string,
  config: WizardConfig = WIZARD_CONFIG,
  platform: GamePlatformId = platformOfRegistryId(registryId),
): WizardMechanic[] {
  const genre = config.genres.find((entry) => entry.registryId === registryId);
  const offeredOnPlatform = (mechanic: WizardMechanic) => !mechanic.platforms || mechanic.platforms.includes(platform);

  return [...(genre?.mechanics ?? []), ...config.crossGenre].filter(offeredOnPlatform);
}

/**
 * Compile the four steps into the first user message.
 *
 * The user never sees this text — they see a friendly summary card. It is stored on the message so a
 * bad first generation can be traced back to the fragment that caused it.
 */
export function compileWizardPrompt(selection: WizardSelection, config: WizardConfig = WIZARD_CONFIG): string {
  const { entry, vibeId, mechanicIds, twist } = selection;

  const vibe = config.vibes.find((candidate) => candidate.id === vibeId);
  const available = mechanicsFor(entry.id, config, platformOfEntry(entry));
  const chosen = mechanicIds
    .map((id) => available.find((mechanic) => mechanic.id === id))
    .filter((mechanic): mechanic is WizardMechanic => Boolean(mechanic));

  const parts = [config.preamble, '', `This is a ${entry.title.toLowerCase()} game.`];

  if (vibe) {
    parts.push('', vibe.fragment);
  }

  if (chosen.length > 0) {
    parts.push('', 'Features to build:', ...chosen.map((mechanic, index) => `${index + 1}. ${mechanic.fragment}`));
  }

  if (twist?.trim()) {
    parts.push('', `The twist that makes this game its own: ${twist.trim()}`);
  }

  return parts.join('\n');
}

/** The friendly summary shown in place of the compiled prompt. */
export function summarizeSelection(selection: WizardSelection, config: WizardConfig = WIZARD_CONFIG): string {
  const available = mechanicsFor(selection.entry.id, config, platformOfEntry(selection.entry));
  const labels = selection.mechanicIds
    .map((id) => available.find((mechanic) => mechanic.id === id)?.label)
    .filter(Boolean);

  const vibe = config.vibes.find((candidate) => candidate.id === selection.vibeId);

  return [
    selection.entry.title,
    vibe?.label,
    labels.length > 0 ? labels.join(', ') : undefined,
    selection.twist?.trim() ? `“${selection.twist.trim()}”` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Validate the config against the registry (spec/wizard-config.md: "validated at boot; ids unique,
 * registryIds exist in game_registry, fragments non-empty").
 *
 * Returns problems rather than throwing: a bad wizard config must never take down the New Project
 * screen, which has two other entry paths that do not depend on it.
 */
export function validateWizardConfig(config: WizardConfig, entries: GameRegistryEntry[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const genre of config.genres) {
    if (!entries.some((entry) => entry.id === genre.registryId)) {
      problems.push(`Genre "${genre.registryId}" has no matching game_registry entry.`);
    }

    for (const mechanic of genre.mechanics) {
      const key = `${genre.registryId}:${mechanic.id}`;

      if (seen.has(key)) {
        problems.push(`Duplicate mechanic id "${mechanic.id}" in ${genre.registryId}.`);
      }

      seen.add(key);

      if (!mechanic.fragment.trim()) {
        problems.push(`Mechanic "${mechanic.id}" has an empty fragment.`);
      }

      if (!mechanic.backing?.trim()) {
        problems.push(`Mechanic "${mechanic.id}" names no backing Toolkit system.`);
      }
    }
  }

  for (const mechanic of [...config.crossGenre, ...config.genres.flatMap((genre) => genre.mechanics)]) {
    for (const platform of mechanic.platforms ?? []) {
      if (!isGamePlatformId(platform)) {
        problems.push(`Mechanic "${mechanic.id}" names an unknown game platform "${platform}".`);
      }
    }
  }

  for (const vibe of config.vibes) {
    if (!vibe.fragment.trim()) {
      problems.push(`Vibe "${vibe.id}" has an empty fragment.`);
    }
  }

  return problems;
}
