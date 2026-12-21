/**
 * The statement CODEWRX signs so a developer's Game Backend can sign a player in (codewrx-player-services D21).
 *
 * A game that uses CODEWRX's Discord sign-in and also has a Game Backend needs a session of that backend. CODEWRX
 * has already proven who the player is, so it signs a short statement saying so; the backend's kit route
 * `POST /sign-in/codewrx` checks the signature, the service, the expiry, its own project ref, the game and that the
 * nonce was never used, then answers a one-time sign-in token.
 *
 * The statement is signed with the Game Backend pass key (`signPass`), which every backend already holds the public
 * half of. 🔴 A statement signs a player in for two minutes: nothing here logs one.
 */
import { signPass } from '~/lib/.server/game-backend/signed-pass';
import { randomToken } from './public-answers';

/** How long a sign-in statement is valid, in seconds. */
export const STATEMENT_VALID_SECONDS = 120;

/** What a backend reads in the `service` claim of a sign-in statement. */
const STATEMENT_SERVICE = 'player_sign_in';

/** Random bytes in a statement's nonce; a backend remembers the nonce so a statement works once. */
const STATEMENT_NONCE_BYTES = 16;

/** The player a statement names: who Discord said they are, as the Player Services store holds them. */
export interface StatementPlayer {
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

/** What a statement is signed for. */
export interface SignInStatementInput {
  /** The Supabase project ref of the Game Backend that will accept the statement. */
  projectRef: string;

  /** The game's ID inside that backend (the developer's game ID, never the game key). */
  gameId: string;

  /** The player CODEWRX signed in. */
  player: StatementPlayer;
}

/**
 * Signs what a Game Backend needs to sign a player in (D21).
 *
 * @param input - The backend, the game and the player.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The statement in the wire format of a pass. Never log it.
 * @throws NotConfiguredError when the pass key is missing or unusable.
 */
export function signSignInStatement(input: SignInStatementInput, context: unknown, now: number): string {
  const claims: Record<string, unknown> = {
    service: STATEMENT_SERVICE,
    projectRef: input.projectRef,
    gameId: input.gameId,
    discordId: input.player.discordId,
    username: input.player.username,
    displayName: input.player.displayName,
    avatarUrl: input.player.avatarUrl,
    nonce: randomToken(STATEMENT_NONCE_BYTES),
    issuedAt: new Date(now).toISOString(),
    validForSeconds: STATEMENT_VALID_SECONDS,
  };

  return signPass(claims, context);
}
