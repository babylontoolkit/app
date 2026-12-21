/**
 * The question a player is asked once for each game (codewrx-player-services T4, D7, D19).
 *
 *   GET  /players/sign-in/question?request=<the question's id>   → the question page
 *   POST /players/sign-in/question  (form: request, answer = agree | decline)
 *       → 303 back to the game with `cwx_code` and `cwx_state`, or with `cwx_error=declined` and `cwx_state`
 *
 * A resource route: it builds its own `Response`, carries no script and sets no cookie.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from '@remix-run/cloudflare';
import { pageAnswer, renderRefusalPage } from '~/lib/.server/player-services/question-page';
import { answerQuestion, showQuestion } from '~/lib/.server/player-services/sign-in';

const HTTP_METHOD_NOT_ALLOWED = 405;

/**
 * GET: shows the question.
 *
 * @param args - The request and the Remix load context.
 * @returns The question page, or a refusal page when the question ran out of time.
 */
export async function loader(args: LoaderFunctionArgs): Promise<Response> {
  return showQuestion(args.request, args.context, Date.now());
}

/**
 * POST: takes the player's answer.
 *
 * @param args - The request and the Remix load context.
 * @returns A redirect back to the game, or a refusal page.
 */
export async function action(args: ActionFunctionArgs): Promise<Response> {
  if (args.request.method !== 'POST') {
    return pageAnswer(renderRefusalPage('invalid'), HTTP_METHOD_NOT_ALLOWED);
  }

  return answerQuestion(args.request, args.context, Date.now());
}
