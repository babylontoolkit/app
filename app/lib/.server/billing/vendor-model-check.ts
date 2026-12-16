/**
 * The daily vendor model check (`data-driven-media-model-catalogue` FR16, D5, T9).
 *
 * At most once every 24 hours per server instance, riding the billing sweep (`sweep.ts`), it asks KIE, fal and
 * Anthropic what they list, compares that with each active price list (`vendor-models.ts`) and raises one
 * `VENDOR_MODELS_CHANGED` alert (severity `info`) per provider whose new-or-vanished set changed since its last
 * alert, or whose last alert is a week old. Nothing is applied: the alert points the operator at
 * Settings → Admin → Marketplace prices → New models.
 *
 * What was last alerted is kept in `pricing/vendor-check.json` on the price lists' ObjectStore, so a restart
 * does not repeat an alert. A vendor failure is logged and raises nothing, and nothing here ever throws: the
 * check runs in the background of the sweep, which no request awaits, so a vendor outage costs the check and
 * never a request.
 */
import { createScopedLogger } from '~/utils/logger';
import { getMonitor } from '~/lib/.server/monitoring';
import { ALERT_SIGNALS } from '~/lib/.server/monitoring/events';
import type { ObjectStore } from '~/lib/.server/storage';
import { getObjectStore } from '~/lib/.server/storage';
import { ensureMarketPrices, MARKET_PRICE_PROVIDERS, type MarketPriceProvider } from './market-price-store';
import {
  diffPriceListAgainstVendor,
  fetchVendorModels,
  type VendorDiff,
  type VendorFetchResult,
} from './vendor-models';

const logger = createScopedLogger('vendor-model-check');

/** The shortest gap between two checks on one instance. */
export const VENDOR_CHECK_INTERVAL_MS = 24 * 60 * 60_000;

/** How long an unchanged new-or-vanished set stays quiet before it is alerted again. */
export const VENDOR_REALERT_MS = 7 * 24 * 60 * 60_000;

/** Where the last alert per provider is kept. */
export const VENDOR_CHECK_KEY = 'pricing/vendor-check.json';

/** How many ids an alert names before it says "and N more". */
const IDS_NAMED_IN_ALERT = 5;

/** The last alert raised for one provider. */
interface ProviderAlertState {
  /** SHA-256 (hex) of the sorted new (`+id`) and vanished (`-id`) ids that were alerted. */
  signature: string;

  /** When the alert was raised, ISO. */
  alertedAt: string;
}

/** The stored file: the last alert per provider. */
interface VendorCheckState {
  providers: Partial<Record<MarketPriceProvider, ProviderAlertState>>;
}

/** What the check did for one provider. */
export interface ProviderCheckOutcome {
  /** False when the vendor could not be read; `error` says why. */
  ok: boolean;
  candidates?: number;
  vanished?: number;

  /** True when this run raised the provider's alert. */
  alerted: boolean;
  error?: string;
}

/** What one call of `runVendorModelCheck` did. */
export interface VendorCheckReport {
  /** Set when the call did nothing: the 24-hour gate, another check running, or a test runner with no seams. */
  skipped?: 'not-due' | 'already-running' | 'test-runner';
  providers: Partial<Record<MarketPriceProvider, ProviderCheckOutcome>>;
}

/** The test seams. */
export interface VendorCheckOptions {
  /** The fetcher per provider (default: the real `fetchVendorModels`). Under a test runner they are required. */
  fetchers?: Partial<Record<MarketPriceProvider, () => Promise<VendorFetchResult>>>;

  /** The clock, in epoch milliseconds. */
  now?: number;
}

/** When this instance last started a check (epoch ms); 0 means never. */
let lastCheckStartedAt = 0;

/** The check in flight, so two sweeps never run two checks at once. */
let inFlight: Promise<VendorCheckReport> | null = null;

/**
 * Run the vendor model check when it is due. Never throws and never rejects.
 *
 * @param context - The request context env and the ObjectStore are resolved from.
 * @param options - Test seams: the fetchers and the clock.
 * @returns What the check did, or why it was skipped.
 */
export function runVendorModelCheck(context?: unknown, options: VendorCheckOptions = {}): Promise<VendorCheckReport> {
  const now = options.now ?? Date.now();

  if (!options.fetchers && (process.env.VITEST || process.env.NODE_ENV === 'test')) {
    // A spec that runs the sweep must never reach a real vendor (the `env()` trap: `.env.local` holds real keys).
    return Promise.resolve({ skipped: 'test-runner', providers: {} });
  }

  if (inFlight) {
    return Promise.resolve({ skipped: 'already-running', providers: {} });
  }

  if (lastCheckStartedAt > 0 && now - lastCheckStartedAt < VENDOR_CHECK_INTERVAL_MS) {
    return Promise.resolve({ skipped: 'not-due', providers: {} });
  }

  lastCheckStartedAt = now;

  const run = checkAllProviders(context, options, now)
    .catch((error: unknown): VendorCheckReport => {
      logger.error(`Vendor model check failed: ${(error as Error)?.message ?? String(error)}`);
      return { providers: {} };
    })
    .finally(() => {
      inFlight = null;
    });

  inFlight = run;

  return run;
}

/** Specs only: forget the last run, so the next call is due. */
export function resetVendorModelCheckForTests(): void {
  lastCheckStartedAt = 0;
  inFlight = null;
}

/** Fetch, diff and alert for every provider, then store what was alerted. */
async function checkAllProviders(
  context: unknown,
  options: VendorCheckOptions,
  now: number,
): Promise<VendorCheckReport> {
  const store = getObjectStore(context);
  const state = await readCheckState(store);
  const report: VendorCheckReport = { providers: {} };
  let stateChanged = false;

  for (const provider of MARKET_PRICE_PROVIDERS) {
    const fetcher = options.fetchers ? options.fetchers[provider] : () => fetchVendorModels(provider, { context });

    if (!fetcher) {
      continue;
    }

    const outcome = await checkProvider(context, provider, fetcher, state, now);

    report.providers[provider] = outcome.report;
    stateChanged ||= outcome.stateChanged;
  }

  if (stateChanged) {
    await writeCheckState(store, state);
  }

  return report;
}

/** One provider's fetch, diff and (maybe) alert. Updates `state` in place when an alert is raised or cleared. */
async function checkProvider(
  context: unknown,
  provider: MarketPriceProvider,
  fetcher: () => Promise<VendorFetchResult>,
  state: VendorCheckState,
  now: number,
): Promise<{ report: ProviderCheckOutcome; stateChanged: boolean }> {
  const fetched = await fetcher().catch((error: unknown): VendorFetchResult => ({ ok: false, message: String(error) }));

  if (!fetched.ok) {
    logger.warn(`Vendor model check: could not read ${provider}'s models (${fetched.message}); no alert raised.`);
    return { report: { ok: false, alerted: false, error: fetched.message }, stateChanged: false };
  }

  const activeList = await ensureMarketPrices(provider, context);
  const diff = diffPriceListAgainstVendor(activeList, provider, fetched.models);
  const counts = { ok: true, candidates: diff.candidates.length, vanished: diff.vanished.length };
  const signature = await diffSignature(diff);
  const previous = state.providers[provider];

  if (!signature) {
    // Nothing new or vanished: forget the last alert, so the same set re-appearing later alerts again.
    delete state.providers[provider];
    return { report: { ...counts, alerted: false }, stateChanged: previous !== undefined };
  }

  const alertedRecently = previous !== undefined && now - Date.parse(previous.alertedAt) < VENDOR_REALERT_MS;

  if (previous?.signature === signature && alertedRecently) {
    return { report: { ...counts, alerted: false }, stateChanged: false };
  }

  getMonitor(context).alert(ALERT_SIGNALS.VENDOR_MODELS_CHANGED, describeDiff(provider, diff), {
    severity: 'info',
    scope: 'vendor-model-check',
    tags: { provider, candidates: counts.candidates, vanished: counts.vanished },
  });
  state.providers[provider] = { signature, alertedAt: new Date(now).toISOString() };

  return { report: { ...counts, alerted: true }, stateChanged: true };
}

/**
 * The diff's identity: a SHA-256 (hex) of its sorted new (`+id`) and vanished (`-id`) ids, or '' when both are
 * empty. Hashed because fal alone lists over a thousand models the list does not carry.
 */
async function diffSignature(diff: VendorDiff): Promise<string> {
  const ids = [...diff.candidates.map((model) => `+${model.id}`), ...diff.vanished.map((model) => `-${model.id}`)];

  if (ids.length === 0) {
    return '';
  }

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ids.sort().join('\n')));

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A list of ids, the first few named and the rest counted. */
function nameSome(ids: string[]): string {
  const named = ids.slice(0, IDS_NAMED_IN_ALERT).join(', ');
  const rest = ids.length - IDS_NAMED_IN_ALERT;

  return rest > 0 ? `${named} and ${rest} more` : named;
}

/** The alert's one-paragraph detail. */
function describeDiff(provider: MarketPriceProvider, diff: VendorDiff): string {
  const parts: string[] = [];

  if (diff.candidates.length > 0) {
    parts.push(`${diff.candidates.length} new (${nameSome(diff.candidates.map((model) => model.id))})`);
  }

  if (diff.vanished.length > 0) {
    parts.push(`${diff.vanished.length} vanished (${nameSome(diff.vanished.map((model) => model.id))})`);
  }

  return (
    `${provider} lists models its active price list does not match: ${parts.join('; ')}. ` +
    'Review them in Settings → Admin → Marketplace prices → New models; nothing was applied.'
  );
}

/** The stored alert state, or an empty one when it is missing or unreadable (never throws). */
async function readCheckState(store: ObjectStore): Promise<VendorCheckState> {
  try {
    const bytes = await store.get(VENDOR_CHECK_KEY);
    const parsed: unknown = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;

    return { providers: parseProviders(parsed) };
  } catch (error) {
    logger.warn(`Could not read ${VENDOR_CHECK_KEY}; alerting as if none were raised: ${(error as Error).message}`);
    return { providers: {} };
  }
}

/** The valid per-provider entries of an untrusted stored value. */
function parseProviders(parsed: unknown): VendorCheckState['providers'] {
  const providers: VendorCheckState['providers'] = {};
  const stored = (parsed as { providers?: unknown } | null)?.providers;

  if (typeof stored !== 'object' || stored === null) {
    return providers;
  }

  for (const provider of MARKET_PRICE_PROVIDERS) {
    const entry = (stored as Record<string, unknown>)[provider] as Partial<ProviderAlertState> | undefined;

    if (typeof entry?.signature === 'string' && typeof entry.alertedAt === 'string') {
      providers[provider] = { signature: entry.signature, alertedAt: entry.alertedAt };
    }
  }

  return providers;
}

/** Store the alert state; a failure is logged (the next run may then repeat an alert, never miss one). */
async function writeCheckState(store: ObjectStore, state: VendorCheckState): Promise<void> {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(state, null, 2));
    await store.put(VENDOR_CHECK_KEY, bytes, 'application/json');
  } catch (error) {
    logger.warn(`Could not write ${VENDOR_CHECK_KEY}: ${(error as Error).message}`);
  }
}
