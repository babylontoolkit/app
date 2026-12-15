/**
 * The closed beta in words, and the hint `/api/me` sends about it (closed-beta-whitelist T4).
 *
 * Safe for the browser AND the server: it imports nothing, so `~/lib/.server/access/whitelist.ts` can take its
 * sentences from here and the refusal a person reads is the one the screens already showed them. The hint is a
 * rendering hint only — every door re-checks the list on the server (`requireVerifiedUser`).
 */

/** The one sentence every closed-beta refusal starts with. */
export const CLOSED_BETA_MESSAGE = 'codewrx is in closed beta, and this email is not on the invite list.';

/** The sign-up refusal: the same sentence plus what an invited person most often got wrong. */
export const CLOSED_BETA_SIGNUP_MESSAGE = `${CLOSED_BETA_MESSAGE} If you were invited, use the email the invite went to.`;

/** What the sign-up form says while the beta is on, before anyone has typed an address. */
export const CLOSED_BETA_SIGNUP_HINT = 'codewrx is in closed beta. Sign up with the email your invite went to.';

/** The `?auth=` value `/auth/callback` sends an unlisted Google or GitHub sign-in back with. */
export const CLOSED_BETA_AUTH_PROBLEM = 'beta';

/** Whether the closed beta is on, and whether the person asking may use the platform under it. */
export interface ClosedBetaState {
  enabled: boolean;
  allowed: boolean;
}

/** The beta switched off: everyone allowed. Also the reading of an answer that does not mention the beta. */
export const CLOSED_BETA_OFF: ClosedBetaState = { enabled: false, allowed: true };

/**
 * Read the `closedBeta` field of an `/api/me` answer.
 *
 * Missing or malformed reads as OFF, so an older server changes nothing on screen. Only an explicit
 * `enabled: true` turns the beta on, and only an explicit `allowed: false` blocks: the server refuses at every
 * door regardless, so the screens claim a refusal only when the server said so in full.
 *
 * @param value - The raw `closedBeta` field, of any shape.
 * @returns The beta state to render.
 */
export function normalizeClosedBeta(value: unknown): ClosedBetaState {
  if (!value || typeof value !== 'object') {
    return CLOSED_BETA_OFF;
  }

  const candidate = value as Partial<ClosedBetaState>;

  if (candidate.enabled !== true) {
    return CLOSED_BETA_OFF;
  }

  return { enabled: true, allowed: candidate.allowed !== false };
}

/**
 * Is this refusal from `/api/auth` the closed beta's?
 *
 * `postAuth` passes on the server's sentence but not its `closedBeta` flag, and both sides take the sentence from
 * this module, so the sentence itself is the mark.
 *
 * @param message - The refusal's sentence.
 * @returns `true` when it is a closed-beta refusal.
 */
export function isClosedBetaRefusal(message: string): boolean {
  return message.startsWith(CLOSED_BETA_MESSAGE);
}
