/**
 * Where a sign-in for a game in the App Builder's preview returns to (SPEC §4.15).
 *
 *   GET /players/sign-in/preview?game=<game key>&page=<the game's page>&cwx_code=…&cwx_state=…
 *   GET /players/sign-in/preview?game=<game key>&page=<the game's page>&cwx_error=…&cwx_state=…
 *       → a page that hands the sign-in to the App Builder tab with the game open, then closes itself
 *
 * A resource route: it builds its own `Response`, reads nothing on the server and sets no cookie. The page's script
 * reads the address itself (`lib/preview/sign-in-return.ts`).
 */
import { previewReturnAnswer } from '~/lib/.server/player-services/preview-return-page';

/**
 * GET: the page that hands the sign-in over.
 *
 * @returns The page.
 */
export function loader(): Response {
  return previewReturnAnswer();
}
