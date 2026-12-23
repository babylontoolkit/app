/**
 * Template pinning configuration (SPEC §4.4).
 *
 * Pinning is ON by default — that IS the §4.4 target: new projects mount a reviewed snapshot, not
 * whatever `main` says this second. The flag exists for the one workflow the pin genuinely obstructs:
 * developing the AppTemplate starter itself, where you want every push to reach the next new project
 * without promoting first.
 *
 * A rate/flag is config, never a hardcoded constant (CLAUDE.md conventions).
 */
import { env } from '~/lib/.server/env';
import type { GamePlatform } from '~/types/game-registry';
import { resolveGitHubToken } from './fetch';

export function isTemplatePinningEnabled(context?: unknown): boolean {
  const value = env(context, 'TEMPLATE_PINNING_ENABLED');

  // Unset = on. Only an explicit, deliberate "false"/"0"/"off" opts out.
  return !/^(false|0|off|no)$/i.test((value ?? '').trim());
}

/**
 * What to do about a platform whose starter nobody has stored yet, said the same way wherever it is refused.
 * @param platform - The platform row.
 * @returns One sentence naming both ways to load it.
 */
export function starterNotLoadedMessage(platform: GamePlatform): string {
  return `The ${platform.label} starter is not loaded. An admin can load it with Promote (Settings > Admin > Starter templates) or \`pnpm templates:load ${platform.id}\`.`;
}

/**
 * The server's GitHub token for reading the platform starters, which are private codewrx repositories.
 *
 * Deliberately never `VITE_GITHUB_ACCESS_TOKEN`: Vite puts every `VITE_*` value in the browser bundle, so a
 * token there would let any visitor clone the private starters.
 *
 * @param context - The request context that carries the environment.
 * @returns The token, or undefined when none is configured (only pinned or saved copies can be served then).
 */
export function getTemplateGitHubToken(context?: unknown): string | undefined {
  return resolveGitHubToken(env(context, 'GITHUB_API_KEY')) ?? resolveGitHubToken(env(context, 'GITHUB_TOKEN'));
}
