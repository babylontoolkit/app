/**
 * A project's Game Backend: read its live status, plan and apply setup, and manage it (supabase-game-backend T5).
 *
 *   GET  /api/projects/:id/backend?gameId=<id>                         → BackendStatus
 *   POST /api/projects/:id/backend { action: 'plan', supabaseRef, gameId, gameName }            → SetupPlan
 *   POST /api/projects/:id/backend { action: 'apply', supabaseRef, gameId, gameName, answers }  → BackendStatus
 *   POST /api/projects/:id/backend { action: 'disconnect' }                                     → BackendStatus
 *   POST /api/projects/:id/backend { action: 'delete-data', gameId, confirmGameId }             → { deleted }
 *   POST /api/projects/:id/backend { action: 'rename', gameId, gameName }                       → BackendStatus
 *   POST /api/projects/:id/backend { action: 'link-copy', sourceProjectId }                     → { linked }
 *
 * Every route reads and changes only THIS project's backend. Reading needs a signed-in owner (404 for anyone
 * else) and, once the project has a backend, Supabase access; every change but `plan` also needs an active plan
 * (403 `plan_required`). The server keeps no game ID: the browser sends the one in its committed settings.
 * `link-copy` (T10) gives a duplicate the original's backend: it needs only the signed-in owner of both projects.
 *
 * Every `BackendStatus` also carries the project's CODEWRX Player Services (codewrx-player-services D14): reading
 * the status is what makes a project's game key the first time. On an App Builder running on the developer's own
 * computer, reading it also keeps the backend's pass fresh (`local-pass.ts`).
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  requireBackendRef,
  requireBackendRequest,
  sqlLiteral,
  withAccessCookie,
  type BackendProject,
  type BackendRequest,
  type BackendRouteArgs,
} from '~/lib/.server/game-backend/backend-request';
import { getGameBackendStore } from '~/lib/.server/game-backend/backends';
import { deliverLocalPass } from '~/lib/.server/game-backend/local-pass';
import { payingPlayerReaderOf, readBackendPlanState } from '~/lib/.server/game-backend/notices';
import { applySetup, planSetup } from '~/lib/.server/game-backend/setup';
import { notSetUpStatus, readBackendStatus, readPlayerServicesStatus } from '~/lib/.server/game-backend/status';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { getProjectStore } from '~/lib/.server/projects/store';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { isValidGameId } from '~/lib/game-backend/game-id';
import type { SetupAnswer, SetupQuestion } from '~/lib/game-backend/project-settings';

/** The longest display name of a game, in characters. */
const MAXIMUM_GAME_NAME_LENGTH = 100;

/** The body of a POST. */
interface BackendActionBody {
  action?: string;
  supabaseRef?: string;
  gameId?: string;
  gameName?: string;
  confirmGameId?: string;
  sourceProjectId?: string;
  answers?: Partial<Record<SetupQuestion['id'], SetupAnswer>>;
}

/**
 * The route's two walls: a verified session, then ownership (404 for someone else's or a deleted project).
 * @param args - The route arguments.
 * @returns The arguments with the owner and project attached.
 */
async function withOwner(
  args: LoaderFunctionArgs | ActionFunctionArgs,
): Promise<BackendRouteArgs & { owner: BackendProject }> {
  const user = await requireVerifiedUser(args.request, args.context);
  const project = await requireOwnedProject(user, args.params.projectId ?? '', args.context);

  return { request: args.request, params: args.params, context: args.context, owner: { user, project } };
}

/**
 * GET: the project's live status. A project without a backend is answered without asking Supabase.
 */
export async function loader(args: LoaderFunctionArgs) {
  try {
    const owned = await withOwner(args);
    const { user, project } = owned.owner;

    if (!project.gameBackendRef) {
      const reader = payingPlayerReaderOf(args.request, args.context);
      const plan = await readBackendPlanState(user.id, args.context, Date.now(), reader);
      const appUrl = appUrlForRequest(args.request, args.context);
      const playerServices = await readPlayerServicesStatus(project, user, appUrl, args.context, Date.now());

      return withAccessCookie(json(notSetUpStatus(project.id, plan, playerServices)), {
        setCookie: reader.setCookie(),
      });
    }

    const backend = await requireBackendRequest(owned, 'view');
    const gameId = new URL(args.request.url).searchParams.get('gameId');

    await deliverLocalPass(backend, project.gameBackendRef, args.context);

    return withAccessCookie(json(await readBackendStatus(backend, args.context, { gameId })), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * POST: one of the actions in the file header.
 */
export async function action(args: ActionFunctionArgs) {
  try {
    if (args.request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const owned = await withOwner(args);
    const body = (await args.request.json().catch(() => ({}))) as BackendActionBody;

    return await answerAction(owned, body);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * Runs one action.
 * @param args - The route arguments.
 * @param body - The POST body.
 * @returns The answer.
 * @throws BackendRefusal (400 `action_unknown`) for an action this route does not have.
 */
async function answerAction(
  args: BackendRouteArgs & { owner: BackendProject },
  body: BackendActionBody,
): Promise<Response> {
  switch (body.action) {
    case 'link-copy':
      return linkCopy(args, body);
    case 'plan': {
      const backend = await requireBackendRequest(args, 'view');
      return withAccessCookie(json(await planSetup(backend, body, args.context)), backend);
    }
    case 'apply': {
      const backend = await requireBackendRequest(args, 'change');
      return withAccessCookie(json(await applySetup(backend, body, args.context)), backend);
    }
    case 'disconnect':
      return disconnect(await requireBackendRequest(args, 'change'), args.context);
    case 'delete-data':
      return deleteGameData(await requireBackendRequest(args, 'change'), body);
    case 'rename':
      return rename(await requireBackendRequest(args, 'change'), body, args.context);
    default:
      throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
  }
}

/**
 * Gives a duplicate the original's backend (D38, T10): this project's row takes the source project's
 * `gameBackendRef`. Only between the caller's own projects — needs no Supabase access and no plan, because nothing
 * in Supabase changes.
 * @param args - The route arguments with this project's owner.
 * @param body - `sourceProjectId`: the project that was duplicated.
 * @returns `{ linked }`: whether the copy now has a backend.
 * @throws NotFoundError (404) when the source is missing, deleted or someone else's.
 */
async function linkCopy(
  args: BackendRouteArgs & { owner: BackendProject },
  body: BackendActionBody,
): Promise<Response> {
  const { user, project } = args.owner;
  const source = await requireOwnedProject(user, body.sourceProjectId ?? '', args.context);

  await getProjectStore(args.context).update(project.id, { gameBackendRef: source.gameBackendRef });

  return json({ linked: source.gameBackendRef !== undefined });
}

/**
 * The game ID a body names, checked.
 * @param gameId - The body's `gameId`.
 * @returns The game ID.
 * @throws BackendRefusal (400 `game_id_invalid`).
 */
function requireGameId(gameId: unknown): string {
  if (typeof gameId !== 'string' || !isValidGameId(gameId)) {
    throw new BackendRefusal(400, 'game_id_invalid', 'This project has no valid game ID.');
  }

  return gameId;
}

/**
 * Forgets this project's backend: only its own row changes, nothing in Supabase does. The `game_backends` row
 * stays while another project of this developer uses the same Supabase project, and is removed otherwise.
 * @param backend - The guarded request.
 * @param context - The Remix load context.
 * @returns The project's status, now without a backend.
 */
async function disconnect(backend: BackendRequest, context: unknown): Promise<Response> {
  const projectRef = requireBackendRef(backend.project);
  const projects = getProjectStore(context);

  await projects.update(backend.project.id, { gameBackendRef: undefined });

  const stillUsed = (await projects.listByUser(backend.user.id)).some(
    (project) => project.gameBackendRef === projectRef,
  );
  const record = await getGameBackendStore(context).get(projectRef);

  if (!stillUsed && record?.userId === backend.user.id) {
    await getGameBackendStore(context).remove(projectRef);
  }

  const plan = await readBackendPlanState(backend.user.id, context, Date.now(), backend.api);

  // The project as it is now, so its game stops naming the backend it just left.
  const disconnectedProject = { ...backend.project, gameBackendRef: undefined };
  const playerServices = await readPlayerServicesStatus(
    disconnectedProject,
    backend.user,
    backend.appUrl,
    context,
    Date.now(),
  );

  return withAccessCookie(json(notSetUpStatus(backend.project.id, plan, playerServices)), backend);
}

/**
 * Deletes this game's player data (D62) once the developer typed its game ID. Player accounts, payment records
 * and the game ID itself stay.
 * @param backend - The guarded request.
 * @param body - `gameId` (from the project's settings) and `confirmGameId` (what the developer typed).
 * @returns `{ deleted }`: the rows deleted per table.
 * @throws BackendRefusal (400 `confirmation_mismatch`) when the typed text is not the game ID.
 */
async function deleteGameData(backend: BackendRequest, body: BackendActionBody): Promise<Response> {
  const projectRef = requireBackendRef(backend.project);
  const gameId = requireGameId(body.gameId);

  if (body.confirmGameId !== gameId) {
    throw new BackendRefusal(400, 'confirmation_mismatch', `Type ${gameId} to confirm.`);
  }

  const [row] = await backend.api.runSql(
    projectRef,
    `select codewrx_private.delete_game_data(${sqlLiteral(gameId)}) as deleted`,
  );

  return withAccessCookie(json({ deleted: row?.deleted ?? {} }), backend);
}

/**
 * Changes the game's display name; the game ID never changes.
 * @param backend - The guarded request.
 * @param body - `gameId` and the new `gameName`.
 * @param context - The Remix load context.
 * @returns The project's status.
 * @throws BackendRefusal (400 `game_name_invalid`).
 */
async function rename(backend: BackendRequest, body: BackendActionBody, context: unknown): Promise<Response> {
  const projectRef = requireBackendRef(backend.project);
  const gameId = requireGameId(body.gameId);
  const gameName = typeof body.gameName === 'string' ? body.gameName.trim() : '';

  if (gameName.length === 0 || gameName.length > MAXIMUM_GAME_NAME_LENGTH) {
    throw new BackendRefusal(400, 'game_name_invalid', 'Give the game a name of up to 100 characters.');
  }

  await backend.api.runSql(
    projectRef,
    `update codewrx_private.games set name = ${sqlLiteral(gameName)} where game_id = ${sqlLiteral(gameId)}`,
  );

  return withAccessCookie(json(await readBackendStatus(backend, context, { gameId })), backend);
}
