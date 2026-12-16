/**
 * The one game ID rule (supabase-game-backend D39), the App Builder's copy.
 *
 * The Discord Game Client (`Runtime/CLI/src/core/game-id.ts`) and the game server (`SVR/src/GameIdentity.ts`)
 * hold the same rule; `tests/game-id.spec.ts` runs one case table against all three. Isomorphic: no server
 * import, so the panel and the routes share it.
 */

/** The longest game ID, in characters. */
export const MAXIMUM_GAME_ID_LENGTH = 64;

/** A game ID: lowercase letters and digits in groups joined by single dashes, e.g. `my-kart-racer`. */
export const GAME_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** What `suggestGameId` answers when a title gives nothing usable. */
const FALLBACK_GAME_ID = 'my-game';

/** Anything that is not a lowercase letter or a digit, in a run. */
const SEPARATOR_RUN = /[^a-z0-9]+/g;

/** Dashes at either end. */
const EDGE_DASHES = /^-+|-+$/g;

/**
 * Checks a game ID exactly as given: nothing is lowered or trimmed.
 *
 * @param candidate - The text to check.
 * @returns `true` for 1 to 64 lowercase letters and digits joined by single dashes.
 * @example
 * isValidGameId('my-kart-racer'); // true
 * isValidGameId('My-Kart');       // false
 */
export function isValidGameId(candidate: string): boolean {
  if (typeof candidate !== 'string') {
    return false;
  }

  if (candidate.length === 0 || candidate.length > MAXIMUM_GAME_ID_LENGTH) {
    return false;
  }

  return GAME_ID_PATTERN.test(candidate);
}

/**
 * Suggests a game ID from a project title: lower case, accents dropped, every other character a dash.
 *
 * @param projectTitle - The project's title, e.g. `My Kart Racer!`.
 * @returns A valid game ID, e.g. `my-kart-racer`; `my-game` when the title has no letter or digit.
 */
export function suggestGameId(projectTitle: string): string {
  const plainTitle = (projectTitle ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const dashed = plainTitle.replace(SEPARATOR_RUN, '-').replace(EDGE_DASHES, '');
  const shortened = dashed.slice(0, MAXIMUM_GAME_ID_LENGTH).replace(EDGE_DASHES, '');

  return isValidGameId(shortened) ? shortened : FALLBACK_GAME_ID;
}
