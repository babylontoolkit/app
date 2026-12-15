/** How money, credits and days read on every billing screen (SPEC §4.6). */

const CENTS_PER_DOLLAR = 100;

/** A price, for example `$90` or `$90.50`. */
export function formatPrice(cents: number, currency: string = 'USD'): string {
  const isWholeAmount = cents % CENTS_PER_DOLLAR === 0;

  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: isWholeAmount ? 0 : 2,
    maximumFractionDigits: isWholeAmount ? 0 : 2,
  }).format(cents / CENTS_PER_DOLLAR);
}

/** What one credit costs, for example `1.20¢ per credit`. */
export function formatPricePerCredit(priceCents: number, credits: number): string {
  return `${(priceCents / credits).toFixed(2)}¢ per credit`;
}

/** A number of credits, for example `3,000`. Written as in the sentences the server sends. */
export function formatCredits(credits: number): string {
  return credits.toLocaleString('en-US');
}

/** A day in the reader's own order of words, for example `12 March 2027`. */
export function formatDay(isoDate: string): string {
  return new Date(isoDate).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}
