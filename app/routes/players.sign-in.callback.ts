/**
 * Where Discord sends a player back to during a CODEWRX sign-in (codewrx-player-services T4, D17).
 *
 *   GET /players/sign-in/callback?code=<Discord's code>&state=<the sign-in's id>
 *   GET /players/sign-in/callback?error=<why Discord sent no code>&state=<the sign-in's id>
 *       → 303 to the question page the first time a player signs in to a game
 *       → 302 back to the game with `cwx_code`, or with `cwx_error=cancelled` or `unavailable`
 *       → a refusal page (400) when the sign-in ran out of time
 *
 * A resource route: it builds its own `Response` and sets no cookie.
 */
import type { LoaderFunctionArgs } from '@remix-run/cloudflare';
import { finishDiscordReturn } from '~/lib/.server/player-services/sign-in';

/**
 * GET: learns who the player is and sends them on.
 *
 * @param args - The request and the Remix load context.
 * @returns A redirect or a refusal page.
 */
export async function loader(args: LoaderFunctionArgs): Promise<Response> {
  return finishDiscordReturn(args.request, args.context, Date.now());
}
