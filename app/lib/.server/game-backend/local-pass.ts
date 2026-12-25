/**
 * Keeps a Game Backend online while the App Builder runs on the developer's own computer (SPEC §4.15).
 *
 * A backend normally asks the App Builder for its pass. Supabase cannot reach `localhost`, so a backend set up
 * from there never gets one and every player call answers `backend_offline`. Here the App Builder makes the same
 * owner decision (`decideOwnerAccess`) and stores its answer itself, through the owner's Supabase connection.
 *
 * 🔴 It only ever makes a pass last longer. A backend may also be served by the live App Builder, whose plans this
 * computer does not know, so "no plan" here changes nothing: it never shortens a pass or takes a backend offline.
 */
import { getGameBackendStore } from './backends';
import { sqlLiteral, type BackendRequest } from './backend-request';
import { decideOwnerAccess } from './owner-access';
import { isLoopbackUrl } from '~/lib/.server/platform-urls';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.local-pass');

/** A pass is stored only when it adds at least this much time: 1 day, in seconds. */
export const LOCAL_PASS_MINIMUM_GAIN_SECONDS = 86_400;

/** What the backend may run on, as `codewrx_private.store_pass` takes it. */
export interface LocalPass {
  state: 'active' | 'notice';
  validForSeconds: number;
  noticeEndsAt: string | null;
}

/**
 * The SQL that stores a pass, unless the one already there lasts about as long or longer.
 * @param pass - What the owner's plan allows.
 * @returns One statement; it answers a row only when the pass was stored.
 */
export function localPassSql(pass: LocalPass): string {
  const validForSeconds = Math.floor(pass.validForSeconds);
  const noticeEndsAt = pass.noticeEndsAt ? `${sqlLiteral(pass.noticeEndsAt)}::timestamptz` : 'null';

  return `select codewrx_private.store_pass(${sqlLiteral(pass.state)}, ${validForSeconds}, ${noticeEndsAt})
   from codewrx_private.pass as pass
  where pass.id = 1
    and pass.valid_until < now() + make_interval(secs => ${validForSeconds - LOCAL_PASS_MINIMUM_GAIN_SECONDS});`;
}

/**
 * Stores or extends the pass of a backend this computer's App Builder set up. Does nothing when the App Builder has
 * a public address. Never throws: a failure is logged, and the next read of the panel tries again.
 * @param backend - The guarded request.
 * @param projectRef - The backend's Supabase project ref.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 */
export async function deliverLocalPass(
  backend: BackendRequest,
  projectRef: string,
  context: unknown,
  now: number = Date.now(),
): Promise<void> {
  if (!isLoopbackUrl(backend.appUrl)) {
    return;
  }

  try {
    const record = await getGameBackendStore(context).get(projectRef);

    if (!record) {
      return;
    }

    const access = await decideOwnerAccess(record.userId, context, now);

    if (access.state !== 'active' && access.state !== 'notice') {
      return;
    }

    const noticeEndsAt = access.state === 'notice' ? access.noticeEndsAt : null;
    const pass = { state: access.state, validForSeconds: access.validForSeconds, noticeEndsAt };
    const storedRows = await backend.api.runSql(projectRef, localPassSql(pass));

    if (storedRows.length > 0) {
      logger.info(`Stored the pass of project ${backend.project.id} from this computer`);
    }
  } catch (error) {
    logger.warn(`Could not store the pass of project ${backend.project.id}: ${(error as Error).message}`);
  }
}
