/**
 * The caller's published games (SPEC §4.8, §5).
 *
 *   GET  /api/published-games                                        → { games, maxBuildMb }
 *   POST /api/published-games  { dist, title?, description?,         → 201 { shareId, url, game, fileCount }
 *                                repositoryUrl?, submitToGallery?,
 *                                acknowledgeWarnings?, shareId? }
 *   POST /api/published-games  { intent: 'check-repository',         → { repositoryUrl }
 *                                repositoryUrl }
 *
 * The build (`npm run build`) runs in the user's browser — the server NEVER executes user code (§5) — and the
 * request carries that build and the card. Nothing else is read from it: a project's files sent along with it
 * are ignored and never stored.
 *
 * `shareId` shares a new version of a game the caller already owns; without it the build becomes a new game.
 * `submitToGallery` is Public (`true`) or Private (`false`, or absent) in our Gallery (D15).
 * With `ENABLE_PROJECT_SHARING` off a build is refused with 403 and nothing is stored (D2); checking a repository
 * still works. Sharing needs a VERIFIED user: an unverified account is the free-abuse vector (§5), and a public URL is
 * the most abusable thing here.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { FUNNEL_EVENTS, getMonitor } from '~/lib/.server/monitoring';
import { keepAlive } from '~/lib/.server/runtime/keep-alive';
import { runPublishingChecklist, type ChecklistResult } from '~/lib/.server/share/checklist';
import {
  checkCardRepository,
  gameErrorResponse,
  readCard,
  requireOwnedGame,
  toGameCard,
} from '~/lib/.server/share/game-routes';
import {
  GameRemovedError,
  isSharingEnabled,
  maxBuildBytes,
  maxPublishBodyBytes,
  publishBuild,
  withoutSourceMaps,
} from '~/lib/.server/share/publish';
import { getPublishedGameStore } from '~/lib/.server/share/published-games';
import { checkRepositoryAddress } from '~/lib/.server/share/repository-check';
import { requireVerifiedUser, type AuthUser } from '~/lib/.server/supabase/auth';
import type { PublishedGamesResponse } from '~/types/published-game';

const BYTES_PER_MB = 1024 * 1024;

function maxBuildMb(context: unknown): number {
  return Math.round(maxBuildBytes(context) / BYTES_PER_MB);
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const games = await getPublishedGameStore(context).listByOwner(user.id);

    return json<PublishedGamesResponse>({
      games: games.map((game) => toGameCard(game, context)),
      maxBuildMb: maxBuildMb(context),
    });
  } catch (error) {
    return gameErrorResponse(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);

    if (request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    // Cheap early reject: a request over the ceiling is never parsed into memory.
    if (Number(request.headers.get('content-length') || '0') > maxPublishBodyBytes(context)) {
      return json(
        { error: true, message: `That build is too large to share. The limit is ${maxBuildMb(context)} MB.` },
        { status: 413 },
      );
    }

    const body = await request.json<Record<string, unknown> | null>().catch(() => null);

    if (body?.intent === 'check-repository') {
      const address = typeof body.repositoryUrl === 'string' ? body.repositoryUrl : '';

      return json({ repositoryUrl: await checkRepositoryAddress({ userId: user.id, address }, context) });
    }

    return await publish(user, body ?? {}, context);
  } catch (error) {
    return gameErrorResponse(error);
  }
}

/** The checklist's refusal, or `undefined` when the build may be published. */
function refuseByChecklist(checklist: ChecklistResult, acknowledged: boolean): Response | undefined {
  // A blocking finding (a secret) is a refusal, never a warning the user can wave past.
  if (!checklist.ok) {
    return json(
      { error: true, message: 'This game cannot be shared yet.', findings: checklist.findings },
      { status: 422 },
    );
  }

  const warnings = checklist.findings.filter((finding) => finding.level === 'warning');

  // Warnings are the user's call — but they must SEE them once before we proceed.
  if (warnings.length > 0 && !acknowledged) {
    return json({ error: true, needsAcknowledgement: true, findings: warnings }, { status: 409 });
  }

  return undefined;
}

/** The refusal while sharing is turned off (D2). Deploying to the user's own hosting is not affected. */
const SHARING_OFF_MESSAGE =
  'Sharing on codewrx.games is turned off. You can still deploy your game to your own hosting.';

/**
 * Store a build as a new game or a new version, after every check. With sharing turned off nothing is read
 * or stored (D2); a direct call is refused exactly like the button would be.
 */
async function publish(user: AuthUser, body: Record<string, unknown>, context: unknown): Promise<Response> {
  if (!isSharingEnabled(context)) {
    return json({ error: true, message: SHARING_OFF_MESSAGE, isRetryable: false }, { status: 403 });
  }

  const replaced = typeof body.shareId === 'string' ? await requireOwnedGame(user, body.shareId, context) : undefined;

  if (replaced?.removedAt) {
    throw new GameRemovedError();
  }

  if (!body.dist || typeof body.dist !== 'object') {
    return json({ error: true, message: 'Sharing needs a built project (dist).' }, { status: 400 });
  }

  const dist = withoutSourceMaps(body.dist as SerializedFileMap);

  if (Object.keys(dist).length === 0) {
    return json(
      { error: true, message: 'Your build produced no files, so there is nothing to share.' },
      { status: 400 },
    );
  }

  const typedCard = readCard(body);
  const checklist = runPublishingChecklist(dist);
  const refusal = refuseByChecklist(checklist, body.acknowledgeWarnings === true);

  if (refusal) {
    return refusal;
  }

  // Last of the checks, because it downloads a repository. Nothing has been written yet.
  const card = await checkCardRepository({ card: typedCard, userId: user.id, game: replaced }, context);

  /*
   * Kept alive past a closed tab: the production runtime drops a request's work when its client leaves, which
   * would stop an upload half way with nothing left running to put the old game back.
   */
  const { game, fileCount } = await keepAlive(
    context,
    publishBuild({ ...card, userId: user.id, game: replaced, dist, soloLaunch: checklist.soloLaunchRequired }, context),
    'publish',
  );

  const monitor = getMonitor(context);

  if (!replaced) {
    monitor.track(FUNNEL_EVENTS.FIRST_PLAYABLE, { userId: user.id, shareId: game.shareId });
  }

  monitor.track(FUNNEL_EVENTS.SHARE_PUBLISHED, {
    userId: user.id,
    shareId: game.shareId,
    gallery: card.submitToGallery === true,
  });

  const published = toGameCard(game, context);

  return json({ shareId: game.shareId, url: published.url, game: published, fileCount }, { status: 201 });
}
