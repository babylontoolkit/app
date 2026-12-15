/**
 * Session, balance, and capabilities (SPEC §4.5, §4.6, §4.6.1).
 *
 * The one endpoint the client asks: *who am I, what may I do, and what do I have left?* Everything
 * the UI needs to decide what to render — and, critically, **nothing the UI could use to grant itself
 * something.** `proFeaturesEnabled` and `byokUnlocked` are reported here, but the server re-derives
 * both on every generation (`resolveByok`). This response is a hint for rendering, never an authority.
 *
 * It is also where the **signup grant** is issued (§4.5.4): the first time we see a VERIFIED session.
 * Not at signup — an unconfirmed address must never be able to mint credits — and not in the auth
 * route, because OAuth users never pass through it. Every authenticated path lands here, and the
 * grant is idempotent, so "call it every time" is both correct and safe.
 */
import { ensureBillingSweep } from '~/lib/.server/billing/sweep';
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getUser, type AuthUser } from '~/lib/.server/supabase/auth';
import { isAccountAllowed } from '~/lib/.server/access/whitelist';
import { readWhitelistState } from '~/lib/.server/access/whitelist-store';
import { isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { getMediaProvider, getPlatformConfig, getPlatformModel, providersToPrice } from '~/lib/.server/agent/config';
import { getBillingConfigSafe, getModelTiers, type ModelTierStatus } from '~/lib/.server/billing/rates';
import { modelTiersSessionHint } from '~/lib/.server/billing/premium';
import { DEFAULT_MODEL } from '~/utils/constants';
import { ensureSignupGrant, getLedger } from '~/lib/.server/billing/ledger';
import { getEntitlement } from '~/lib/.server/licensing/entitlements';
import { CREDIT_PACKS, SUBSCRIPTION_PLANS } from '~/lib/.server/billing/catalog';
import { readExpiryNotice } from '~/lib/.server/billing/credit-expiry';
import { availableProviders } from '~/lib/.server/payments/settings';
import { errorResponse } from '~/lib/.server/http';
import { getMonitor, FUNNEL_EVENTS } from '~/lib/.server/monitoring';
import { ensureMarketPrices, marketPriceProvidersFor } from '~/lib/.server/billing/market-price-store';
import { resolveAgentEngine } from '~/lib/.server/agent-managed/config';
import { offeredUserEffortLevels } from '~/lib/.server/agent/effort-offer';
import { isSharingEnabled } from '~/lib/.server/share/publish';
import { DEFAULT_OFFERED_EFFORT_LEVELS, type EffortLevel } from '~/lib/modules/llm/capabilities';
import type { ExpiryNotice } from '~/types/billing';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.me');

/**
 * The effort levels a user may pick on this deploy (`_specs/effort-selector_plan.md` D11) — a rendering
 * hint for the effort control's notches. GUARDED like every other lookup here: a config read must never
 * take the session endpoint down, and the safe fallback is the default list (no Max).
 */
function effortLevelsHint(context: unknown): EffortLevel[] {
  try {
    return [...offeredUserEffortLevels(context)];
  } catch {
    return [...DEFAULT_OFFERED_EFFORT_LEVELS];
  }
}

/**
 * Which price lists to refresh — GUARDED, because `getPlatformProvider` throws on a typo'd
 * `LLM_PROVIDER` and this is the session endpoint on every page load.
 *
 * That is the `premiumSessionHint` defect (2026-07-25) exactly: an unguarded config read five lines
 * from a comment warning about unguarded config reads took the whole app down for every user over one
 * line in an env file. A bad provider name degrades to KIE's list here — the ladder needs it on every
 * provider anyway — and the generation path, which SHOULD refuse, still refuses loudly.
 */
function marketPricesToRefresh(context: unknown) {
  try {
    /*
     * The whole CHAIN, not just `LLM_PROVIDER` — this route runs the same ladder (`getPlatformConfig`
     * → `resolvePlatformProvider`), and its `canPrice` gate reads the marketplace lists synchronously.
     * Ensuring only the fixed provider would gate the other rungs from their BAKED tables, ignoring
     * whatever the operator promoted. With `AUTO_MODEL_SELECT` off this is `[LLM_PROVIDER]`, i.e.
     * byte-identical to what this line did before.
     */
    return [...new Set(providersToPrice(context).flatMap((platform) => marketPriceProvidersFor(platform)))];
  } catch {
    return marketPriceProvidersFor('KIE');
  }
}

/** Whether the closed beta is on, and whether THIS caller may use the platform under it. */
interface ClosedBetaHint {
  enabled: boolean;
  allowed: boolean;
}

/**
 * The closed-beta hint (closed-beta-whitelist T2). A rendering hint only — every door re-checks the list
 * through `requireVerifiedUser`. GUARDED like every lookup here: an unreadable list reports the beta ON
 * and the caller NOT allowed (a degraded capability reports off, never on), except that admins and the
 * local developer are always allowed. Signed out, `allowed` is false whenever the beta is on.
 */
async function closedBetaHint(user: AuthUser | null, context: unknown): Promise<ClosedBetaHint> {
  const alwaysAllowed = Boolean(user?.isAdmin || user?.isLocal);

  try {
    const state = await readWhitelistState(context);

    if (!state.enabled) {
      return { enabled: false, allowed: true };
    }

    return { enabled: true, allowed: user ? isAccountAllowed(user, state) : false };
  } catch {
    return { enabled: true, allowed: alwaysAllowed };
  }
}

/**
 * Add the starter credits on the first verified visit. GUARDED: without them the session still loads, and the
 * next visit adds them, because the grant is idempotent.
 */
async function grantStarterCredits(userId: string, credits: number, context: unknown): Promise<void> {
  try {
    const granted = await ensureSignupGrant(userId, credits, context);

    /*
     * The funnel's "verified" stage (§5A). `ensureSignupGrant` returns the entry only on the FIRST
     * verified session (null on every later idempotent call), so this fires exactly once per user —
     * the natural place to record it, since OAuth users never touch the sign-up route.
     */
    if (granted) {
      getMonitor(context).track(FUNNEL_EVENTS.VERIFIED, { userId });
    }
  } catch (error) {
    logger.error(`Could not add the starter credits: ${(error as Error).message}`);
  }
}

/** The balance, or `null` when it cannot be read. GUARDED: an outage of the ledger is not an empty account. */
async function readBalance(userId: string, context: unknown): Promise<number | null> {
  try {
    return await getLedger(context).balance(userId);
  } catch (error) {
    logger.error(`Could not read the balance: ${(error as Error).message}`);
    return null;
  }
}

/** The warning about credits that end soon. GUARDED: without it the session still loads. */
async function expiryNoticeHint(userId: string, context: unknown): Promise<ExpiryNotice | null> {
  try {
    return await readExpiryNotice(userId, context);
  } catch (error) {
    logger.error(`Could not read the expiry notice: ${(error as Error).message}`);
    return null;
  }
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    /*
     * The premium tier below prices from the marketplace list — refresh it at this async doorway
     * (`marketPriceProvidersFor` — Anthropic's list, the only LLM list since 2026-10-03).
     */
    await Promise.all(marketPricesToRefresh(context).map((provider) => ensureMarketPrices(provider, context)));

    /*
     * The billing sweep's doorway (no-unbilled-usage D3) — the session endpoint every page load hits, so a
     * deploy with no generations yet still recovers what a previous process left unbilled. Never throws.
     */
    ensureBillingSweep(context);

    const user = await getUser(request, context);
    const platform = getPlatformConfig(context);

    /*
     * 🔴 A MISCONFIGURED PRICE VARIABLE MUST NOT TAKE `/api/me` DOWN — it is the session endpoint on
     * EVERY page load, so a throw here is the whole app, for every user, over a line in an env file.
     * This is exactly the `premiumSessionHint` defect (2026-07-25) in a second place: `getBillingConfig`
     * gained a refusal when `CREATION_FLAT_CREDITS` was retired (§4.4a) and this call inherited it
     * unguarded, five lines from a `getPlatformConfig` call that IS guarded for the same reason.
     *
     * Degraded honestly rather than invented: with no readable configuration we do not know the grant
     * size, so no grant is issued (it is idempotent — the real one lands on the next request once the
     * operator fixes their env, and issuing a guessed number of credits is the unrecoverable
     * direction), and `enforced` reports TRUE, the conservative reading — telling the client credits
     * do not bind when we cannot tell is the same class of invention as advertising premium we cannot
     * serve. Nothing here can SPEND: the gate and settlement still call `getBillingConfig` and still
     * throw.
     */
    const billing = getBillingConfigSafe(context);
    const closedBeta = await closedBetaHint(user, context);

    if (!user) {
      return json({
        authenticated: false,
        accountsEnabled: isSupabaseConfigured(context),
        closedBeta,

        /*
         * Even signed out, the client needs to know whether Pro machinery exists at all — because in
         * the shipping default (`false`) the provider picker, model selector and key fields must not
         * render for ANYONE, signed in or not (§4.6.1).
         */
        proFeaturesEnabled: platform.proFeaturesEnabled,
        effortLevels: effortLevelsHint(context),
        sharingEnabled: isSharingEnabled(context),
      });
    }

    /*
     * The grant. Idempotent — a partial unique index means exactly one lands, however many race. Not for
     * someone the closed beta does not let in: the grant lands on their first visit after being listed.
     */
    if (user.emailVerified && billing?.grantsEnabled && closedBeta.allowed) {
      await grantStarterCredits(user.id, billing.signupGrantCredits, context);
    }

    const [knownBalance, expiryNotice, entitlement] = await Promise.all([
      readBalance(user.id, context),
      expiryNoticeHint(user.id, context),
      platform.proFeaturesEnabled ? getEntitlement(user.id, context) : Promise.resolve(null),
    ]);
    const balance = knownBalance ?? 0;

    /*
     * BYOK is unlocked by an ACTIVE entitlement — or by local dev, which has no license service to
     * ask (§4.6.1). Note this is only ever `true` when `proFeaturesEnabled` is on, so the credits-only
     * default can never accidentally reveal a key field.
     */
    const byokUnlocked = platform.proFeaturesEnabled && (user.isLocal || entitlement?.status === 'active');

    return json({
      authenticated: true,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,

        // The chrome labels an account from the ACCOUNT, never from the browser's local profile (`~/lib/identity`).
        ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        emailVerified: user.emailVerified,
        isAdmin: user.isAdmin,
        isLocal: user.isLocal,
      },

      credits: {
        balance,
        balanceKnown: knownBalance !== null,
        expiryNotice,

        /*
         * Off = beta mode: usage is recorded in full, but a zero balance blocks nobody (§4.6). The UI
         * uses this to decide whether to show an "out of credits" wall or just a usage read-out.
         */
        enforced: billing?.enforced ?? true,
        purchasable: availableProviders(context).length > 0,
        packs: CREDIT_PACKS.filter((p) => p.isActive),

        /*
         * The plan LIST is static config, so it rides the session for free. Whether THIS user has a
         * subscription deliberately does not: that needs a Stripe API call, and `/api/me` runs on every
         * page load. It is resolved lazily by `/api/credits` when someone actually opens billing.
         */
        plans: SUBSCRIPTION_PLANS.filter((p) => p.isActive),

        /*
         * The MODEL TIER LADDER (§4.6.1a). A hint for rendering the composer's tier picker — the server
         * re-derives eligibility on every generation (`decideModelTier`), so this can never grant a rung
         * by itself. Per rung, `available` is whether THIS user may currently pick it: it is serveable
         * AND they hold its minimum. The thresholds bind regardless of `BILLING_ENFORCED` — settlement
         * debits the balance either way, so the balance is always the eligibility fact (see
         * `premium.ts`). Below a rung's minimum its row renders locked with the threshold shown — that
         * is what protects a fresh grant from the expensive models.
         */
        modelTiers: (() => {
          /*
           * ⚠️ EVERY LOOKUP IS INDIVIDUALLY GUARDED, and the reason is a real outage.
           *
           * `/api/me` is the SESSION endpoint on every page load. Before the premium half was guarded,
           * an unpriced `PREMIUM_MODEL` threw straight past this object literal into the loader's catch
           * and took the whole app down for every user — because a toggle's RENDERING HINT was
           * misconfigured (2026-07-25). Generalizing to three rungs multiplies the ways an operator can
           * reach that state, so nothing here may throw: `getModelTiers` catches per rung internally,
           * `getPlatformModel` is caught here, and `modelTiersSessionHint` is total by construction.
           *
           * 🔴 A rung that cannot be priced reports `available: false`, NOT the baked default's
           * availability. It genuinely cannot be served — `getTierModel` applies the same validation and
           * refuses at generation time — so advertising it renders an enabled picker row that hard-fails
           * the moment it is used. Degrading a capability to "off" is honest; degrading it to "on"
           * invents one.
           */
          let standardModel: string | null = null;

          try {
            /*
             * The gateway already resolved above, not re-derived. Under `AUTO_MODEL_SELECT` the two can
             * differ, and this is the last place in the route that holds `platform.provider` — a model
             * validated against `LLM_PROVIDER`'s price table while another rung would serve it reports a
             * rung as locked (or unlocked) for the wrong reason. It cannot spend either way, which is
             * why it degraded quietly rather than announcing itself.
             */
            standardModel = getPlatformModel(context, platform.provider);
          } catch {
            standardModel = null;
          }

          let tiers: ModelTierStatus[] | null = null;

          try {
            tiers = getModelTiers(standardModel ?? DEFAULT_MODEL, context);
          } catch {
            tiers = null;
          }

          return modelTiersSessionHint({
            tiers,
            standardModel,
            fallbackStandardModel: DEFAULT_MODEL,
            balance,
          });
        })(),
      },

      /*
       * WHICH GATEWAY SERVES RENDERS (§4.16) — a rendering hint for the Media panel, which has to know
       * whether to offer KIE's model list or fal's.
       *
       * ⚠️ It carries the PROVIDER and nothing else. A `transparency` boolean was here too, computed
       * from `supportsTransparency` and read by nobody, with a doc comment claiming it "gates the
       * Background control" — a false claim in a comment about a field that did not exist in the UI.
       * The capability table is client-safe, so the panel answers that question itself from the one
       * source of truth rather than from a snapshot of it taken on the server.
       *
       * ⚠️ GUARDED, like every other lookup in this loader. `getMediaProvider` validates
       * `MEDIA_PROVIDER` and throws on a typo — correct for the media route, and fatal here, where a
       * throw would take the session endpoint down on every page load for a misconfigured DROPDOWN.
       * The 2026-07-25 outage was exactly this shape. `null` degrades to "no media", which is honest:
       * the routes refuse in that state too.
       */
      media: (() => {
        try {
          return { provider: getMediaProvider(context) };
        } catch {
          return { provider: null };
        }
      })(),

      /*
       * Which agent engine runs this deploy's build turns (managed-agents-engine T6). A rendering hint
       * only — the Stop button's interrupt and a reopened chat's resume check are wired to it; the server
       * stays the authority on every turn. Read like `media` above: guarded, never fatal to `/api/me`.
       */
      agentEngine: (() => {
        try {
          return resolveAgentEngine(context);
        } catch {
          return 'legacy' as const;
        }
      })(),

      effortLevels: effortLevelsHint(context),

      /*
       * Whether the toolbar offers Share (D1, D3). A rendering hint only: `POST /api/published-games` refuses a
       * build by itself when sharing is off (D2).
       */
      sharingEnabled: isSharingEnabled(context),

      pro: {
        proFeaturesEnabled: platform.proFeaturesEnabled,
        byokUnlocked,
        tier: entitlement?.tier ?? null,
        status: entitlement?.status ?? null,
        subscriberEmail: entitlement?.subscriberEmail ?? null,
      },

      accountsEnabled: isSupabaseConfigured(context),
      closedBeta,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
