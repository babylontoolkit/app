/**
 * Where a game sends a player to sign in with CODEWRX (codewrx-player-services T4, D11, D17, D18).
 *
 *   GET /players/sign-in?game=<game key>&return=<the game's page>&challenge=<proof-key challenge>&state=<page state>
 *       → 302 to Discord's authorize screen
 *       → 302 back to `return` with `cwx_error=unavailable` when sign-in cannot run for this game now
 *       → a refusal page (400) for an unknown game, a malformed link or an address not on the game's list
 *
 * A resource route: it builds its own `Response`, sets no cookie and never redirects to an unlisted address.
 */
import type { LoaderFunctionArgs } from '@remix-run/cloudflare';
import { startSignIn } from '~/lib/.server/player-services/sign-in';

/**
 * GET: starts the sign-in.
 *
 * @param args - The request and the Remix load context.
 * @returns A redirect or a refusal page.
 */
export async function loader(args: LoaderFunctionArgs): Promise<Response> {
  return startSignIn(args.request, args.context, Date.now());
}
