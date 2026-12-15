/** What the account screens send to `/api/auth`, and how a refusal reaches the person who asked. */

/** What the route answers when it did what was asked. */
export interface AuthAnswer {
  message?: string;

  /** Where the browser goes next to sign in with Google or GitHub. */
  url?: string;
}

interface AuthRefusal {
  message?: string;
  problem?: string;
}

/** A refusal in the server's own words. */
export class AuthRequestError extends Error {
  /** An `AuthProblem`, when the server named one. */
  readonly problem?: string;

  constructor(message: string, problem?: string) {
    super(message);
    this.name = 'AuthRequestError';
    this.problem = problem;
  }
}

/**
 * Send one request to `/api/auth`.
 * @throws AuthRequestError with a sentence for the person at the screen.
 */
export async function postAuth(body: Record<string, unknown>): Promise<AuthAnswer> {
  const response = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => undefined);

  const answer = (await response?.json().catch(() => undefined)) as (AuthAnswer & AuthRefusal) | undefined;

  if (!response?.ok || !answer) {
    throw new AuthRequestError(answer?.message ?? 'The server did not answer. Please try again.', answer?.problem);
  }

  return answer;
}
