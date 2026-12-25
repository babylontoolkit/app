/**
 * What CODEWRX Player Services ask of their store (codewrx-player-services D13, D15, D17; one-platform-database D2).
 *
 * The store is the two `codewrx` schemas of Platform Services: the Game Backend kit's SQL plus one overlay file
 * (`game-backend-kit/player-services/100_player_services.sql`). This module is the only one that names an
 * overlay or kit function of the store: each export is one call to the function of the same purpose, with the
 * argument names of its SQL parameters.
 *
 * Every argument of a call is always sent: the kit's functions have no defaults, so a value the caller did not
 * give goes as `null`.
 */
import type { PlayerServicesConfig } from './config';
import { callStore, type StoreResult } from './store-client';

/** The schema every overlay function and every kit service function lives in. */
const OVERLAY_SCHEMA = 'codewrx_private';

/** The schema of the kit's player functions that need no signed-in player (`list_boards`, `top_scores`). */
const PLAYER_SCHEMA = 'codewrx';

/** A player as the store holds them. */
export interface StorePlayer {
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

/** What Discord told CODEWRX about a player. */
export interface DiscordPlayer {
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

/** A sign-in that is waiting for Discord, as `platform_sign_in_at_discord` answers. */
export interface PendingSignIn {
  gameId: string;
  returnTo: string;
  clientState: string;
}

/** A sign-in after Discord, as `platform_identify_sign_in` answers. */
export interface IdentifiedSignIn extends PendingSignIn {
  hasAgreed: boolean;
}

/** What the question page shows, as `platform_question` answers. */
export interface SignInQuestion {
  gameId: string;
  returnTo: string;
  displayName: string;
  avatarUrl: string | null;
}

/** How a sign-in ended, as `platform_finish_sign_in` answers. */
export interface FinishedSignIn {
  returnTo: string;
  clientState: string;
  agreed: boolean;
}

/** A new session, as `platform_redeem_code` answers (`null` data when the code did not match). */
export interface RedeemedSession {
  player: StorePlayer;
  expiresAt: string;
}

/** What `beginSignIn` records. Every hash is the hex SHA-256 of a value only the browser and the server hold. */
export interface BeginSignInInput {
  signInHash: string;
  gameKey: string;
  returnTo: string;
  clientState: string;
  challenge: string;
}

/** What `identifySignIn` records once Discord has named the player. */
export interface IdentifySignInInput {
  signInHash: string;
  discordId: string;
  questionHash: string;
}

/** The player's answer to the question, and the code to hand the game when they agreed. */
export interface FinishSignInInput {
  questionHash: string;
  agreed: boolean;
  codeHash: string;
}

/** A code with the game and proof key it must match, and the token the new session is kept under. */
export interface RedeemCodeInput {
  codeHash: string;
  gameKey: string;
  challenge: string;
  tokenHash: string;
}

/** One player on one simple board. */
export interface PlayerBoardInput {
  gameKey: string;
  discordId: string;
  boardId: string;
}

/** A score a player posts to a simple board. */
export interface PostSimpleScoreInput extends PlayerBoardInput {
  score: number;
  metadata: Record<string, unknown> | null;
}

/** A read of the scores around a player's own. */
export interface ReadScoresAroundInput extends PlayerBoardInput {
  /** How many entries above and below (1–25), or `null` for the kit's default of 5. */
  window: number | null;
}

/** A read of a simple board's best scores. */
export interface ReadTopScoresInput {
  gameKey: string;
  boardId: string;

  /** How many entries, or `null` for the kit's default. */
  limit: number | null;

  /** The season to read (from 1), or `null` for the current one. */
  season: number | null;
}

/** A simple board to show, hide or archive. */
export interface SetSimpleBoardVisibilityInput {
  gameKey: string;
  boardId: string;

  /** `shown`, `hidden` or `archived`. */
  visibility: string;
}

/** A read of one page of a simple board's live scores, for the game's developer. */
export interface ReadSimpleBoardEntriesInput {
  gameKey: string;
  boardId: string;

  /** The season to read (from 1), or `null` for the current one. */
  season: number | null;

  /** The page, from 1. */
  page: number;
}

/** A player to leave out of, or bring back onto, every simple board of one game. */
export interface SetSimplePlayerHiddenInput {
  gameKey: string;
  discordId: string;
  isHidden: boolean;
}

/** One score to remove from one game's simple boards. */
export interface RemoveSimpleScoreInput {
  gameKey: string;

  /** The score's row id, as the board's entries name it. */
  scoreId: number;

  /** Why it is removed, at most 200 characters; `''` records the kit's default reason. */
  reason: string;
}

/**
 * Makes the game in the store on its first call, with its first leaderboard (`high-scores`).
 * @param config - The Player Services settings.
 * @param gameKey - The game key (`cwx-…`), the game's id in the store.
 * @param name - The game's name; an empty one is stored as `Untitled game`.
 * @returns `created: true` only for the call that made the game.
 */
export function ensureStoreGame(
  config: PlayerServicesConfig,
  gameKey: string,
  name: string,
): Promise<StoreResult<{ created: boolean }>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_ensure_game', { game_id: gameKey, name });
}

/**
 * Keeps what Discord said about a player. The first sign-in makes their row; a player never gets an account.
 * @param config - The Player Services settings.
 * @param player - The player as Discord named them.
 * @returns `null` data when the player is recorded. Two first sign-ins of one player at the same moment both answer
 * `ok` and share one row.
 */
export function recordPlayer(config: PlayerServicesConfig, player: DiscordPlayer): Promise<StoreResult<null>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_record_player', {
    discord_id: player.discordId,
    username: player.username,
    display_name: player.displayName,
    avatar_url: player.avatarUrl,
  });
}

/**
 * Records a sign-in that is on its way to Discord. It waits there for 10 minutes.
 * @param config - The Player Services settings.
 * @param input - The sign-in's hash, its game, where to return and the page's state and proof-key challenge.
 * @returns `null` data when it is recorded; `23503` (a PostgREST code) when the store has no such game.
 */
export function beginSignIn(config: PlayerServicesConfig, input: BeginSignInInput): Promise<StoreResult<null>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_begin_sign_in', {
    sign_in_hash: input.signInHash,
    game_id: input.gameKey,
    return_to: input.returnTo,
    client_state: input.clientState,
    challenge: input.challenge,
  });
}

/**
 * Reads a sign-in that is still waiting for Discord.
 * @param config - The Player Services settings.
 * @param signInHash - The sign-in's hash.
 * @returns The sign-in, or `sign_in_expired`.
 */
export function readSignInAtDiscord(
  config: PlayerServicesConfig,
  signInHash: string,
): Promise<StoreResult<PendingSignIn>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_sign_in_at_discord', { sign_in_hash: signInHash });
}

/**
 * Moves a sign-in from Discord to the question, now that the player is known.
 * @param config - The Player Services settings.
 * @param input - The sign-in's hash, the player's Discord id and the hash the question page is found by.
 * @returns The sign-in with `hasAgreed` (whether this player already agreed for this game), or `sign_in_expired`.
 */
export function identifySignIn(
  config: PlayerServicesConfig,
  input: IdentifySignInInput,
): Promise<StoreResult<IdentifiedSignIn>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_identify_sign_in', {
    sign_in_hash: input.signInHash,
    discord_id: input.discordId,
    question_hash: input.questionHash,
  });
}

/**
 * Reads what the question page shows.
 * @param config - The Player Services settings.
 * @param questionHash - The hash the question is found by.
 * @returns The game, the return address and the player's name and picture, or `sign_in_expired`.
 */
export function readQuestion(config: PlayerServicesConfig, questionHash: string): Promise<StoreResult<SignInQuestion>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_question', { question_hash: questionHash });
}

/**
 * Ends the question. An agreement is kept and a single-use code waits 2 minutes; a refusal keeps nothing.
 * @param config - The Player Services settings.
 * @param input - The question's hash, the answer and the hash of the code to hand the game.
 * @returns Where to return with what the page sent as its state, or `sign_in_expired`.
 */
export function finishSignIn(
  config: PlayerServicesConfig,
  input: FinishSignInInput,
): Promise<StoreResult<FinishedSignIn>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_finish_sign_in', {
    question_hash: input.questionHash,
    agreed: input.agreed,
    code_hash: input.codeHash,
  });
}

/**
 * Redeems a code for a session of 30 days. A code that exists is spent by this call whatever it answers.
 * @param config - The Player Services settings.
 * @param input - The code's hash, the game and proof-key challenge it must match, and the new token's hash.
 * @returns The session, or `null` data when the code is unknown, spent, expired or does not match.
 */
export function redeemCode(
  config: PlayerServicesConfig,
  input: RedeemCodeInput,
): Promise<StoreResult<RedeemedSession | null>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_redeem_code', {
    code_hash: input.codeHash,
    game_id: input.gameKey,
    challenge: input.challenge,
    token_hash: input.tokenHash,
  });
}

/**
 * Reads the player a token stands for, extending the session at most once a day.
 * @param config - The Player Services settings.
 * @param tokenHash - The hex SHA-256 of the token the game presented.
 * @param gameKey - The game the token was presented for.
 * @returns The player, or `sign_in_required` when the token is unknown, expired or another game's.
 */
export function readSessionPlayer(
  config: PlayerServicesConfig,
  tokenHash: string,
  gameKey: string,
): Promise<StoreResult<StorePlayer>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_session_player', { token_hash: tokenHash, game_id: gameKey });
}

/**
 * Ends one session (sign-out).
 * @param config - The Player Services settings.
 * @param tokenHash - The hex SHA-256 of the session's token.
 * @returns `null` data, also when there was no such session.
 */
export function endSession(config: PlayerServicesConfig, tokenHash: string): Promise<StoreResult<null>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_end_session', { token_hash: tokenHash });
}

/**
 * Removes one player's agreement, sessions and simple scores for one game.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @param discordId - The player's Discord id.
 * @returns `null` data when they are gone; `not_found` when the store has no such game.
 */
export function deletePlayerFromGame(
  config: PlayerServicesConfig,
  gameKey: string,
  discordId: string,
): Promise<StoreResult<null>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_delete_player_from_game', {
    game_id: gameKey,
    discord_id: discordId,
  });
}

/**
 * Removes a game from the store with its boards, scores, agreements, sign-ins and sessions.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @returns `null` data, also when the store had no such game.
 */
export function deleteStoreGame(config: PlayerServicesConfig, gameKey: string): Promise<StoreResult<null>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_delete_game', { game_id: gameKey });
}

/**
 * Removes everything the store holds about one player.
 * @param config - The Player Services settings.
 * @param discordId - The player's Discord id.
 * @returns True when all of it is gone (also when the store never knew the player).
 */
export async function deletePlayerEverywhere(config: PlayerServicesConfig, discordId: string): Promise<boolean> {
  const removed = await callStore<boolean>(config, OVERLAY_SCHEMA, 'platform_delete_player', { discord_id: discordId });

  return removed.ok;
}

/**
 * Saves a simple board: always Casual, never reset, at most 5 a game that are not archived.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @param board - The board as the panel's form sends it (`boardId`, `name`, `sortOrder`, …).
 * @returns The saved board as the kit's `board_save` answers it, or `competitive_board`, `limit_reached` or
 * the kit's own refusal.
 */
export function saveSimpleBoard(
  config: PlayerServicesConfig,
  gameKey: string,
  board: Record<string, unknown>,
): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_save_board', { game_id: gameKey, board });
}

/**
 * Posts a player's score to a simple board, under the kit's own range, rate and keep rules.
 * @param config - The Player Services settings.
 * @param input - The game, the player, the board, the score and its optional metadata.
 * @returns `{ rank }` as the kit's `post_score` answers it, or its refusal (`score_out_of_range`,
 * `rate_limited`, `not_found`, …); `sign_in_required` when the store does not know the player.
 */
export function postSimpleScore(
  config: PlayerServicesConfig,
  input: PostSimpleScoreInput,
): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_post_score', {
    game_id: input.gameKey,
    discord_id: input.discordId,
    board_id: input.boardId,
    score: input.score,
    metadata: input.metadata,
  });
}

/**
 * Reads the scores around a player's own on a simple board.
 * @param config - The Player Services settings.
 * @param input - The game, the player, the board and how many entries above and below.
 * @returns The entries as the kit's `scores_around_me` answers them (empty when the player has no score).
 */
export function readScoresAround(
  config: PlayerServicesConfig,
  input: ReadScoresAroundInput,
): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_scores_around', {
    game_id: input.gameKey,
    discord_id: input.discordId,
    board_id: input.boardId,
    window: input.window,
  });
}

/**
 * Reads a player's own score on a simple board.
 * @param config - The Player Services settings.
 * @param input - The game, the player and the board.
 * @returns The entry as the kit's `my_score` answers it, or `null` data when the player has none.
 */
export function readOwnScore(config: PlayerServicesConfig, input: PlayerBoardInput): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_my_score', {
    game_id: input.gameKey,
    discord_id: input.discordId,
    board_id: input.boardId,
  });
}

/**
 * Lists a game's simple boards the way a game sees them: the shown ones.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @returns The boards as the kit's `list_boards` answers them.
 */
export function listPublicBoards(config: PlayerServicesConfig, gameKey: string): Promise<StoreResult<unknown>> {
  return callStore(config, PLAYER_SCHEMA, 'list_boards', { game_id: gameKey });
}

/**
 * Reads the best scores of a simple board.
 * @param config - The Player Services settings.
 * @param input - The game, the board, how many entries and which season.
 * @returns The entries as the kit's `top_scores` answers them, or its refusal (`not_found`, `invalid_request`).
 */
export function readTopScores(config: PlayerServicesConfig, input: ReadTopScoresInput): Promise<StoreResult<unknown>> {
  return callStore(config, PLAYER_SCHEMA, 'top_scores', {
    game_id: input.gameKey,
    board_id: input.boardId,
    limit: input.limit,
    season: input.season,
  });
}

/**
 * Lists every simple board of a game for its developer: shown, hidden and archived.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @returns `{ boards, scoreKeyCreatedAt }` as the kit's `board_list` answers it.
 */
export function listOwnerBoards(config: PlayerServicesConfig, gameKey: string): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'board_list', { game_id: gameKey });
}

/**
 * Shows, hides or archives a simple board. Bringing an archived board back counts against the 5 a game may have.
 * @param config - The Player Services settings.
 * @param input - The game, the board and its new visibility.
 * @returns The board as the kit's `board_set_visibility` answers it, or `limit_reached`, `not_found` or
 * `invalid_request`.
 */
export function setSimpleBoardVisibility(
  config: PlayerServicesConfig,
  input: SetSimpleBoardVisibilityInput,
): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_set_board_visibility', {
    game_id: input.gameKey,
    board_id: input.boardId,
    visibility: input.visibility,
  });
}

/**
 * Reads one page of a simple board's live scores, hidden players included, for the game's developer.
 * @param config - The Player Services settings.
 * @param input - The game, the board, the season and the page.
 * @returns `{ season, entries, total }` as the kit's `board_entries` answers it, or `not_found`.
 */
export function readSimpleBoardEntries(
  config: PlayerServicesConfig,
  input: ReadSimpleBoardEntriesInput,
): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'board_entries', {
    game_id: input.gameKey,
    board_id: input.boardId,
    season: input.season,
    page: input.page,
  });
}

/**
 * Leaves a player out of every simple board of a game, or brings them back. Their scores are kept either way.
 * @param config - The Player Services settings.
 * @param input - The game, the player and whether they are hidden from now on.
 * @returns `{ hidden }` as the kit's `player_hide` or `player_unhide` answers it.
 */
export function setSimplePlayerHidden(
  config: PlayerServicesConfig,
  input: SetSimplePlayerHiddenInput,
): Promise<StoreResult<unknown>> {
  const functionName = input.isHidden ? 'player_hide' : 'player_unhide';

  return callStore(config, OVERLAY_SCHEMA, functionName, { game_id: input.gameKey, discord_id: input.discordId });
}

/**
 * Removes one live score, only when it belongs to this game.
 * @param config - The Player Services settings.
 * @param input - The game, the score's row id and the reason.
 * @returns `{ removed: true }`, or `score_missing` when this game has no such live score.
 */
export function removeSimpleScore(
  config: PlayerServicesConfig,
  input: RemoveSimpleScoreInput,
): Promise<StoreResult<unknown>> {
  return callStore(config, OVERLAY_SCHEMA, 'platform_remove_score', {
    game_id: input.gameKey,
    score_id: input.scoreId,
    reason: input.reason,
  });
}
