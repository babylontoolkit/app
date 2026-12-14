/** The browser's calls to `/api/game-servers/tokens` (SPEC §4.19). */
import type {
  CreateGameServerTokenRequest,
  CreateGameServerTokenResponse,
  GameServerTokenErrorResponse,
  GameServerTokenListResponse,
  RevokeGameServerTokenRequest,
  RevokeGameServerTokenResponse,
} from '~/types/game-server-tokens';

const TOKENS_URL = '/api/game-servers/tokens';
const NO_ANSWER_MESSAGE = 'The server did not answer. Please try again.';

/** A refusal. `message` is a sentence to show as it is. */
export class GameServerTokenRequestError extends Error {
  constructor(
    message: string,

    /** True when the account has no active plan, as far as the server can see right now. */
    readonly needsSubscription: boolean,
  ) {
    super(message);
    this.name = 'GameServerTokenRequestError';
  }
}

/**
 * Asks the tokens route.
 * @param body - What to change. Leave it out to read the list.
 * @throws {GameServerTokenRequestError} When the server refuses or does not answer.
 */
async function askTokensRoute<Answer>(
  body?: CreateGameServerTokenRequest | RevokeGameServerTokenRequest,
): Promise<Answer> {
  const init: RequestInit | undefined = body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  const response = await fetch(TOKENS_URL, init).catch(() => undefined);
  const answer: unknown = await response?.json().catch(() => undefined);

  if (!response?.ok || !answer) {
    const refusal = answer as Partial<GameServerTokenErrorResponse> | undefined;
    throw new GameServerTokenRequestError(
      refusal?.message ?? NO_ANSWER_MESSAGE,
      refusal?.code === 'subscription_required',
    );
  }

  return answer as Answer;
}

/** Reads the active tokens and whether the account may create one. */
export function fetchGameServerTokens(): Promise<GameServerTokenListResponse> {
  return askTokensRoute<GameServerTokenListResponse>();
}

/** Creates a token. The answer is the only time the full token is ever sent. */
export function createGameServerToken(name: string): Promise<CreateGameServerTokenResponse> {
  return askTokensRoute<CreateGameServerTokenResponse>({ action: 'create', name });
}

/** Revokes a token for good. */
export async function revokeGameServerToken(tokenId: string): Promise<void> {
  await askTokensRoute<RevokeGameServerTokenResponse>({ action: 'revoke', tokenId });
}

/** The sentence to show for anything a call above threw. */
export function describeTokenProblem(error: unknown): string {
  return error instanceof Error ? error.message : NO_ANSWER_MESSAGE;
}
