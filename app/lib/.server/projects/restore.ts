/**
 * Puts a project's lost server records back under their old ids (SPEC §4.5.4d).
 *
 * A project is a folder on the user's computer and a small record here. On a local App Builder the records are JSON
 * files in the platform's data folder, and that folder can be deleted, moved or replaced. Without its record the
 * project reads as another account's, and its game's key is unknown to CODEWRX Player Services, so sign-in and
 * leaderboards stop.
 *
 * 🔴 **Local mode only.** With accounts, a 404 also means "somebody else's", and a record made from what a folder
 * says would hand that project to whoever holds a copy of the folder. A local App Builder has one user, so an id it
 * minted and does not know can only be a record it lost. Hosted ids are UUIDs and never match `LOCAL_PROJECT_ID_PATTERN`.
 */
import { NotFoundError, requireOwnedProject } from './ownership';
import { FsProjectStore, getProjectStore } from './store';
import type { Project } from './types';
import { getGameBackendStore } from '~/lib/.server/game-backend/backends';
import { restoreGameOfProject } from '~/lib/.server/player-services/games';
import { isSupabaseConfigured } from '~/lib/.server/supabase/client';
import type { AuthUser } from '~/lib/.server/supabase/auth';
import { IMPORT_ORIGIN, IMPORT_TEMPLATE_ID } from '~/lib/registry/import-origin';
import { isGamePlatformId } from '~/lib/registry/platforms';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('project-restore');

/** An id `FsProjectStore` made: `prj_`, a 14-digit time and up to 8 random characters. */
const LOCAL_PROJECT_ID_PATTERN = /^prj_\d{14}_[a-z0-9]{1,8}$/;

/** What the project's folder says about it. It comes from the browser, so every field is checked before it is used. */
export interface RestoreFacts {
  templateId?: unknown;
  platform?: unknown;
  createdAt?: unknown;

  /** The Supabase project ref of its Game Backend; kept only when this server has that backend's record. */
  supabaseRef?: unknown;

  /** The settings file's `playerServices`: the game key, and the App Builder that made it. */
  playerServices?: unknown;

  /** The settings file's `enabled`. */
  gameServicesEnabled?: unknown;
}

/**
 * Restores the record of a project this local App Builder no longer knows, and its game key.
 * A project that still has its record is answered unchanged, so asking twice is safe.
 *
 * @param user - Who asks.
 * @param projectId - The id in the project's folder.
 * @param facts - What the folder says about the project.
 * @param context - The Remix load context.
 * @returns The project.
 * @throws NotFoundError when accounts are in use, for an id this App Builder never makes, and for another user's
 *   project: the same answer a read gives.
 */
export async function restoreLocalProject(
  user: AuthUser,
  projectId: string,
  facts: RestoreFacts,
  context: unknown,
): Promise<Project> {
  const store = getProjectStore(context);
  const isLocalServer = user.isLocal && !isSupabaseConfigured(context) && store instanceof FsProjectStore;

  if (!isLocalServer || !LOCAL_PROJECT_ID_PATTERN.test(projectId)) {
    throw new NotFoundError('That project does not exist.');
  }

  if (await store.get(projectId)) {
    return requireOwnedProject(user, projectId, context);
  }

  const gameBackendRef = await knownBackendRef(facts.supabaseRef, user.id, context);
  const project = await store.restore({
    id: projectId,
    userId: user.id,
    templateId: typeof facts.templateId === 'string' && facts.templateId ? facts.templateId : IMPORT_TEMPLATE_ID,
    ...(isGamePlatformId(facts.platform) ? { platform: facts.platform } : {}),
    origin: IMPORT_ORIGIN,
    ...(gameBackendRef ? { gameBackendRef } : {}),
    createdAt: dateOrNow(facts.createdAt),
  });

  logger.warn(`Project ${projectId} had no record on this App Builder. It was registered again from its folder.`);

  const gameKey = localGameKeyOf(facts.playerServices);

  if (gameKey) {
    await restoreGameOfProject(project, user, context, {
      gameKey,
      gameServicesEnabled: facts.gameServicesEnabled === true,
    });
  }

  return project;
}

/**
 * A Game Backend ref the folder names, when this server's own record says it is this user's. A file from the browser
 * proves nothing by itself; without the record the developer connects the backend again in the panel.
 */
async function knownBackendRef(supabaseRef: unknown, userId: string, context: unknown): Promise<string | undefined> {
  if (typeof supabaseRef !== 'string' || !/^[a-z0-9]+$/.test(supabaseRef)) {
    return undefined;
  }

  const backend = await getGameBackendStore(context).get(supabaseRef);

  return backend?.userId === userId ? supabaseRef : undefined;
}

/** The key in a settings file, when a local App Builder wrote it. A hosted App Builder's key is not ours to keep. */
function localGameKeyOf(playerServices: unknown): string | undefined {
  if (typeof playerServices !== 'object' || playerServices === null) {
    return undefined;
  }

  const { gameKey, url } = playerServices as { gameKey?: unknown; url?: unknown };
  const isLocalAddress = typeof url === 'string' && /^http:\/\/localhost(?::\d{1,5})?\/?$/.test(url);

  return isLocalAddress && typeof gameKey === 'string' ? gameKey : undefined;
}

function dateOrNow(value: unknown): string {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;

  return new Date(Number.isNaN(time) ? Date.now() : time).toISOString();
}
