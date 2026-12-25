/**
 * A player's CODEWRX sign-in, from the game's page to a session the game holds (codewrx-player-services D6, D7,
 * D11, D15, D17, D18, D19, D21).
 *
 * The pages, in the order a player meets them:
 *
 *   GET  /players/sign-in            `startSignIn`          checks the game and the return address, goes to Discord
 *   GET  /players/sign-in/callback   `finishDiscordReturn`  learns who the player is; asks the question the first time
 *   GET  /players/sign-in/question   `showQuestion`         the per-game question
 *   POST /players/sign-in/question   `answerQuestion`       back to the game with a single-use code, or declined
 *
 * The JSON calls a game's page makes from its own origin:
 *
 *   POST /api/players/services       `answerServicesCall`   what the game can use; makes the game in the store
 *   POST /api/players/session        `answerSessionCall`    `exchange`, `statement`, `sign-out`, `delete-account`
 *
 * The sign-in is an authorization-code flow with a proof key (D17): the game's page keeps a `verifier`, sends its
 * SHA-256 as the `challenge`, and only the page that holds the verifier can turn the returned code into a session.
 * What the game then holds is an opaque token for that one game (D15).
 *
 * 🔴 Rules this file keeps:
 * - A sign-in never redirects to an address that is not on the game's list; it answers a CODEWRX page instead.
 * - No cookie is set, and none is read, with one exception (correction C4): a sign-in that returns to the App
 *   Builder's own origin (the preview) needs the App Builder session of the game's owner.
 * - Ids, codes, tokens and statements are secrets. The store holds only their SHA-256 and nothing here logs one.
 */
import { brand } from '~/config/brand';
import { NotConfiguredError } from '~/lib/.server/env';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import type { UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';
import { getUser } from '~/lib/.server/supabase/auth';
import { isValidGameId } from '~/lib/game-backend/game-id';
import { signInReturnAddress } from '~/lib/preview/sign-in-return';
import { createScopedLogger } from '~/utils/logger';
import { readPlayerServicesConfig, type PlayerServicesConfig } from './config';
import { discordAuthorizeAddress, identifyDiscordPlayer } from './discord';
import { GAME_KEY_PATTERN, getPlayerServicesGameStore, type PlayerServicesGame } from './games';
import { readGameAccess } from './owner-gate';
import {
  bearerTokenOf,
  isOverPublicLimit,
  publicOk,
  publicRefusal,
  randomToken,
  readPublicBody,
  sha256Hex,
  type PublicRefusalReason,
} from './public-answers';
import { openingAnswer } from './preview-return-page';
import { pageAnswer, renderQuestionPage, renderRefusalPage, type RefusalKind } from './question-page';
import { isReturnAddressAllowed, publishedTitleAt } from './return-addresses';
import { signSignInStatement } from './statement';
import {
  beginSignIn,
  deletePlayerFromGame,
  endSession,
  ensureStoreGame,
  finishSignIn,
  identifySignIn,
  readQuestion,
  readSessionPlayer,
  readSignInAtDiscord,
  recordPlayer,
  redeemCode,
  type DiscordPlayer,
  type FinishedSignIn,
  type StorePlayer,
} from './store';

const logger = createScopedLogger('player-services.sign-in');

/** A public call's game and settings, or why the call is refused. */
type ResolvedGame =
  | { ok: true; game: PlayerServicesGame; config: PlayerServicesConfig }
  | { ok: false; reason: PublicRefusalReason };

/** One function of this file that answers a request: `(request, context, now)` in, a `Response` out. */
type RequestHandler = (request: Request, context: unknown, now: number) => Promise<Response>;

/** A JSON call whose body was read and whose game resolved. */
interface GameCall {
  body: Record<string, unknown>;
  game: PlayerServicesGame;
  config: PlayerServicesConfig;
}

/** A JSON call that also presented a valid token of the game. */
interface PlayerCall extends GameCall {
  /** The player the token stands for. */
  player: StorePlayer;

  /** The hex SHA-256 of the presented token. */
  tokenHash: string;
}

/** Why a sign-in returned to the game without signing anyone in, as the game reads it in `cwx_error`. */
type SignInError = 'declined' | 'cancelled' | 'unavailable';

/** Who reads the App Builder session of a request: the signed-in account's id, or `null`. */
type SignedInDeveloperReader = (request: Request, context: unknown) => Promise<string | null>;

/** How often one address may ask what a game can use: 120 calls a minute. */
const SERVICES_LIMIT: UserRateLimitRule = { windowMs: 60000, max: 120 };

/** How often one address may make session calls: 30 a minute. */
const SESSION_LIMIT: UserRateLimitRule = { windowMs: 60000, max: 30 };

/** How often one address may start a sign-in: 30 a minute. */
const SIGN_IN_PAGE_LIMIT: UserRateLimitRule = { windowMs: 60000, max: 30 };

/** The proof-key challenge a game's page sends: the base64url SHA-256 of its verifier, 43 characters. */
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The state a game's page sends and gets back unchanged. */
const CLIENT_STATE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** The proof-key verifier a game's page presents with its code. */
const VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

/** An id this server made with `randomToken(32)`: a sign-in id, a question id or a code. */
const ISSUED_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The field that says the opening page was already shown. */
const OPENED_FIELD = 'opened';

/** The longest return address accepted, in characters. */
const MAXIMUM_RETURN_ADDRESS_LENGTH = 2048;

/** The longest code a session call may present, in characters. A longer one is not a code of this server. */
const MAXIMUM_CODE_LENGTH = 128;

/** The longest Discord code accepted from Discord's return, in characters. */
const MAXIMUM_DISCORD_CODE_LENGTH = 512;

/** The largest answer form the question page accepts, in bytes. */
const MAXIMUM_ANSWER_FORM_BYTES = 4096;

/** Random bytes in a sign-in id, a question id, a code and a token: 32 bytes give 43 characters. */
const ISSUED_ID_BYTES = 32;

/** What every token of a game starts with (D15). */
const TOKEN_PREFIX = 'cwxp_';

/** What a player ID starts with; the rest is the Discord id (D4). */
const PLAYER_ID_PREFIX = 'discord:';

/** The name of a game its developer has not named and that has no published title (D19). */
const UNTITLED_GAME_NAME = 'Untitled game';

/** The developer name shown when the registry holds none. */
const UNNAMED_DEVELOPER_NAME = 'a CODEWRX developer';

/** The path Discord sends the player back to, on this server. */
const CALLBACK_PATH = '/players/sign-in/callback';

/** The path of the question page, on this server. */
const QUESTION_PATH = '/players/sign-in/question';

/** The code the store answers when a sign-in, a question or a code ran out of time or never existed. */
const SIGN_IN_EXPIRED_CODE = 'sign_in_expired';

const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_SEE_OTHER = 303;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;

/** The body of each JSON call that has been read, by its request (see `readCallBody`). */
const callBodyByRequest = new WeakMap<Request, Promise<Record<string, unknown> | null>>();

/** The reader a test injected, or `undefined` for the real App Builder session. */
let testDeveloperReader: SignedInDeveloperReader | undefined;

/**
 * Test seam: who the App Builder session belongs to, until it is reset with `undefined`.
 *
 * @param reader - The stand-in for the session read, or `undefined` for the real one.
 */
export function setSignedInDeveloperReaderForTests(reader: SignedInDeveloperReader | undefined): void {
  testDeveloperReader = reader;
}

/**
 * Resolves the game of a public call, in the order every public route refuses in: a malformed key
 * (`invalid_request`), a server without Player Services (`not_set_up`), an unknown game (`not_found`), an owner
 * whose plan ended (`backend_offline`).
 *
 * @param gameKey - The game key the caller sent.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The game with the settings to reach the store, or the refusal reason.
 */
export async function resolveGame(gameKey: unknown, context: unknown, now: number): Promise<ResolvedGame> {
  if (typeof gameKey !== 'string' || !GAME_KEY_PATTERN.test(gameKey)) {
    return { ok: false, reason: 'invalid_request' };
  }

  const config = readPlayerServicesConfig(context);

  if (!config) {
    return { ok: false, reason: 'not_set_up' };
  }

  const game = await getPlayerServicesGameStore(context).getByKey(gameKey);

  if (!game) {
    return { ok: false, reason: 'not_found' };
  }

  if ((await readGameAccess(game.ownerId, context, now)) !== 'open') {
    return { ok: false, reason: 'backend_offline' };
  }

  return { ok: true, game, config };
}

/**
 * `GET /players/sign-in?game=&return=&challenge=&state=` — starts a sign-in and sends the player to Discord.
 *
 * An unknown game, a malformed parameter or a return address that is not on the game's list answers a refusal
 * page with status 400 and never a redirect. Only after the address passed is anything sent back to it: a server
 * without Player Services, an ended plan or a store fault returns `cwx_error=unavailable`.
 *
 * A sign-in for a game in the App Builder's preview first answers the opening page, and returns to
 * `/players/sign-in/preview`, which hands it to the tab with the game open (`lib/preview/sign-in-return.ts`).
 *
 * @param request - The request of the game's page.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns A 302 to Discord's authorize screen, a 302 back to the game with an error, or a refusal page.
 */
export async function startSignIn(request: Request, context: unknown, now: number): Promise<Response> {
  const appOrigin = appOriginOf(request, context);
  const address = new URL(request.url);

  // Before anything is looked up: the game behind the popup needs the popup's first page at once (`openingAnswer`).
  if (originOf(address.searchParams.get('return') ?? '') === appOrigin && !address.searchParams.has(OPENED_FIELD)) {
    address.searchParams.set(OPENED_FIELD, '1');

    return openingAnswer(`${address.pathname}${address.search}`);
  }

  if (await isOverPublicLimit(request, 'sign-in', SIGN_IN_PAGE_LIMIT, now)) {
    return refusalPage('busy', HTTP_TOO_MANY_REQUESTS);
  }

  const query = address.searchParams;
  const gameKey = query.get('game') ?? '';
  const returnTo = query.get('return') ?? '';
  const challenge = query.get('challenge') ?? '';
  const clientState = query.get('state') ?? '';
  const returnOrigin = originOf(returnTo);
  const isWellFormed =
    GAME_KEY_PATTERN.test(gameKey) &&
    CHALLENGE_PATTERN.test(challenge) &&
    CLIENT_STATE_PATTERN.test(clientState) &&
    returnTo.length <= MAXIMUM_RETURN_ADDRESS_LENGTH &&
    returnOrigin !== null;

  if (!isWellFormed) {
    return refusalPage('invalid');
  }

  const game = await getPlayerServicesGameStore(context).getByKey(gameKey);

  if (!game) {
    return refusalPage('invalid');
  }

  if (!(await mayReturnTo(game, returnTo, returnOrigin, appOrigin, request, context))) {
    return refusalPage('address');
  }

  // The preview hides its prefix from the game, so the page a game there asks for is one of the App Builder's own.
  const backTo = returnOrigin === appOrigin ? signInReturnAddress(appOrigin, gameKey, returnTo) : returnTo;
  const config = readPlayerServicesConfig(context);
  const signInId = config
    ? await openSignIn(game, config, { returnTo: backTo, clientState, challenge }, context, now)
    : null;

  if (!config || !signInId) {
    return errorReturn(backTo, clientState, 'unavailable');
  }

  return redirectAnswer(discordAuthorizeAddress(config, signInId, `${appOrigin}${CALLBACK_PATH}`));
}

/**
 * `GET /players/sign-in/callback?code=&state=` (or `error=`) — Discord sent the player back.
 *
 * A player who already agreed for this game goes straight back to it with a code; anyone else is asked the
 * question first.
 *
 * @param request - Discord's return.
 * @param context - The Remix load context.
 * @param _now - The current time, in milliseconds since the epoch. Not read: the store keeps this step's clock.
 * @returns A 303 to the question, a 302 back to the game (with a code, `cancelled` or `unavailable`), or a refusal
 *   page when the sign-in ran out of time.
 */
export async function finishDiscordReturn(request: Request, context: unknown, _now: number): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const signInId = query.get('state') ?? '';
  const config = readPlayerServicesConfig(context);

  if (!ISSUED_ID_PATTERN.test(signInId)) {
    return refusalPage('invalid');
  }

  if (!config) {
    return refusalPage('expired');
  }

  const signInHash = await sha256Hex(signInId);
  const pending = await readSignInAtDiscord(config, signInHash);

  if (!pending.ok) {
    return refusalPage('expired');
  }

  const { returnTo, clientState } = pending.data;

  if (query.has('error')) {
    return errorReturn(returnTo, clientState, 'cancelled');
  }

  const redirectUri = `${appOriginOf(request, context)}${CALLBACK_PATH}`;
  const player = await identifyReturnedPlayer(config, query.get('code') ?? '', redirectUri);

  if (!player) {
    return errorReturn(returnTo, clientState, 'unavailable');
  }

  const questionId = randomToken(ISSUED_ID_BYTES);
  const identified = await identifySignIn(config, {
    signInHash,
    discordId: player.discordId,
    questionHash: await sha256Hex(questionId),
  });

  if (!identified.ok) {
    return identified.code === SIGN_IN_EXPIRED_CODE
      ? refusalPage('expired')
      : errorReturn(returnTo, clientState, 'unavailable');
  }

  if (!identified.data.hasAgreed) {
    return redirectAnswer(`${QUESTION_PATH}?request=${questionId}`, HTTP_SEE_OTHER);
  }

  const finished = await closeQuestion(config, questionId, true);

  return finished.ok ? redirectAnswer(finished.address) : errorReturn(returnTo, clientState, 'unavailable');
}

/**
 * `GET /players/sign-in/question?request=` — shows the question a player is asked once for each game.
 *
 * @param request - The request.
 * @param context - The Remix load context.
 * @param _now - The current time, in milliseconds since the epoch. Not read: the store keeps this step's clock.
 * @returns The question page, or a refusal page when the question ran out of time or its game is gone.
 */
export async function showQuestion(request: Request, context: unknown, _now: number): Promise<Response> {
  const questionId = new URL(request.url).searchParams.get('request') ?? '';
  const config = readPlayerServicesConfig(context);

  if (!ISSUED_ID_PATTERN.test(questionId)) {
    return refusalPage('invalid');
  }

  if (!config) {
    return refusalPage('expired');
  }

  const question = await readQuestion(config, await sha256Hex(questionId));
  const game = question.ok ? await getPlayerServicesGameStore(context).getByKey(question.data.gameId) : null;

  if (!question.ok || !game) {
    return refusalPage('expired');
  }

  const publishedTitle = game.title ? null : await publishedTitleAt(game, question.data.returnTo, context);
  const questionHtml = renderQuestionPage({
    gameName: game.title || publishedTitle || UNTITLED_GAME_NAME,
    developerName: game.developerName || UNNAMED_DEVELOPER_NAME,
    displayName: question.data.displayName,
    avatarUrl: question.data.avatarUrl,
    requestId: questionId,
    brandName: brand.productName,
  });

  return pageAnswer(questionHtml, HTTP_OK);
}

/**
 * `POST /players/sign-in/question` (form: `request`, `answer` = `agree` or `decline`) — the player answered.
 *
 * @param request - The form post of the question page.
 * @param context - The Remix load context.
 * @param _now - The current time, in milliseconds since the epoch. Not read: the store keeps this step's clock.
 * @returns A 303 back to the game with `cwx_code` and `cwx_state`, or with `cwx_error=declined` and `cwx_state`;
 *   a refusal page when the form is malformed or the question ran out of time.
 */
export async function answerQuestion(request: Request, context: unknown, _now: number): Promise<Response> {
  const form = await readAnswerForm(request);
  const questionId = form?.get('request');
  const answer = form?.get('answer');
  const config = readPlayerServicesConfig(context);

  if (typeof questionId !== 'string' || !ISSUED_ID_PATTERN.test(questionId)) {
    return refusalPage('invalid');
  }

  if (answer !== 'agree' && answer !== 'decline') {
    return refusalPage('invalid');
  }

  if (!config) {
    return refusalPage('expired');
  }

  const finished = await closeQuestion(config, questionId, answer === 'agree');

  return finished.ok ? redirectAnswer(finished.address, HTTP_SEE_OTHER) : refusalPage('expired');
}

/**
 * `POST /api/players/services` with `{ gameKey }` — tells a game what it can use, and makes the game in the store
 * when that is still owed.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `{ ok: true, signIn: true, leaderboards: true }`, or a refusal.
 */
export async function answerServicesCall(request: Request, context: unknown, now: number): Promise<Response> {
  if (await isOverPublicLimit(request, 'services', SERVICES_LIMIT, now)) {
    return publicRefusal('rate_limited');
  }

  return answerSafely('services', async () => {
    const call = await readGameCall(request, context, now);

    if (call instanceof Response) {
      return call;
    }

    const isStoreReady = await ensureGameInStore(call.game, call.config, context, now);

    return isStoreReady ? publicOk({ signIn: true, leaderboards: true }) : publicRefusal('server_error');
  });
}

/**
 * `POST /api/players/session` with `{ call, gameKey, … }` — the four session calls of a game.
 *
 * It counts the call against the caller's address and hands the request to the function its `call` field names.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The named call's answer; `invalid_request` for an unknown call, `rate_limited` over the limit.
 */
export async function answerSessionCall(request: Request, context: unknown, now: number): Promise<Response> {
  if (await isOverPublicLimit(request, 'session', SESSION_LIMIT, now)) {
    return publicRefusal('rate_limited');
  }

  const body = await readCallBody(request);
  const callName = body?.call;
  const handler = typeof callName === 'string' ? SESSION_CALL_HANDLERS.get(callName) : undefined;

  if (!handler) {
    return publicRefusal('invalid_request');
  }

  return answerSafely(`session ${String(callName)}`, () => handler(request, context, now));
}

/**
 * Session call `exchange` with `{ gameKey, code, verifier }` — turns the code of a finished sign-in into the
 * game's token. A code works once, for the game it was made for, with the verifier its challenge came from.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `{ ok: true, token, expiresAt, player: { playerId, displayName, avatarUrl } }`, or `code_invalid`.
 */
export async function exchangeSignInCode(request: Request, context: unknown, now: number): Promise<Response> {
  const call = await readGameCall(request, context, now);

  if (call instanceof Response) {
    return call;
  }

  const { code, verifier } = call.body;
  const isCodeShaped = typeof code === 'string' && code.length > 0 && code.length <= MAXIMUM_CODE_LENGTH;

  if (!isCodeShaped || typeof verifier !== 'string' || !VERIFIER_PATTERN.test(verifier)) {
    return publicRefusal('invalid_request');
  }

  const token = `${TOKEN_PREFIX}${randomToken(ISSUED_ID_BYTES)}`;
  const redeemed = await redeemCode(call.config, {
    codeHash: await sha256Hex(code),
    gameKey: call.game.gameKey,
    challenge: await challengeOf(verifier),
    tokenHash: await sha256Hex(token),
  });

  if (!redeemed.ok) {
    return publicRefusal(redeemed.code);
  }

  if (redeemed.data === null) {
    return publicRefusal('code_invalid');
  }

  if (call.game.firstUsedAt === null) {
    await getPlayerServicesGameStore(context).update(call.game.gameKey, { firstUsedAt: new Date(now).toISOString() });
  }

  const { player, expiresAt } = redeemed.data;

  return publicOk({
    token,
    expiresAt,
    player: {
      playerId: `${PLAYER_ID_PREFIX}${player.discordId}`,
      displayName: player.displayName,
      avatarUrl: player.avatarUrl,
    },
  });
}

/**
 * Session call `statement` with `{ gameKey, gameId }` and the token — signs what the game's own Game Backend
 * needs to sign this player in (D21).
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `{ ok: true, statement }`; `not_found` when the game has no Game Backend, `not_set_up` when this
 *   server cannot sign.
 */
export async function issueStatement(request: Request, context: unknown, now: number): Promise<Response> {
  const call = await readPlayerCall(request, context, now);

  if (call instanceof Response) {
    return call;
  }

  const { gameId } = call.body;

  if (typeof gameId !== 'string' || !isValidGameId(gameId)) {
    return publicRefusal('invalid_request');
  }

  if (!call.game.backendRef) {
    return publicRefusal('not_found');
  }

  try {
    const statement = signSignInStatement(
      { projectRef: call.game.backendRef, gameId, player: call.player },
      context,
      now,
    );

    return publicOk({ statement });
  } catch (error) {
    if (error instanceof NotConfiguredError) {
      return publicRefusal('not_set_up');
    }

    throw error;
  }
}

/**
 * Session call `sign-out` with `{ gameKey }` and the token — ends that one session.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `{ ok: true }` whenever the game resolves, also without a token or with one that is already gone:
 *   the game forgets its token either way.
 */
export async function endPlayerSession(request: Request, context: unknown, now: number): Promise<Response> {
  const call = await readGameCall(request, context, now);

  if (call instanceof Response) {
    return call;
  }

  const token = bearerTokenOf(request);

  if (token) {
    const ended = await endSession(call.config, await sha256Hex(token));

    if (!ended.ok) {
      logger.warn(`Could not end a session in the store: ${ended.code}`);
    }
  }

  return publicOk();
}

/**
 * Session call `delete-account` with `{ gameKey }` and the token — removes the player's agreement, sessions and
 * simple scores for this game. Their next sign-in to it asks the question again.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `{ ok: true }` once the record is gone, or a refusal.
 */
export async function deletePlayerAccount(request: Request, context: unknown, now: number): Promise<Response> {
  const call = await readPlayerCall(request, context, now);

  if (call instanceof Response) {
    return call;
  }

  const deleted = await deletePlayerFromGame(call.config, call.game.gameKey, call.player.discordId);

  return deleted.ok ? publicOk() : publicRefusal(deleted.code);
}

/** The function that answers each session call, by the `call` field of the body. */
const SESSION_CALL_HANDLERS: ReadonlyMap<string, RequestHandler> = new Map<string, RequestHandler>([
  ['exchange', exchangeSignInCode],
  ['statement', issueStatement],
  ['sign-out', endPlayerSession],
  ['delete-account', deletePlayerAccount],
]);

/**
 * Runs a JSON call so a fault on our side is answered, never thrown: a thrown error would reach the game's page
 * without the headers that let it read the answer.
 *
 * @param callLabel - What is being answered, for the log line. Never a secret.
 * @param answer - The call.
 * @returns The call's answer, or `server_error`.
 */
async function answerSafely(callLabel: string, answer: () => Promise<Response>): Promise<Response> {
  try {
    return await answer();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error(`The ${callLabel} call failed: ${reason}`);

    return publicRefusal('server_error');
  }
}

/**
 * Reads the JSON object of a call. A request's body can be read only once, and `answerSessionCall` and the call
 * it hands the request to both need it, so the first read is kept for as long as the request lives.
 *
 * @param request - The call.
 * @returns The object, or `null` when the body is too large, is not JSON or is not an object.
 */
function readCallBody(request: Request): Promise<Record<string, unknown> | null> {
  const knownBody = callBodyByRequest.get(request);

  if (knownBody) {
    return knownBody;
  }

  const body = readPublicBody(request);

  callBodyByRequest.set(request, body);

  return body;
}

/**
 * Reads a JSON call's body and resolves its game.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The body, the game and the settings, or the refusal to answer with.
 */
async function readGameCall(request: Request, context: unknown, now: number): Promise<GameCall | Response> {
  const body = await readCallBody(request);

  if (!body) {
    return publicRefusal('invalid_request');
  }

  const resolved = await resolveGame(body.gameKey, context, now);

  return resolved.ok ? { body, game: resolved.game, config: resolved.config } : publicRefusal(resolved.reason);
}

/**
 * Reads a JSON call that must come with the game's token.
 *
 * @param request - The call.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The call with its player, or the refusal: `sign_in_required` without a token, or with one that is
 *   unknown, ran out or belongs to another game.
 */
async function readPlayerCall(request: Request, context: unknown, now: number): Promise<PlayerCall | Response> {
  const call = await readGameCall(request, context, now);

  if (call instanceof Response) {
    return call;
  }

  const token = bearerTokenOf(request);

  if (!token) {
    return publicRefusal('sign_in_required');
  }

  const tokenHash = await sha256Hex(token);
  const player = await readSessionPlayer(call.config, tokenHash, call.game.gameKey);

  return player.ok ? { ...call, player: player.data, tokenHash } : publicRefusal(player.code);
}

/**
 * Makes the game in the store when that is still owed, and records that it is there.
 *
 * @param game - The game, as the registry holds it.
 * @param config - The Player Services settings.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns True when the store has the game; false when the store could not make it.
 */
async function ensureGameInStore(
  game: PlayerServicesGame,
  config: PlayerServicesConfig,
  context: unknown,
  now: number,
): Promise<boolean> {
  if (game.storeReadyAt !== null) {
    return true;
  }

  const ensured = await ensureStoreGame(config, game.gameKey, game.title || UNTITLED_GAME_NAME);

  if (!ensured.ok) {
    logger.warn(`Could not make game ${game.gameKey} in the store: ${ensured.code}`);

    return false;
  }

  await getPlayerServicesGameStore(context).update(game.gameKey, { storeReadyAt: new Date(now).toISOString() });

  return true;
}

/**
 * Whether a sign-in for this game may return to this address: the App Builder's own origin only for the game's
 * own developer (correction C4), every other address by the game's list (D18).
 *
 * @param game - The game being signed in to.
 * @param returnTo - The address the game's page asked to return to.
 * @param returnOrigin - Its origin.
 * @param appOrigin - The App Builder's own origin.
 * @param request - The request; its App Builder session is read only for a return to `appOrigin`.
 * @param context - The Remix load context.
 * @returns True when the player may be sent back there.
 */
async function mayReturnTo(
  game: PlayerServicesGame,
  returnTo: string,
  returnOrigin: string,
  appOrigin: string,
  request: Request,
  context: unknown,
): Promise<boolean> {
  if (returnOrigin === appOrigin) {
    const developerId = await readSignedInDeveloperId(request, context);

    if (developerId !== game.ownerId) {
      return false;
    }
  }

  return isReturnAddressAllowed(game, returnTo, appOrigin, context);
}

/**
 * Reads who the App Builder session of a request belongs to. The one place Player Services read a cookie (C4).
 *
 * @param request - The request.
 * @param context - The Remix load context.
 * @returns The signed-in account's id, or `null` when nobody is signed in or the session could not be read.
 */
async function readSignedInDeveloperId(request: Request, context: unknown): Promise<string | null> {
  if (testDeveloperReader) {
    return testDeveloperReader(request, context);
  }

  try {
    return (await getUser(request, context))?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Records a new sign-in in the store, once the game runs: the owner's plan is open and the store has the game.
 *
 * @param game - The game being signed in to.
 * @param config - The Player Services settings.
 * @param page - What the game's page sent: where to return, its state and its proof-key challenge.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The new sign-in's id, which Discord carries as its `state`; `null` when sign-in is unavailable.
 */
async function openSignIn(
  game: PlayerServicesGame,
  config: PlayerServicesConfig,
  page: { returnTo: string; clientState: string; challenge: string },
  context: unknown,
  now: number,
): Promise<string | null> {
  if ((await readGameAccess(game.ownerId, context, now)) !== 'open') {
    return null;
  }

  if (!(await ensureGameInStore(game, config, context, now))) {
    return null;
  }

  const signInId = randomToken(ISSUED_ID_BYTES);
  const begun = await beginSignIn(config, {
    signInHash: await sha256Hex(signInId),
    gameKey: game.gameKey,
    returnTo: page.returnTo,
    clientState: page.clientState,
    challenge: page.challenge,
  });

  if (!begun.ok) {
    logger.warn(`Could not begin a sign-in for game ${game.gameKey}: ${begun.code}`);

    return null;
  }

  return signInId;
}

/**
 * Asks Discord who came back from its authorize screen, and keeps what it said in the store.
 *
 * @param config - The Player Services settings.
 * @param discordCode - The code Discord sent the player back with.
 * @param redirectUri - The callback address the authorize screen was given.
 * @returns The player, or `null` when Discord or the store could not answer.
 */
async function identifyReturnedPlayer(
  config: PlayerServicesConfig,
  discordCode: string,
  redirectUri: string,
): Promise<DiscordPlayer | null> {
  if (discordCode.length === 0 || discordCode.length > MAXIMUM_DISCORD_CODE_LENGTH) {
    return null;
  }

  const identity = await identifyDiscordPlayer(config, discordCode, redirectUri);

  if (identity.kind === 'refused') {
    logger.warn(`Discord could not identify a player: ${identity.reason}`);

    return null;
  }

  const recorded = await recordPlayer(config, identity.player);

  if (!recorded.ok) {
    logger.warn(`Could not record a player in the store: ${recorded.code}`);

    return null;
  }

  return identity.player;
}

/**
 * Ends a question in the store and works out where the player goes next.
 *
 * @param config - The Player Services settings.
 * @param questionId - The question's id.
 * @param agreed - Whether the player agreed.
 * @returns The game's address with `cwx_code` and `cwx_state`, or with `cwx_error=declined` and `cwx_state`;
 *   `ok: false` when the question ran out of time or the store failed.
 */
async function closeQuestion(
  config: PlayerServicesConfig,
  questionId: string,
  agreed: boolean,
): Promise<{ ok: true; address: string } | { ok: false }> {
  const code = randomToken(ISSUED_ID_BYTES);
  const finished = await finishSignIn(config, {
    questionHash: await sha256Hex(questionId),
    agreed,
    codeHash: await sha256Hex(code),
  });

  return finished.ok ? { ok: true, address: finishedAddressOf(finished.data, code) } : { ok: false };
}

/**
 * Where a finished sign-in sends the player.
 *
 * @param finished - How the sign-in ended, as the store answered.
 * @param code - The single-use code made for it. Only handed over when the player agreed.
 * @returns The game's address with the code, or with `cwx_error=declined`.
 */
function finishedAddressOf(finished: FinishedSignIn, code: string): string {
  const declined: SignInError = 'declined';
  const outcome: Record<string, string> = finished.agreed ? { cwx_code: code } : { cwx_error: declined };

  return returnAddressWith(finished.returnTo, { ...outcome, cwx_state: finished.clientState });
}

/**
 * Sends the player back to the game without signing them in.
 *
 * @param returnTo - The game's address. It passed the game's list when the sign-in began.
 * @param clientState - The state the game's page sent.
 * @param error - Why: the player declined, cancelled at Discord, or sign-in is unavailable.
 * @returns A 302 to the game's address with `cwx_error` and `cwx_state`.
 */
function errorReturn(returnTo: string, clientState: string, error: SignInError): Response {
  return redirectAnswer(returnAddressWith(returnTo, { cwx_error: error, cwx_state: clientState }));
}

/**
 * Appends fields to a game's return address, keeping the query it already has.
 *
 * @param returnTo - The address the game's page asked to return to. It parsed when the sign-in began.
 * @param fields - The `cwx_…` fields to add.
 * @returns The address to send the player to.
 */
function returnAddressWith(returnTo: string, fields: Record<string, string>): string {
  const address = new URL(returnTo);

  for (const [name, value] of Object.entries(fields)) {
    address.searchParams.set(name, value);
  }

  return address.toString();
}

/**
 * The origin of an address.
 *
 * @param address - Any text.
 * @returns Its origin, or `null` when it is not an address.
 */
function originOf(address: string): string | null {
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

/**
 * The App Builder's own origin, as this request sees it.
 *
 * @param request - The request.
 * @param context - The Remix load context.
 * @returns The origin, e.g. `https://codewrx.ai`.
 */
function appOriginOf(request: Request, context: unknown): string {
  return new URL(appUrlForRequest(request, context)).origin;
}

/**
 * The proof-key challenge of a verifier: its SHA-256 as base64url without padding (D17).
 *
 * @param verifier - The verifier the game's page kept.
 * @returns The challenge that page sent when the sign-in began, when the verifier is the right one.
 */
async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));

  return Buffer.from(digest).toString('base64url');
}

/**
 * Reads the form the question page posted.
 *
 * @param request - The post.
 * @returns The form, or `null` when it is larger than a question's answer can be or is not a form.
 */
async function readAnswerForm(request: Request): Promise<FormData | null> {
  const declaredByteCount = Number(request.headers.get('content-length') ?? '0');

  if (declaredByteCount > MAXIMUM_ANSWER_FORM_BYTES) {
    return null;
  }

  try {
    return await request.formData();
  } catch {
    return null;
  }
}

/**
 * Answers a page that says the sign-in cannot continue.
 *
 * @param kind - Why.
 * @param status - The HTTP status; 400 unless given.
 * @returns The refusal page. Never a redirect.
 */
function refusalPage(kind: RefusalKind, status: number = HTTP_BAD_REQUEST): Response {
  return pageAnswer(renderRefusalPage(kind), status);
}

/**
 * Sends the player on to another address.
 *
 * @param location - Where to: Discord, the question page or the game's own page.
 * @param status - 302 unless given; 303 after a form post and on the way to the question.
 * @returns The redirect: never cached, and it hands the next page no referrer.
 */
function redirectAnswer(location: string, status: number = HTTP_FOUND): Response {
  return new Response(null, {
    status,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}
