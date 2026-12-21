/**
 * What deleting a project removes from CODEWRX Player Services (codewrx-player-services D14).
 *
 * A project's game lives in two places: the registry row that maps the project to its game key, and the game in the
 * Player Services store with its boards, scores, agreements and sessions. Both go when the project goes.
 *
 * 🔴 Nothing here may stop a delete. A fault is logged and monitored, and the project is still deleted. The
 * registry row goes even when the store could not be reached, so a deleted project's game key stops answering at
 * once; the report names the game key, which is what the operator script needs to remove the store's copy.
 */
import { readPlayerServicesConfig } from './config';
import { getPlayerServicesGameStore } from './games';
import { deleteStoreGame } from './store';
import { getMonitor } from '~/lib/.server/monitoring';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('player-services.cleanup');

/** The monitoring scope of a game that could not be removed. */
const DELETE_GAME_SCOPE = 'player-services.delete-game';

/**
 * Removes a project's game from the store and from the registry. A project that never had a game is left alone.
 *
 * @param projectId - A project the caller has proven is the user's.
 * @param context - The Remix load context.
 * @returns Nothing. Never throws: a failure is logged and sent to monitoring under
 *   `player-services.delete-game`.
 */
export async function deleteGameOfProject(projectId: string, context: unknown): Promise<void> {
  try {
    const registry = getPlayerServicesGameStore(context);
    const game = await registry.getByProject(projectId);

    if (game === null) {
      return;
    }

    await removeGameFromStore(game.gameKey, projectId, context);
    await registry.remove(game.gameKey);
  } catch (error) {
    reportDeleteFailure(error, projectId, context);
  }
}

/**
 * Removes a game from the store, when this server has Player Services settings. A store that refuses or cannot be
 * reached is reported and not thrown, so the registry row is still removed.
 *
 * @param gameKey - The game.
 * @param projectId - The project being deleted, for the report.
 * @param context - The Remix load context.
 */
async function removeGameFromStore(gameKey: string, projectId: string, context: unknown): Promise<void> {
  const config = readPlayerServicesConfig(context);

  if (config === null) {
    return;
  }

  const removed = await deleteStoreGame(config, gameKey);

  if (!removed.ok) {
    reportDeleteFailure(new Error(`The store did not remove game ${gameKey}: ${removed.code}`), projectId, context);
  }
}

/**
 * Logs a failed removal and sends it to monitoring.
 *
 * @param error - What went wrong.
 * @param projectId - The project being deleted.
 * @param context - The Remix load context.
 */
function reportDeleteFailure(error: unknown, projectId: string, context: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);

  logger.error(`Could not remove the Player Services game of project ${projectId}: ${reason}`);
  getMonitor(context).captureException(error, { scope: DELETE_GAME_SCOPE, tags: { projectId } });
}
