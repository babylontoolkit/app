/**
 * The caller's projects that have a Game Backend or a game players signed in to, and their plan state
 * (supabase-game-backend T5, T6; codewrx-player-services D16).
 *
 *   GET /api/game-backend/projects → { projects: { projectId, supabaseRef, playerServicesOnly? }[], plan }
 *
 * Read by the Settings tab, the project list's *Backend* label and the header notice. Only the caller's own
 * project rows are listed; a deleted project has no row, and the browser names each one from its local list.
 * A project with no Game Backend is listed too once a player has signed in to its game with CODEWRX sign-in,
 * marked `playerServicesOnly` with an empty `supabaseRef`: the plan covers it like a backend. A project whose
 * game-services gate is off (`"enabled": false` in its settings file, reported by the App Builder) is left out
 * (game-services-gate D3, D4).
 * Nothing here reaches Supabase, except while a plan notice is open: then the paying players of every backend are
 * counted with the developer's Supabase access from this browser (`payingPlayerReaderOf`).
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { payingPlayerReaderOf, readBackendPlanState } from '~/lib/.server/game-backend/notices';
import { isPlatformBackend } from '~/lib/.server/game-backend/separation';
import { getPlayerServicesGameStore, type PlayerServicesGame } from '~/lib/.server/player-services/games';
import { getProjectStore } from '~/lib/.server/projects/store';
import type { Project } from '~/lib/.server/projects/types';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import type { BackendProjectEntry, BackendProjectsAnswer } from '~/lib/game-backend/project-settings';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('player-services');

/**
 * Each project's game, as the registry holds it, so the list can leave out gate-off games and find the signed-in ones.
 * @param projects - Every project of the caller.
 * @param context - The Remix load context.
 * @returns The games, by project id; `null` when the registry cannot be read (the failure is logged).
 */
async function readGamesOfProjects(
  projects: Project[],
  context: unknown,
): Promise<Map<string, PlayerServicesGame | null> | null> {
  try {
    const registry = getPlayerServicesGameStore(context);
    const games = await Promise.all(projects.map((project) => registry.getByProject(project.id)));

    return new Map(projects.map((project, index) => [project.id, games[index]]));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error(`Could not read the games of the caller's projects: ${reason}`);

    return null;
  }
}

/**
 * Whether a project's game services are off: its game's gate, as the App Builder last reported it, is `false`
 * (game-services-gate D3, D4). A project with no game is unaffected.
 * @param project - The project.
 * @param games - The games by project id.
 * @returns True when the project must be left out of the list.
 */
function isGameServicesOff(project: Project, games: Map<string, PlayerServicesGame | null>): boolean {
  return games.get(project.id)?.gameServicesEnabled === false;
}

/**
 * Whether a project has no Game Backend but a game players signed in to with CODEWRX sign-in.
 * @param project - The project.
 * @param games - The games by project id.
 * @returns True for such a project.
 */
function isPlayerServicesOnly(project: Project, games: Map<string, PlayerServicesGame | null>): boolean {
  const game = games.get(project.id);

  return !project.gameBackendRef && game != null && game.firstUsedAt !== null;
}

/**
 * GET: the caller's projects with a backend or a signed-in game.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const ownProjects = await getProjectStore(context).listByUser(user.id);

    // An unreadable registry hides nothing and lists no signed-in game, as before the gate existed.
    const games = (await readGamesOfProjects(ownProjects, context)) ?? new Map<string, PlayerServicesGame | null>();
    const projects = ownProjects.filter((project) => !isGameServicesOff(project, games));
    const withBackend: BackendProjectEntry[] = projects
      .filter((project) => project.gameBackendRef && !isPlatformBackend(project.gameBackendRef, context))
      .map((project) => ({ projectId: project.id, supabaseRef: project.gameBackendRef ?? '' }));
    const reader = payingPlayerReaderOf(request, context);
    const playerServicesOnly: BackendProjectEntry[] = projects
      .filter((project) => isPlayerServicesOnly(project, games))
      .map((project) => ({ projectId: project.id, supabaseRef: '', playerServicesOnly: true }));
    const answer: BackendProjectsAnswer = {
      projects: [...withBackend, ...playerServicesOnly],
      plan: await readBackendPlanState(user.id, context, Date.now(), reader),
    };
    const response = json(answer);
    const renewedCookie = reader.setCookie();

    if (renewedCookie) {
      response.headers.append('Set-Cookie', renewedCookie);
    }

    return response;
  } catch (error) {
    return errorResponse(error);
  }
}
