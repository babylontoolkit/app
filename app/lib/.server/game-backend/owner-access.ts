/**
 * The one decision of whether a codewrx account's paid services keep running (codewrx-api-key D2, D3, D5).
 *
 * Game Backend passes (`pass-issuer.ts`) and developer API key checks (`api-keys/key-check.ts`) both ask this
 * function, so a backend and a key of the same owner can never be given different answers. The rule:
 *
 * - An active monthly plan (`checkPlanAccess` = `allowed`, admins included) is `active` for `PASS_VALID_SECONDS`,
 *   and clears any open notice: renewing restores everything at the next check.
 * - No plan opens the 14-day notice of an ended plan (or reads the open one): `notice` until it ends, valid no
 *   longer than the notice, then `refused`.
 * - A plan that cannot be read is `retry`.
 *
 * 🔴 A fault on our side is never `refused`: a refusal takes live games and game servers offline. A notice store
 * that cannot be read or written throws, and every caller turns that into `retry` too.
 */
import { clearOpenNotice, readOpenNotice } from './notices';
import { checkPlanAccess } from './plan-access';

/** How long a pass lasts while the plan is active: 7 days, in seconds. */
export const PASS_VALID_SECONDS = 604800;

const MS_PER_SECOND = 1000;

/** What an owner's services get now. */
export type OwnerAccess =
  | { state: 'active'; validForSeconds: number }
  | { state: 'notice'; validForSeconds: number; noticeEndsAt: string }
  | { state: 'refused' }
  | { state: 'retry' };

/**
 * Decides what an owner's paid services get now.
 *
 * @param ownerId - An account id the server established itself (from a backend record or a key), never one a
 *   caller sent.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `active` or `notice` with how long a pass may last; `refused` after the notice; `retry` on a fault.
 * @throws When the notice store cannot be read or written (callers answer `retry`).
 */
export async function decideOwnerAccess(ownerId: string, context: unknown, now: number): Promise<OwnerAccess> {
  const access = await checkPlanAccess(ownerId, context);

  if (access === 'unavailable') {
    return { state: 'retry' };
  }

  if (access === 'allowed') {
    await clearOpenNotice(ownerId, context, now);

    return { state: 'active', validForSeconds: PASS_VALID_SECONDS };
  }

  const notice = await readOpenNotice(ownerId, context, { openIfMissing: true, now });
  const msUntilOffline = notice ? Date.parse(notice.offlineAt) - now : 0;

  if (!notice || msUntilOffline <= 0) {
    return { state: 'refused' };
  }

  const validForSeconds = Math.min(PASS_VALID_SECONDS, Math.floor(msUntilOffline / MS_PER_SECOND));

  return { state: 'notice', validForSeconds, noticeEndsAt: notice.offlineAt };
}
