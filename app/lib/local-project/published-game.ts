/**
 * Taking a project's public game offline (SPEC §4.8) — the one call behind the *Also take the game offline*
 * choice when a project is deleted. The server does not know which project a game came from; the project's
 * folder does (`publishedShareId` in `.btk/project.json`).
 */
import { takePublishedGameOffline } from '~/lib/share/published-games-client';

/**
 * Take the game offline. Asking twice is harmless.
 * @throws An `Error` with a sentence for the user when the game is still online.
 */
export function takeGameOffline({ shareId }: { shareId: string }): Promise<void> {
  return takePublishedGameOffline(shareId);
}
