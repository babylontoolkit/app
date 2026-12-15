/**
 * The price list (SPEC §4.6): every credit pack and monthly plan the platform sells, and the margin
 * arithmetic that keeps them above cost.
 *
 * Every payment company sells from this one list, so it imports no store and no gateway.
 */

/**
 * Credit packs. Config, not code (§4.6) — retail pricing is a launch decision and these are tuned
 * without a schema change.
 *
 * ⚠️ **A PACK'S PRICE AND `CREDIT_MARGIN` ARE ONE NUMBER, SPLIT ACROSS TWO FILES.**
 *
 * `rates.ts` charges `ceil(raw / CREDIT_UNIT_COST_USD * CREDIT_MARGIN)` credits — which only yields
 * `CREDIT_MARGIN` if a credit actually RETAILS at `CREDIT_UNIT_COST_USD` ($0.01). The real margin is:
 *
 *     effective margin = CREDIT_MARGIN x (pack $/credit ÷ CREDIT_UNIT_COST_USD)
 *
 * Price a credit below $0.01 and the multiplier silently shrinks. The packs shipped at $0.003/credit
 * (5,000 for $15) against a 3.34x setting — an effective **1.01x on Hobby and 0.84x on Studio**, i.e.
 * every generation on the largest pack LOST ~19% before Stripe's cut, and the bigger the customer the
 * worse it got. Nothing threw: two files, each internally sensible, disagreeing about what a credit is
 * worth. `packMargin()` + `billing.spec.ts` now make that arithmetic assert itself.
 *
 * Sized against the MEASURED cost of real work on KIE at margin 4.0 (`rates.ts`): a cold creation is
 * ~231 credits (optimized reference; harder games have measured up to ~500), a warm creation ~170, an
 * edit ~15–80. So Starter (3,000) ≈ one game + ~50 edits, or ~10 fresh builds; Pro (9,500) ≈ heavy
 * multi-game iteration; Studio (25,000) ≈ ~40 cold builds.
 *
 * Benchmarked against the market as a PREMIUM specialty game platform, NOT a website builder. The plans
 * set the base at $0.01/credit (Starter $30/3,000), with a shallow volume discount to $0.009 (Studio
 * $225/25,000) — mirroring the market's own shape: Lovable charges a flat $0.25/message and discounts
 * only 2–10% even at 5,000 credits; Seele.ai sells koins at $0.010/$0.0083/$0.0080. At margin 4.0 a
 * single edit costs ~$0.41 vs Lovable's $0.25 — already premium per unit of (heavier) work, so we do not
 * compete on price, we bank the KIE cost advantage as margin. A pack costs `PACK_PRICE_FACTOR` times the
 * plan of the same size, so the plan is always the better deal. `packMargin()` asserts every pack clears
 * the floor.
 */
export interface CreditPack {
  id: string;
  name: string;
  credits: number;
  priceCents: number;
  isActive: boolean;
}

/** Extra packs cost this many times the plan price of the same size (owner, 2026-12-12). */
export const PACK_PRICE_FACTOR = 1.2;

/** The one-time packs. Each price is the plan price of the same size times `PACK_PRICE_FACTOR`. */
export const CREDIT_PACKS: CreditPack[] = [
  { id: 'starter', name: 'Starter', credits: 3000, priceCents: 3600, isActive: true },
  { id: 'pro', name: 'Pro', credits: 9500, priceCents: 10800, isActive: true },
  { id: 'studio', name: 'Studio', credits: 25000, priceCents: 27000, isActive: true },
];

/**
 * What a pack ACTUALLY earns, once the pack price and the credit-charging formula are reconciled.
 *
 * The one number nobody could see: `CREDIT_MARGIN` is aspirational, this is real. A volume discount
 * legitimately lowers it (bigger pack, cheaper credit) — dropping it toward 1.0 does not.
 */
export function packMargin(pack: CreditPack, config: { creditUnitCostUsd: number; margin: number }): number {
  const pricePerCredit = pack.priceCents / 100 / pack.credits;
  return (pricePerCredit / config.creditUnitCostUsd) * config.margin;
}

/**
 * The floor a pack may never price below. Not break-even (1.0) — Stripe takes ~2.9% + 30¢, refunds and
 * failed generations are on us (§4.6), and the signup grant is pure cost. A pack at 1.0x is a slow loss.
 */
export const MIN_PACK_MARGIN = 2;

/** The pack with this id, or undefined when it is unknown or no longer sold. */
export function getCreditPack(id: string): CreditPack | undefined {
  return CREDIT_PACKS.find((pack) => pack.id === id && pack.isActive);
}

/** The SKU of a pack in Xsolla's catalog. */
export function xsollaSku(pack: CreditPack): string {
  return `credits_${pack.id}`;
}

/**
 * Monthly credit subscriptions (SPEC §4.6 "optional platform subscription auto-grant").
 *
 * The comparable market sells this way — Seele.ai is $20/$50/$200 **per month** for koins, Lovable is a
 * monthly seat. A one-time pack and a subscription are not two prices for the same thing; they are two
 * businesses. This is the recurring one.
 *
 * **These are NOT Pro Tools (§4.6.1).** Pro is BYOK-only, validated exclusively by the license service,
 * and remains the one Pro-gated capability. A credit subscription buys credits and nothing else — no
 * feature is behind it, ever.
 *
 * A plan credit is always cheaper than a pack credit (`PACK_PRICE_FACTOR`), so a subscriber pays less
 * than someone buying the same volume a la carte. Margins are asserted by the same `packMargin()` floor.
 */
export interface SubscriptionPlan {
  id: string;
  name: string;

  /** Credits granted on EVERY paid invoice — i.e. monthly, for as long as it renews. */
  creditsPerMonth: number;
  priceCents: number;
  isActive: boolean;
}

/** The monthly plans. Their prices are the base the pack prices are derived from. */
export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  { id: 'sub_starter', name: 'Starter', creditsPerMonth: 3000, priceCents: 3000, isActive: true },
  { id: 'sub_pro', name: 'Pro', creditsPerMonth: 9500, priceCents: 9000, isActive: true },
  { id: 'sub_studio', name: 'Studio', creditsPerMonth: 25000, priceCents: 22500, isActive: true },
];

/** The plan with this id, or undefined when it is unknown or no longer sold. */
export function getSubscriptionPlan(id: string): SubscriptionPlan | undefined {
  return SUBSCRIPTION_PLANS.find((plan) => plan.id === id && plan.isActive);
}

/** Whether `candidate` is a higher tier than `current`. Tiers are ordered by monthly price. */
export function isHigherPlan(candidate: SubscriptionPlan, current: SubscriptionPlan): boolean {
  return candidate.priceCents > current.priceCents;
}

/** A plan priced as a pack, so one margin floor covers both revenue shapes. */
export function planAsPack(plan: SubscriptionPlan): CreditPack {
  return {
    id: plan.id,
    name: plan.name,
    credits: plan.creditsPerMonth,
    priceCents: plan.priceCents,
    isActive: plan.isActive,
  };
}
