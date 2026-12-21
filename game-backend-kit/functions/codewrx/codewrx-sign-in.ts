/**
 * `POST /sign-in/codewrx` — signs a player in from a sign-in they made at CODEWRX (codewrx-player-services D21).
 *
 * A game whose sign-in is held by CODEWRX never sends its player to this backend's own Discord application.
 * CODEWRX proves the player's Discord identity and signs a statement naming this backend, the game and the
 * player, with the same key that signs the backend's pass. The game hands the statement here; the function
 * checks it, finds the player's account by Discord id — the same account a browser Discord sign-in or an
 * Activity made — or creates one, and answers a one-time `tokenHash` the Discord Game Client redeems with
 * `verifyOtp({ type: 'magiclink', token_hash })`. From there the session is an ordinary session of this backend.
 *
 * The statement is the only proof, so nothing here trusts the request beyond it, and a statement works once.
 * Refusals: `invalid_request` (no statement or game in the body), `backend_offline` (D58), `statement_invalid`
 * (not signed by CODEWRX, expired, for another backend or game, or already used) and `not_found` (a game this
 * backend does not have).
 *
 * 🔴 The statement and the token hash are secrets: never logged.
 */
import { answerOk, HTTP_STATUS, readJsonObject, refuse, statusForDatabaseCode, type RouteAnswer } from './answers';
import { createSignInTokenHash, updateAccountMetadata, type AuthAccount } from './auth-admin';
import { findOrCreateDiscordAccount, type DiscordUser } from './discord-accounts';
import type { FunctionEnvironment } from './environment';
import { readSignInStatement, type SignInStatement } from './pass';
import { callRpc } from './postgrest';

/** The longest statement accepted, in characters. */
const MAXIMUM_STATEMENT_LENGTH = 4096;

/** A Discord user id: a snowflake, digits only. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** The code the database raises for a game this backend does not have. */
const GAME_NOT_FOUND_CODE = 'not_found';

/**
 * Handles `POST /sign-in/codewrx` with body `{ statement, gameId }`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, tokenHash }`, or a refusal.
 */
export async function signInFromCodewrx(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const signedStatement = body?.statement;
  const gameId = body?.gameId;
  const isStatement =
    typeof signedStatement === 'string' &&
    signedStatement.length > 0 &&
    signedStatement.length <= MAXIMUM_STATEMENT_LENGTH;

  if (!isStatement || typeof gameId !== 'string') {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const online = await callRpc<null>(environment, 'codewrx_private', 'require_online', {}, environment.secretKey);

  if (!online.ok) {
    return refuse(statusForDatabaseCode(online.code), online.code);
  }

  const statement = await readSignInStatement(environment, signedStatement, Date.now());

  if (!statement || statement.gameId !== gameId || !DISCORD_ID_PATTERN.test(statement.discordId)) {
    return refuse(HTTP_STATUS.badRequest, 'statement_invalid');
  }

  const refusal = await refusalForGameOrReuse(environment, statement);

  if (refusal) {
    return refusal;
  }

  const account = await signedInAccountOf(environment, statement);
  const tokenHash = account?.email ? await createSignInTokenHash(environment, account.email) : null;

  return tokenHash ? answerOk({ tokenHash }) : refuse(HTTP_STATUS.serverError, 'server_error');
}

/**
 * Checks that this backend has the statement's game, then marks the statement used.
 *
 * The game is checked first so a statement for a game that is not here is never spent on a `not_found`.
 *
 * @param environment - The function's settings.
 * @param statement - The checked statement.
 * @returns The refusal — `not_found`, `statement_invalid` for a statement used before, or `server_error` when
 * the database could not answer — or `null` when the sign-in may go on.
 */
async function refusalForGameOrReuse(
  environment: FunctionEnvironment,
  statement: SignInStatement,
): Promise<RouteAnswer | null> {
  const game = await callRpc<null>(
    environment,
    'codewrx_private',
    'require_game',
    { game_id: statement.gameId },
    environment.secretKey,
  );

  if (!game.ok) {
    return game.code === GAME_NOT_FOUND_CODE
      ? refuse(HTTP_STATUS.notFound, GAME_NOT_FOUND_CODE)
      : refuse(HTTP_STATUS.serverError, 'server_error');
  }

  const firstUse = await callRpc<boolean>(
    environment,
    'codewrx_private',
    'use_sign_in_statement',
    { nonce: statement.nonce },
    environment.secretKey,
  );

  if (!firstUse.ok) {
    return refuse(HTTP_STATUS.serverError, 'server_error');
  }

  return firstUse.data === true ? null : refuse(HTTP_STATUS.badRequest, 'statement_invalid');
}

/**
 * The account of the statement's player — the one that already has their Discord id, else a new confirmed
 * account — with its profile fields refreshed from the statement.
 *
 * The refresh runs for every account, new or existing, so the access-token hook reads the statement's profile
 * when the client redeems the token. It never writes `provider`: an account keeps the way it was first made.
 * A failed refresh does not stop the sign-in.
 *
 * @param environment - The function's settings.
 * @param statement - The checked statement.
 * @returns The account, or `null` when the database or Auth failed.
 */
async function signedInAccountOf(
  environment: FunctionEnvironment,
  statement: SignInStatement,
): Promise<AuthAccount | null> {
  const account = await findOrCreateDiscordAccount(environment, discordUserOf(statement));

  if (!account) {
    return null;
  }

  await updateAccountMetadata(environment, account.id, {
    discord_id: statement.discordId,
    username: statement.username,
    display_name: statement.displayName,
    avatar_url: statement.avatarUrl,
  });

  return account;
}

/**
 * The Discord user a statement names. CODEWRX asks Discord for identity only, so there is never an email.
 *
 * @param statement - The checked statement.
 * @returns The Discord user.
 */
function discordUserOf(statement: SignInStatement): DiscordUser {
  return {
    id: statement.discordId,
    username: statement.username,
    displayName: statement.displayName,
    avatarUrl: statement.avatarUrl,
    verifiedEmail: null,
  };
}
