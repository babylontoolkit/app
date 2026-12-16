/**
 * Marketplace price list admin endpoints (SPEC §4.6, spec/billing.md).
 *
 *   GET  /api/admin/market-prices              → the active list + version history + baked reference
 *   POST /api/admin/market-prices  promote     → validate a candidate list, store it, make it live
 *   POST /api/admin/market-prices  rollback    → re-point at a stored version
 *   POST /api/admin/market-prices  fetch-feed  → the vendor's pricing feed (KIE, fal), for the admin's EYES
 *   POST /api/admin/market-prices  adopt-baked → promote the active list + the baked catalogue's new rows,
 *                                                minus kie's retired ids, as a new version (plan D7)
 *   POST /api/admin/market-prices  vendor-diff → what the vendor lists that the active list lacks, and what it
 *                                                dropped (FR12) — read-only, never applied
 *   POST /api/admin/market-prices  adopt-draft → a prefilled row for one candidate, for the admin's draft (FR13, FR15)
 *   POST /api/admin/market-prices  test-render-preview / test-render / test-render-status
 *                                              → price, start and poll a platform-paid test render (FR14)
 *
 * This is the ONLY way platform prices change without a deploy — the env price vars are retired
 * (`rates.ts` refuses them). Admin-only (session `isAdmin`), like the template pin: an open promote
 * endpoint would let anyone set the platform's cost basis, which prices every user's credits.
 *
 * 🔴 `fetch-feed` NEVER writes anything. It returns KIE's free-text display rows for the operator to
 * compare against the curated list; auto-applying a third party's feed to our billing table would
 * hand KIE's webmaster write access to our margin.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { createScopedLogger } from '~/utils/logger';
import { requireAdmin } from '~/lib/.server/supabase/auth';
import { getObjectStore } from '~/lib/.server/storage';
import { errorResponse } from '~/lib/.server/http';
import { BAKED_MARKET_PRICES } from '~/lib/.server/billing/baked-market-prices';
import { BAKED_ANTHROPIC_PRICES } from '~/lib/.server/billing/baked-anthropic-prices';
import { BAKED_FAL_PRICES } from '~/lib/.server/billing/baked-fal-prices';
import {
  activeMarketPriceVersionId,
  ensureMarketPrices,
  listVersions,
  promoteMarketPrices,
  readPointer,
  rollbackMarketPrices,
  MARKET_PRICE_PROVIDERS,
  type MarketPriceProvider,
} from '~/lib/.server/billing/market-price-store';
import { fetchKieMarketFeed, fetchFalMarketFeed } from '~/lib/.server/billing/market-feed';
import {
  adoptBakedNote,
  diffAgainstBaked,
  EMPTY_CATALOGUE_DIFF,
  RETIRED_KIE_MEDIA_IDS,
  type CatalogueDiff,
} from '~/lib/.server/billing/market-price-diff';
import type { MarketPriceList } from '~/lib/.server/billing/market-prices';
import { env } from '~/lib/.server/env';
import { NotConfiguredError, rungEnvironmentDefaults } from '~/lib/.server/agent/config';
import {
  buildAdoptDraft,
  diffPriceListAgainstVendor,
  fetchVendorModels,
  type VendorModel,
} from '~/lib/.server/billing/vendor-models';
import { readModelTests } from '~/lib/.server/billing/model-test-store';
import { pollTestRender, previewTestRender, startTestRender } from '~/lib/.server/media/test-render';
import { MediaRefusedError } from '~/lib/.server/media/service';
import { isMediaGateway } from '~/lib/media/baked-catalogue';
import { resolveMediaCatalogue, type HiddenReason } from '~/lib/media/media-catalogue';
import type { MediaGateway, MediaModelRetirement, ModelTestRecord } from '~/lib/media/media-catalogue-types';

const logger = createScopedLogger('api.admin.market-prices');

/** The build-time fallback per provider, shown for comparison and as a "reset to baked" source. */
const BAKED_BY_PROVIDER: Record<MarketPriceProvider, typeof BAKED_MARKET_PRICES> = {
  KIE: BAKED_MARKET_PRICES,
  Anthropic: BAKED_ANTHROPIC_PRICES,
  FAL: BAKED_FAL_PRICES,
};

/**
 * How a provider's ACTIVE list differs from its baked catalogue (plan D7).
 *
 * Empty when the baked list is the one billing uses — there is nothing to adopt from yourself. Only
 * KIE has retired ids today; the other lists are compared for missing rows alone.
 *
 * @param provider - The marketplace being compared.
 * @param active - The list billing uses right now for that provider.
 * @returns The diff the panel renders and `adopt-baked` promotes.
 */
function catalogueDiffFor(provider: MarketPriceProvider, active: MarketPriceList): CatalogueDiff {
  if (activeMarketPriceVersionId(provider) === null) {
    return EMPTY_CATALOGUE_DIFF;
  }

  const retiredIds = provider === 'KIE' ? RETIRED_KIE_MEDIA_IDS : [];

  return diffAgainstBaked(active, BAKED_BY_PROVIDER[provider], retiredIds);
}

/** What Admin flags on one priced media model: why users cannot see it, its retirement, its last test. */
export interface CatalogueIssue {
  /** Why the catalogue hides it, or null when it is visible. */
  hidden: HiddenReason | null;

  /** The retirement the list declares for it (retired but still priced), or null. */
  retired: MediaModelRetirement | null;

  /** The last admin test render of it on the real gateway, or null when it was never tested. */
  lastTest: ModelTestRecord | null;
}

/**
 * The media models of a gateway's active list that Admin must flag (FR11, FR14): hidden ones with their
 * reason (untested, retired, unpriced, …), retired-but-priced ones with their replacement, and every
 * model's last test result. A visible model with no test record is not listed.
 *
 * @param provider - The price list being shown; Anthropic has no media catalogue, so no issues.
 * @param active - That provider's active list.
 * @param context - The request context (the object store the test records live in).
 * @returns The issues keyed by price-list id.
 */
async function catalogueIssuesFor(
  provider: MarketPriceProvider,
  active: MarketPriceList,
  context: unknown,
): Promise<Record<string, CatalogueIssue>> {
  if (!isMediaGateway(provider)) {
    return {};
  }

  const testRecords = await readModelTests(provider, context);
  const catalogue = resolveMediaCatalogue(active, provider, testRecords);
  const hiddenById = new Map(catalogue.hidden.map((model) => [model.id, model.reason]));
  const issues: Record<string, CatalogueIssue> = {};

  for (const modelId of Object.keys(active.media)) {
    const hidden = hiddenById.get(modelId) ?? null;
    const retired = Object.hasOwn(catalogue.retired, modelId) ? catalogue.retired[modelId] : null;
    const lastTest = Object.hasOwn(testRecords, modelId) ? testRecords[modelId] : null;

    if (hidden || retired || lastTest) {
      issues[modelId] = { hidden, retired, lastTest };
    }
  }

  return issues;
}

/**
 * Which marketplace a request is about.
 *
 * 🔴 The value selects which price list a promotion overwrites, so an unrecognised value is never
 * coerced — writing one gateway's rates over another's pointer is a silent repricing of every
 * generation — and is refused by name.
 *
 * An ABSENT value means Anthropic on a READ (owner, 2026-12-11: it is the only list that prices agent
 * turns, so it is the one the panel opens on). A WRITE must name its list: defaulting a promotion or a
 * rollback would apply it to Anthropic's live LLM prices without anyone having said so (the panel
 * always sends `provider`).
 */
function requireProvider(value: unknown, use: 'read' | 'write'): MarketPriceProvider {
  if (value === undefined || value === null || value === '') {
    if (use === 'read') {
      return 'Anthropic';
    }

    throw new Response(
      JSON.stringify({
        error: true,
        message: `Name the price list to change: provider must be one of ${MARKET_PRICE_PROVIDERS.join(', ')}.`,
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  }

  const match = MARKET_PRICE_PROVIDERS.find((name) => name === value);

  if (!match) {
    throw new Response(
      JSON.stringify({
        error: true,
        message: `Unknown price-list provider ${JSON.stringify(value)}. Expected one of: ${MARKET_PRICE_PROVIDERS.join(', ')}.`,
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  }

  return match;
}

/**
 * The gateway a test render runs on: only the media price lists have models to render.
 *
 * @param provider - The (already validated) price list the request names.
 * @returns The gateway.
 * @throws {MediaRefusedError} 400 for Anthropic, whose list prices only LLM tokens.
 */
function requireMediaGateway(provider: MarketPriceProvider): MediaGateway {
  if (!isMediaGateway(provider)) {
    throw new MediaRefusedError(`${provider} has no media models to test-render. Pick KIE or FAL.`, 400);
  }

  return provider;
}

/**
 * A request's model id, trimmed.
 *
 * @param value - The untrusted `modelId` field.
 * @returns The id.
 * @throws {MediaRefusedError} 400 when it is missing or not a string.
 */
function requireModelId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MediaRefusedError('modelId is required: name the price-list id to test-render.', 400);
  }

  return value.trim();
}

/**
 * The admin's JSON draft a test render prices from, or null for the active list. Only its SHAPE is
 * checked here; `previewTestRender` / `startTestRender` validate it exactly as a promotion would.
 *
 * @param value - The untrusted `draftList` field (the parsed JSON draft).
 * @returns The draft, or null when none was sent.
 * @throws {MediaRefusedError} 400 when it is not a JSON object.
 */
function optionalDraftList(value: unknown): MarketPriceList | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new MediaRefusedError('draftList must be the price list JSON object from the editor.', 400);
  }

  return value as MarketPriceList;
}

/**
 * The vendor model an `adopt-draft` names. It only shapes a suggestion (nothing is written), but the
 * draft builder reads its fields, so a malformed one is refused rather than half-used.
 *
 * @param value - The untrusted `candidate` field, as `vendor-diff` returned it.
 * @returns The candidate.
 * @throws {MediaRefusedError} 400 when it has no string `id` and `displayName`.
 */
function requireCandidate(value: unknown): VendorModel {
  const candidate = value as Partial<VendorModel> | null;

  if (!candidate || typeof candidate.id !== 'string' || typeof candidate.displayName !== 'string') {
    throw new MediaRefusedError('candidate must be a vendor model from vendor-diff (string id and displayName).', 400);
  }

  return candidate as VendorModel;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const store = getObjectStore(context);
    const url = new URL(request.url);
    const provider = requireProvider(url.searchParams.get('provider') ?? undefined, 'read');

    const [active, pointer, versions] = await Promise.all([
      ensureMarketPrices(provider, context),
      readPointer(store, provider),
      listVersions(store, provider),
    ]);

    return json({
      provider,

      /** Every marketplace the panel can switch between — the UI must not hold its own list. */
      providers: MARKET_PRICE_PROVIDERS,

      /** What billing is using RIGHT NOW for this provider. `versionId: null` = the baked fallback. */
      active: { versionId: activeMarketPriceVersionId(provider), list: active },
      pointer,

      // Flagged so the UI renders "active" without re-deriving the rule.
      versions: versions.map((v) => ({ ...v, active: v.versionId === pointer?.versionId })),

      /** The build-time fallback, shown for comparison and as a "reset to baked" source. */
      baked: BAKED_BY_PROVIDER[provider],

      /** New baked rows the active list lacks + retired ids it still prices (empty when baked is active). */
      catalogueDiff: catalogueDiffFor(provider, active),

      /** Media models Admin flags: hidden (untested, retired, …), retired-but-priced, and last test results. */
      catalogueIssues: await catalogueIssuesFor(provider, active, context),

      /** What each LLM rung uses when the Anthropic list sets none (env var, then built-in) — for the rung card. */
      ...(provider === 'Anthropic' ? { rungEnvironmentDefaults: rungEnvironmentDefaults(context) } : {}),
      storage: store.backend,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

interface MarketPricesActionBody {
  action:
    | 'promote'
    | 'rollback'
    | 'fetch-feed'
    | 'adopt-baked'
    | 'vendor-diff'
    | 'adopt-draft'
    | 'test-render-preview'
    | 'test-render'
    | 'test-render-status';

  /** promote: the candidate list (untrusted — fully validated before it can price anything). */
  list?: unknown;
  note?: string;

  /** rollback */
  versionId?: string;

  /** fetch-feed: optional server-side model filter. */
  filter?: string;

  /** adopt-draft: the vendor model to prefill a row for (untrusted; only shapes a suggestion). */
  candidate?: unknown;

  /** test-render-preview / test-render: the price-list id to test. */
  modelId?: unknown;

  /** test-render-preview / test-render: the admin's parsed JSON draft, or absent for the active list. */
  draftList?: unknown;

  /** test-render-status: the test render's own id (`tst_…`). */
  taskId?: unknown;

  /** Which marketplace this action targets. Required: a write never defaults to a list. */
  provider?: string;
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const body = await request.json<MarketPricesActionBody>();
    const store = getObjectStore(context);

    const provider = requireProvider(body.provider, 'write');

    if (body.action === 'promote') {
      const result = await promoteMarketPrices(store, provider, body.list, { note: body.note });

      if (!result.ok) {
        // 422 with EVERY error — the admin fixing a pasted list needs the whole picture at once.
        return json({ error: true, message: 'The price list was refused.', errors: result.errors }, 422);
      }

      logger.info(`${provider} marketplace prices promoted: ${result.pointer.versionId}`);

      return json({ ok: true, pointer: result.pointer });
    }

    if (body.action === 'adopt-baked') {
      /*
       * Recomputed HERE from the server's own active list, never taken from the request: the panel's
       * notice may be stale, and a client-supplied list would turn this into an unvalidated promote.
       */
      const diff = catalogueDiffFor(provider, await ensureMarketPrices(provider, context));

      if (!diff.adoptedList) {
        return json({ error: true, message: `The active ${provider} list already matches the baked catalogue.` }, 409);
      }

      const result = await promoteMarketPrices(store, provider, diff.adoptedList, {
        note: adoptBakedNote(new Date()),
      });

      if (!result.ok) {
        return json({ error: true, message: 'The adopted price list was refused.', errors: result.errors }, 422);
      }

      logger.info(
        `${provider} baked catalogue adopted as ${result.pointer.versionId}: +[${diff.missingIds.join(', ')}] ` +
          `-[${diff.retiredStillListed.join(', ')}]`,
      );

      return json({
        ok: true,
        pointer: result.pointer,
        added: diff.missingIds,
        removed: diff.retiredStillListed,
      });
    }

    if (body.action === 'rollback') {
      if (!body.versionId) {
        return json({ error: true, message: 'versionId is required to roll back' }, 400);
      }

      const result = await rollbackMarketPrices(store, provider, body.versionId);

      if (!result.ok) {
        return json({ error: true, message: result.message }, 404);
      }

      return json({ ok: true, pointer: result.pointer });
    }

    if (body.action === 'fetch-feed') {
      /*
       * Each vendor publishes a different shape (KIE: an unauthenticated POST pager returning display
       * strings; fal: one authenticated GET per endpoint id), so this is a
       * dispatch rather than a URL swap. Both are for the operator's EYES and neither ever writes.
       */
      if (provider === 'Anthropic') {
        /* Anthropic publishes a pricing PAGE, not a machine-readable feed — say so rather than 500. */
        return json(
          {
            error: true,
            message:
              'Anthropic has no pricing feed to fetch. Copy input/output USD per million tokens from ' +
              "Anthropic's published pricing page into the list, then promote.",
          },
          400,
        );
      }

      if (provider === 'FAL') {
        const apiKey = env(context, 'FAL_API_KEY');

        if (!apiKey) {
          throw new NotConfiguredError(
            'FAL_API_KEY',
            "fal's pricing API is authenticated (its prices are account-specific), so the platform key is required to read it.",
          );
        }

        /*
         * fal answers only for the ids it is asked about, so the feed is the prices of the ids the
         * ACTIVE fal list carries — what the operator is comparing against. Read-only, like the others.
         */
        const list = await ensureMarketPrices('FAL', context);
        const endpointIds = Object.entries(list.media).flatMap(([id, pricing]) => [id, ...(pricing.aliases ?? [])]);

        return json({ ok: true, feed: await fetchFalMarketFeed(apiKey, { endpointIds, filter: body.filter }) });
      }

      return json({ ok: true, feed: await fetchKieMarketFeed({ filter: body.filter }) });
    }

    if (body.action === 'vendor-diff') {
      /*
       * On demand and free (FR12): the vendor's model list against the ACTIVE list. A vendor outage is a
       * value, never a throw — the panel shows the vendor's failure, and nothing is ever applied.
       */
      const [active, fetched] = await Promise.all([
        ensureMarketPrices(provider, context),
        fetchVendorModels(provider, { context }),
      ]);

      if (!fetched.ok) {
        return json({ error: true, message: fetched.message }, 502);
      }

      return json({
        ok: true,
        fetched: fetched.models.length,
        diff: diffPriceListAgainstVendor(active, provider, fetched.models),
      });
    }

    if (body.action === 'adopt-draft') {
      // A suggestion for the admin's draft — nothing is stored until the admin promotes it.
      const active = await ensureMarketPrices(provider, context);

      return json({ ok: true, draft: buildAdoptDraft(requireCandidate(body.candidate), active, provider) });
    }

    if (body.action === 'test-render-preview') {
      const gateway = requireMediaGateway(provider);
      const preview = await previewTestRender(
        gateway,
        requireModelId(body.modelId),
        optionalDraftList(body.draftList),
        context,
      );

      return json({ ok: true, preview });
    }

    if (body.action === 'test-render') {
      // Paid by the platform on the real gateway — the panel shows the preview price and asks first.
      const gateway = requireMediaGateway(provider);
      const handle = await startTestRender(
        gateway,
        requireModelId(body.modelId),
        optionalDraftList(body.draftList),
        context,
      );

      logger.info(`${provider} test render ${handle.taskId} started for ${handle.modelId} ($${handle.usd})`);

      return json({ ok: true, handle });
    }

    if (body.action === 'test-render-status') {
      if (typeof body.taskId !== 'string') {
        return json({ error: true, message: 'taskId is required to poll a test render.' }, 400);
      }

      const result = await pollTestRender(requireMediaGateway(provider), { taskId: body.taskId }, context);

      return json({ ok: true, result });
    }

    return json({ error: true, message: `Unknown action: ${String(body.action)}` }, 400);
  } catch (error) {
    // A refused test render or a malformed request carries its own status and a message the admin can act on.
    if (error instanceof MediaRefusedError) {
      return json({ error: true, message: error.message }, error.statusCode);
    }

    return errorResponse(error);
  }
}
