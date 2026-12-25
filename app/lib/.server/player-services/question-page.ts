/**
 * The pages a player sees during a CODEWRX sign-in (codewrx-player-services D7, D11, D19).
 *
 * Two pages: the question a player is asked once for each game ("may this game know who you are on Discord?")
 * and the refusal shown when a sign-in cannot continue. Each is a complete HTML document with its styles inline,
 * so it needs nothing else from this server.
 *
 * 🔴 These pages carry no script and set no cookie, and their headers forbid framing, so a game can neither press
 * the button for the player nor draw over it. Every value that came from a developer, from Discord or from the
 * address is HTML-escaped before it is written.
 */

/** What the question page shows. Every text is written as given, HTML-escaped. */
export interface QuestionPageInput {
  /** The game's name, as its developer typed it. */
  gameName: string;

  /** The developer's display name. */
  developerName: string;

  /** The player's Discord display name. */
  displayName: string;

  /** The player's Discord picture, or `null`. Shown only when it is served by Discord's image server. */
  avatarUrl: string | null;

  /** The question's id, sent back with the answer. */
  requestId: string;

  /** The product name the footer signs with. */
  brandName: string;
}

/** Why a sign-in cannot continue: the address is not on the game's list, the sign-in ran out of time, the link is incomplete, or too many were started. */
export type RefusalKind = 'address' | 'expired' | 'invalid' | 'busy';

/** The heading and the text of one refusal page. */
interface RefusalWording {
  heading: string;
  text: string;
}

/** Where the question page posts the player's answer. */
const QUESTION_FORM_ACTION = '/players/sign-in/question';

/** The only server a player's picture is shown from; the page's content policy allows no other. */
const AVATAR_ADDRESS_PREFIX = 'https://cdn.discordapp.com/';

/** The headers every sign-in page answers with: never cached, never framed, no script, no referrer. */
const PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src https://cdn.discordapp.com; frame-ancestors 'none'; base-uri 'none'",
});

/** What each refusal page says. */
const REFUSAL_WORDING: Readonly<Record<RefusalKind, RefusalWording>> = {
  address: {
    heading: 'This sign-in cannot continue',
    text: "This page is not on the game's list of sign-in addresses. If this is your game, add this address under Backend ▸ Sign-in in the App Builder.",
  },
  expired: {
    heading: 'This sign-in ran out of time',
    text: 'Go back to the game and choose Sign in again.',
  },
  invalid: {
    heading: 'This sign-in cannot continue',
    text: 'The sign-in link is not complete. Go back to the game and choose Sign in again.',
  },
  busy: {
    heading: 'Too many sign-ins at once',
    text: 'Wait a minute, then go back to the game and choose Sign in again.',
  },
};

/** The characters HTML reads as markup, and what each is written as. */
const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * The styles of both pages: a dark neutral page, one centred card at most 420px wide, the system font, and
 * buttons 48px tall so they are easy to press on a phone.
 */
const PAGE_STYLES = `
  * { box-sizing: border-box; }
  html { color-scheme: dark; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
    background: #111214;
    color: #e6e7ea;
    font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  }
  main {
    width: 100%;
    max-width: 420px;
    padding: 32px 28px 24px;
    background: #1b1c20;
    border: 1px solid #2c2e34;
    border-radius: 14px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  }
  h1 { margin: 0 0 12px; font-size: 22px; line-height: 1.25; font-weight: 650; color: #ffffff; overflow-wrap: anywhere; }
  p { margin: 0 0 16px; color: #b9bcc4; overflow-wrap: anywhere; }
  strong { color: #e6e7ea; font-weight: 600; }
  a { color: #8ab4ff; }
  .player {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 20px 0 24px;
    padding: 12px 14px;
    background: #141518;
    border: 1px solid #2c2e34;
    border-radius: 10px;
  }
  .player img { width: 40px; height: 40px; border-radius: 50%; flex: none; background: #2c2e34; }
  .player p { margin: 0; font-size: 14px; }
  form { display: flex; flex-direction: column; gap: 10px; margin: 0; }
  button {
    min-height: 48px;
    width: 100%;
    padding: 10px 16px;
    border-radius: 10px;
    border: 1px solid transparent;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  button.primary { background: #f2f3f5; color: #111214; }
  button.primary:hover { background: #ffffff; }
  button.secondary { background: transparent; border-color: #3a3c44; color: #d4d6dc; }
  button.secondary:hover { background: #24262b; }
  button:focus-visible { outline: 2px solid #8ab4ff; outline-offset: 2px; }
  footer { margin-top: 22px; padding-top: 14px; border-top: 1px solid #2c2e34; font-size: 13px; color: #8b8e97; }
`;

/**
 * Writes a text so HTML shows it as text, whatever it contains.
 *
 * @param text - Any text: a game's name, a player's name, an address.
 * @returns The text with `&`, `<`, `>`, `"` and `'` written as entities.
 */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

/**
 * Wraps a page's content in the document every sign-in page shares.
 *
 * @param title - The page's title, not yet escaped.
 * @param bodyHtml - The content of the card, already escaped where it carries a value.
 * @param headHtml - More elements for the head, already escaped.
 * @returns The complete HTML document.
 */
export function renderDocument(title: string, bodyHtml: string, headHtml: string = ''): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    headHtml,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${PAGE_STYLES}</style>`,
    '</head>',
    '<body>',
    `<main>${bodyHtml}</main>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/**
 * The player's picture, when Discord serves it.
 *
 * @param avatarUrl - The picture's address, or `null`.
 * @returns An `<img>` element, or `''` when there is no picture or it is not on Discord's image server.
 */
function renderAvatar(avatarUrl: string | null): string {
  if (!avatarUrl || !avatarUrl.startsWith(AVATAR_ADDRESS_PREFIX)) {
    return '';
  }

  return `<img src="${escapeHtml(avatarUrl)}" alt="" width="40" height="40">`;
}

/**
 * Renders the question a player is asked once for each game (D7).
 *
 * @param input - The game, its developer, the player and the question's id.
 * @returns A complete HTML document with one form: `answer=agree` continues, `answer=decline` does not.
 */
export function renderQuestionPage(input: QuestionPageInput): string {
  const gameName = escapeHtml(input.gameName);
  const developerName = escapeHtml(input.developerName);
  const displayName = escapeHtml(input.displayName);

  const bodyHtml = [
    `<h1>Sign in to ${gameName}</h1>`,
    `<p><strong>${gameName}</strong> by <strong>${developerName}</strong> would like to know who you are on Discord: your name and your picture. It does not get your email or your Discord password.</p>`,
    '<div class="player">',
    renderAvatar(input.avatarUrl),
    `<p>You are signed in to Discord as <strong>${displayName}</strong>.</p>`,
    '</div>',
    `<form method="post" action="${QUESTION_FORM_ACTION}">`,
    `<input type="hidden" name="request" value="${escapeHtml(input.requestId)}">`,
    `<button class="primary" type="submit" name="answer" value="agree">Continue to ${gameName}</button>`,
    '<button class="secondary" type="submit" name="answer" value="decline">Not now</button>',
    '</form>',
    `<footer>Sign-in by ${escapeHtml(input.brandName)}. You are asked once for each game.</footer>`,
  ].join('\n');

  return renderDocument(`Sign in to ${input.gameName}`, bodyHtml);
}

/**
 * Renders the page shown when a sign-in cannot continue. It names no game and links nowhere: an address that is
 * not on a game's list is never sent anything.
 *
 * @param kind - Why the sign-in stopped.
 * @returns A complete HTML document.
 */
export function renderRefusalPage(kind: RefusalKind): string {
  const wording = REFUSAL_WORDING[kind];
  const bodyHtml = [`<h1>${escapeHtml(wording.heading)}</h1>`, `<p>${escapeHtml(wording.text)}</p>`].join('\n');

  return renderDocument(wording.heading, bodyHtml);
}

/**
 * Builds the answer of a sign-in page.
 *
 * @param html - The complete HTML document.
 * @param status - The HTTP status.
 * @param scriptNonce - The nonce of the page's own script, for the one page that has one. Left out, no script runs.
 * @returns The response: never cached, never framed, no other script allowed, no referrer sent on, no cookie set.
 */
export function pageAnswer(html: string, status: number, scriptNonce?: string): Response {
  const headers = { ...PAGE_HEADERS };

  if (scriptNonce) {
    headers['content-security-policy'] += `; script-src 'nonce-${scriptNonce}'`;
  }

  return new Response(html, { status, headers });
}
