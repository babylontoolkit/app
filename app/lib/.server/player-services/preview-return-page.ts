/**
 * The two small pages a sign-in for a game in the App Builder's preview passes through (SPEC §4.15).
 *
 * - **The opening page** is shown at once when the popup opens, and goes on to Discord by itself. It is there for the
 *   game waiting behind the popup: the first page the popup loads cuts it off from the isolated App Builder tab, and
 *   the game's client only knows a cut-off popup from a closed one while it has just opened. Asking the store and
 *   Discord first took longer than that, so the game said "cancelled" while the player was still signing in.
 * - **The return page** hands the finished sign-in to the App Builder tab that has the game open, then closes itself.
 *   How that works is told in `lib/preview/sign-in-return.ts`.
 *
 * The return page is the only sign-in page with a script. It is allowed by a nonce, and it reads its values from the
 * page's address itself, so no value from the address is ever written into the HTML.
 */
import {
  SIGN_IN_ARRIVED,
  SIGN_IN_RETURN_CHANNEL,
  SIGN_IN_RETURN_FIELDS,
  SIGN_IN_TAKEN,
} from '~/lib/preview/sign-in-return';
import { randomToken } from './public-answers';
import { escapeHtml, pageAnswer, renderDocument } from './question-page';

const HTTP_OK = 200;

/** How many random bytes the script's nonce has. */
const NONCE_BYTES = 16;

/** How often the return page says that the sign-in is back, until a tab answers, in milliseconds. */
const ANNOUNCE_INTERVAL_MS = 400;

/** How long the return page waits for a tab with the game before it says that none answered, in milliseconds. */
const ANSWER_WAIT_MS = 8000;

/** What the return page shows, by how the hand-over went. */
const RETURN_TEXTS = {
  waiting: ['Finishing your sign-in', 'One moment…'],
  taken: ['Back to your game', 'Your game goes on in the App Builder. You can close this window.'],
  missing: [
    'Your game is not running',
    'Open the game in the App Builder, wait for its preview, then choose Sign in again. You can close this window.',
  ],
} as const;

/**
 * The page shown while a sign-in for a game in the preview is being started.
 *
 * @param nextAddress - Where to go on: a path of this server.
 * @returns The page, which moves on by itself.
 */
export function openingAnswer(nextAddress: string): Response {
  const html = renderDocument(
    'Opening Discord',
    '<h1>Opening Discord</h1>\n<p>One moment…</p>',
    `<meta http-equiv="refresh" content="0;url=${escapeHtml(nextAddress)}">`,
  );

  return pageAnswer(html, HTTP_OK);
}

/**
 * The script of the return page. Every value written into it is a constant of this server.
 *
 * @returns The script's text.
 */
function returnScript(): string {
  return `
(function () {
  var query = new URLSearchParams(location.search);
  var texts = ${JSON.stringify(RETURN_TEXTS)};
  var fields = {};
  ${JSON.stringify(SIGN_IN_RETURN_FIELDS)}.forEach(function (name) {
    if (query.has(name)) fields[name] = query.get(name);
  });
  history.replaceState(null, '', location.pathname);

  function show(text) {
    document.querySelector('h1').textContent = text[0];
    document.querySelector('p').textContent = text[1];
  }

  var id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var channel = new BroadcastChannel(${JSON.stringify(SIGN_IN_RETURN_CHANNEL)});
  var arrived = {
    type: ${JSON.stringify(SIGN_IN_ARRIVED)},
    id: id,
    gameKey: query.get('game') || '',
    page: query.get('page') || '/',
    fields: fields,
  };
  var announcing = setInterval(announce, ${ANNOUNCE_INTERVAL_MS});
  var givingUp = setTimeout(function () { stop(); show(texts.missing); }, ${ANSWER_WAIT_MS});

  function announce() { channel.postMessage(arrived); }
  function stop() { clearInterval(announcing); clearTimeout(givingUp); channel.close(); }

  channel.onmessage = function (event) {
    var answer = event.data;
    if (!answer || answer.type !== ${JSON.stringify(SIGN_IN_TAKEN)} || answer.id !== id) return;
    stop();
    show(texts.taken);
    var address = new URL(answer.address, location.origin);
    if (address.origin === location.origin) {
      var link = document.createElement('a');
      link.href = address.href;
      link.textContent = 'Open the game here';
      document.querySelector('main').appendChild(link);
    }
    window.close();
  };
  announce();
})();
`;
}

/**
 * The page a sign-in for a game in the preview returns to.
 *
 * @returns The page; its script is the only one its content policy allows.
 */
export function previewReturnAnswer(): Response {
  const nonce = randomToken(NONCE_BYTES);
  const [heading, text] = RETURN_TEXTS.waiting;
  const html = renderDocument(
    heading,
    `<h1>${escapeHtml(heading)}</h1>\n<p>${escapeHtml(text)}</p>\n<script nonce="${nonce}">${returnScript()}</script>`,
  );

  return pageAnswer(html, HTTP_OK, nonce);
}
