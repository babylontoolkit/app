/**
 * The page the **Connect with Supabase** window ends on: it tells the App Builder's tabs how it went, then closes.
 * How that works is told in `lib/game-backend/supabase-connect-window.ts`.
 *
 * Its script is allowed by a nonce, and every value written into the page is a constant of this server.
 */
import { SUPABASE_CONNECT_CHANNEL, type SupabaseConnectOutcome } from '~/lib/game-backend/supabase-connect-window';
import { randomToken } from '~/lib/.server/player-services/public-answers';
import { escapeHtml, pageAnswer, renderDocument } from '~/lib/.server/player-services/question-page';

const HTTP_OK = 200;

/** How many random bytes the script's nonce has. */
const NONCE_BYTES = 16;

/** How long the page stays after it has told the tabs, so the message leaves before the window goes, in milliseconds. */
const CLOSE_DELAY_MS = 150;

/** What the page shows when the browser keeps the window open. */
const OUTCOME_TEXTS: Readonly<Record<SupabaseConnectOutcome, { heading: string; text: string }>> = {
  connected: {
    heading: 'Connected to Supabase',
    text: 'Your project goes on in the App Builder. You can close this window.',
  },
  denied: {
    heading: 'Supabase was not connected',
    text: 'You cancelled. You can close this window and try again in the App Builder.',
  },
  failed: {
    heading: 'Supabase was not connected',
    text: 'Something went wrong. You can close this window and try again in the App Builder.',
  },
};

/**
 * Builds the page.
 * @param outcome - How connecting went.
 * @returns The page; its script is the only one its content policy allows.
 */
export function supabaseConnectedAnswer(outcome: SupabaseConnectOutcome): Response {
  const nonce = randomToken(NONCE_BYTES);
  const { heading, text } = OUTCOME_TEXTS[outcome];
  const script = [
    `new BroadcastChannel(${JSON.stringify(SUPABASE_CONNECT_CHANNEL)}).postMessage(${JSON.stringify(outcome)});`,
    `setTimeout(function () { window.close(); }, ${CLOSE_DELAY_MS});`,
  ].join('\n');
  const html = renderDocument(
    heading,
    `<h1>${escapeHtml(heading)}</h1>\n<p>${escapeHtml(text)}</p>\n<script nonce="${nonce}">${script}</script>`,
  );

  return pageAnswer(html, HTTP_OK, nonce);
}
