/**
 * Why a user cannot build, in words (SPEC §4.6). Safe for the browser: the header and the server's refusal
 * say the same sentence.
 */

/** Why a user with this balance cannot build, or `null` when they can. */
export function describeCreditShortage(balance: number): string | null {
  if (balance > 0) {
    return null;
  }

  if (balance === 0) {
    return 'You are out of credits. Add more to keep building.';
  }

  const creditsBelowZero = Math.abs(balance).toLocaleString('en-US');

  return (
    `Your balance is ${creditsBelowZero} credits below zero. ` +
    'A refund or a build that cost more than you had left can cause this. Add credits to keep building.'
  );
}
