/**
 * Deleting a project forgets what the platform knows about it (SPEC §4.5.4d, §4.8, §5).
 *
 * The project itself is a folder on the user's computer, and the browser removes or keeps that. What is here
 * is its record, the AI sessions of its chats, its render records, its VM and its CODEWRX Player Services game,
 * and whatever an older version of the app had stored. `DELETE /api/projects/:id` and account deletion (§4.5.1)
 * share this one function: two lists of the same deletes would diverge, and the second caller would leave data
 * behind while reporting success.
 *
 * `delete-leaves-nothing.spec.ts` drives the ROUTE and asserts the property (after a delete, storage
 * holds nothing belonging to that project), so it covers this module too.
 */
import { assertDeleteSettled, settleBeforeDelete } from '~/lib/.server/agent-managed/delete-settle';
import { getChatIndex } from './chat-index';
import { getProjectStore } from './store';
import { deleteSandbox } from '~/lib/.server/sandbox/service';
import { mediaTaskPrefix } from '~/lib/.server/media/store';
import { getObjectStore } from '~/lib/.server/storage';
import { getMonitor } from '~/lib/.server/monitoring';
import { deleteGameOfProject } from '~/lib/.server/player-services/cleanup';
import { createScopedLogger } from '~/utils/logger';
import type { Project } from './types';

const logger = createScopedLogger('projects.purge');

export interface PurgeProjectOptions {
  /** The verified owner. Already asserted by the caller — this function does NOT check ownership. */
  userId: string;

  context?: unknown;
}

/**
 * Delete every stored object whose key starts with `prefix`.
 * @param prefix - A folder of keys, ending in `/`.
 */
export async function deleteEverythingUnder(prefix: string, context?: unknown): Promise<void> {
  const objects = getObjectStore(context);

  for (const object of await objects.list(prefix)) {
    await objects.delete(object.key);
  }
}

/**
 * Forget the project's render records (§4.16): each holds the user's prompt until the browser confirms that
 * the file is saved, so an unconfirmed one would outlive the project that asked for it.
 *
 * Only after the settlement above. The charge itself is a `generations` row and a ledger row, which stay.
 */
async function deleteMediaTasks(projectId: string, context?: unknown): Promise<void> {
  await deleteEverythingUnder(mediaTaskPrefix(projectId), context);
}

/**
 * Delete what an older version of the app stored for this project: its conversations, its recovery copy and the
 * copy other people could remix. Nothing writes or reads these any more, but a server that was upgraded keeps
 * them until their project is deleted. Remove this when no such server is left.
 */
async function deleteOldCopies(projectId: string, context?: unknown): Promise<void> {
  const objects = getObjectStore(context);

  await deleteEverythingUnder(`messages/${projectId}/`, context);

  for (const folder of ['messages', 'working', 'seeds']) {
    await objects.delete(`${folder}/${projectId}.json`);
  }
}

/**
 * Delete one conversation that an older version of the app stored. See `deleteOldCopies`.
 * @param projectId - A project the caller has proven is the user's.
 * @param chatId - A valid server chat id: it becomes part of a storage key.
 */
export async function deleteOldChatCopy(projectId: string, chatId: string, context?: unknown): Promise<void> {
  await getObjectStore(context).delete(`messages/${projectId}/${chatId}.json`);
}

/**
 * Reap one project: stored data first, row second, every time.
 *
 * A published game is NOT the project's (§4.8): it has its own record and its own files, and it stays
 * online until its owner takes it offline, staff remove it, or the account is deleted.
 *
 * The project id is the ONLY handle on what is stored for it: every key is derived from it. Delete the row
 * first and a failure here strands the rest with nothing left that can name it.
 */
export async function purgeProject(project: Project, options: PurgeProjectOptions): Promise<void> {
  const { userId, context } = options;

  /*
   * 🔴 SETTLE FIRST (no-unbilled-usage D4). The chat index rows hold every managed session id and cost
   * cursor of this project, and they are removed below (and by the project row's cascade): a session
   * still running, or with usage past its cursor, would never be billed. Interrupts, settles and archives
   * each session, and settles any `running` legacy row of the project. Never throws; a settlement that
   * cannot complete leaves a durable orphan record for the billing sweep. Account deletion purges every
   * project through here, so it is covered too.
   */
  /*
   * R1-b: refused (retryable 503, nothing deleted) when a session's billing could not be secured — the chat
   * rows about to go are the only record of it. Account deletion re-runs cleanly (purged projects drop out).
   */
  assertDeleteSettled(await settleBeforeDelete({ userId, projectId: project.id, context }), 'Deleting this project');

  // Unconditional: deleting what is not there is a no-op, and the local chat index has no cascade.
  await getChatIndex(context).removeByProject(project.id);
  await deleteMediaTasks(project.id, context);
  await deleteOldCopies(project.id, context);

  /*
   * The project's VM (migration 0013). Same orphan rule as the bytes above, with money attached: the
   * sandbox id lives ONLY on this row, so deleting the row without reaping the VM leaves a machine that
   * bills by the second and that no panel we have can name. That is the exact "bytes outliving the
   * record that named them" failure the rest of this function exists to prevent — the legacy per-user
   * registry produced a fleet of them, which is what `scripts/sweep-legacy-sandboxes.mjs` is for.
   *
   * Best-effort, per `deleteSandbox`'s own contract: a provider outage must not make a project
   * undeletable, and the user pressed Delete. But NOT swallowed — an orphan is a bill nobody sees, so
   * the failure is logged AND monitored (§5A) rather than caught into silence.
   */
  if (project.sandboxId) {
    try {
      await deleteSandbox(project.sandboxId, context, { userId, projectId: project.id });
    } catch (error) {
      logger.warn(
        `Could not delete sandbox ${project.sandboxId} for project ${project.id}: ${(error as Error)?.message}`,
      );
      getMonitor(context).captureException(error, {
        scope: 'sandbox.delete-project',
        userId,
        tags: { projectId: project.id, sandboxId: project.sandboxId },
      });
    }
  }

  /*
   * The project's CODEWRX Player Services game (codewrx-player-services D14): its registry row and, in the
   * Player Services store, its boards, scores, agreements and sessions. Never throws: a store that cannot be
   * reached is logged and monitored (`player-services.delete-game`) and never blocks the delete.
   */
  await deleteGameOfProject(project.id, context);

  /*
   * The row goes last. The flat creation charge is NOT given back (owner, 2026-12-12): it paid for the
   * private starter's files, and a refund here let someone keep the template and get the credits back.
   */
  await getProjectStore(context).delete(project.id);
}
