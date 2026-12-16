/**
 * Marketplace prices — the Admin panel's control over what the platform believes KIE charges (§4.6).
 *
 * The active list prices EVERYTHING the platform bills: LLM tokens now, media generation (§4.16) as
 * it lands. Ordinary maintenance happens here — fetch KIE's feed for comparison, edit the JSON,
 * promote — never by editing env vars (retired) or redeploying (the baked list is only the fallback).
 *
 * The route (`/api/admin/market-prices`) is the security boundary and the validator; this component
 * renders what it returns and shows every validation error on a refused promotion.
 *
 * When a PROMOTED list is active, new baked-catalogue models price nothing until an operator adopts
 * them (plan D7): the route's `catalogueDiff` drives a notice and an "Adopt baked updates" action,
 * which the route recomputes and promotes server-side as a new, rollback-able version.
 *
 * The **New models** view (`NewModelsSection`, FR12–FR15) finds what a vendor lists that the active list
 * lacks and merges an adopted row into this panel's JSON draft (`mergeIntoDraft`); the media table flags
 * models the catalogue hides (`catalogueIssues`: untested, retired, …). Nothing changes until Promote.
 */
import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import {
  HIDDEN_CHIP,
  NewModelsSection,
  type AdoptSection,
  type CatalogueIssue,
  type DraftListResult,
  type PriceListProvider,
} from './NewModelsSection';
import { RungModelsCard, type RungEnvironmentDefault, type RungId, type RungModels } from './RungModelsCard';

interface LlmRow {
  inputPerMTok: number;
  outputPerMTok: number;

  /** gpt-* rows only — KIE publishes both, and the pair is atomic (see `market-prices.ts`). */
  cachedInputPerMTok?: number;
  cacheWritePerMTok?: number;
}
interface MediaVariant {
  options: Record<string, string | number | boolean>;
  usd: number;
}
interface MediaRow {
  kind: 'image' | 'video' | 'audio';
  label: string;
  vendor: string;
  unit: 'per_image' | 'per_second' | 'per_video' | 'per_request' | 'per_1k_chars';
  aliases?: string[];
  variants: MediaVariant[];
}
interface PriceList {
  schemaVersion: number;
  capturedAt: string;
  source: string;
  llm: Record<string, LlmRow>;
  media: Record<string, MediaRow>;
  search?: { creditsPerSearch: number };

  /** The Standard / Premium / Platinum models an admin set on the Anthropic list (T12); absent = env vars. */
  rungs?: RungModels;
}

/** The route's `catalogueDiff`: how the active list differs from the baked catalogue (plan D7). */
interface CatalogueDiff {
  missingIds: string[];
  retiredStillListed: string[];
  adoptedList: PriceList | null;
}
interface MarketPricesState {
  /** Which marketplace the SERVER loaded. Optional so an older bundle against a newer route still renders. */
  provider?: string;

  /** Every marketplace the route offers — the selector must not hold its own copy of this list. */
  providers?: string[];

  active: { versionId: string | null; list: PriceList };
  versions: Array<{ versionId: string; size: number; storedAt?: string; active: boolean }>;
  baked: PriceList;
  storage: string;

  /** Optional so an older route against a newer bundle still renders (no notice). */
  catalogueDiff?: CatalogueDiff;

  /** Media models the catalogue hides or retires, and their last test render. Optional for an older route. */
  catalogueIssues?: Record<string, CatalogueIssue>;

  /** What each rung falls back to with no Admin rung (env var, then built-in). Anthropic only; optional. */
  rungEnvironmentDefaults?: Partial<Record<RungId, RungEnvironmentDefault>>;
}

/**
 * One row of a vendor's pricing feed, NORMALISED — the two vendors publish different shapes.
 *
 * KIE returns display STRINGS (`modelDescription`, `usdPrice`); fal returns one account-specific base
 * price per model. Rather than render one shape and silently blank the other, the panel maps both onto
 * {label, detail, price} at the fetch seam.
 */
interface FeedRow {
  label: string;
  detail: string;
  price: string;
}

const UNIT_LABEL: Record<MediaRow['unit'], string> = {
  per_image: 'per image',
  per_second: 'per second',
  per_video: 'per video',
  per_request: 'per request',
  per_1k_chars: 'per 1,000 characters',
};

/**
 * Which marketplace the panel is editing.
 *
 * 🔴 It rides in EVERY request, and a promotion targets whichever provider is selected — so the
 * selected value and the displayed list must never come apart. `load()` re-fetches on every change
 * and the response echoes its own `provider` back, which is what the header renders: the panel shows
 * what the SERVER says it loaded, never what the local state hoped for. Promoting one gateway's rates
 * over another's pointer is a silent repricing, so this is not a cosmetic filter.
 */
type PriceProvider = PriceListProvider;

/** Media-only gateways sell no LLM — their list has no LLM table to show (mirrors the server rule). */
const MEDIA_ONLY_PROVIDERS: readonly PriceProvider[] = ['FAL'];

/** How many ids the one-line notice names before eliding the rest — the confirm card lists them all. */
const NOTICE_ID_LIMIT = 4;

/**
 * The ids a notice clause names, e.g. `nano-banana-3, seedream/5-5-text-to-image, …`.
 *
 * @param ids - The model ids to name.
 * @returns The first `NOTICE_ID_LIMIT` ids, comma-separated, with an ellipsis when more remain.
 */
function listIds(ids: string[]): string {
  const shownIds = ids.slice(0, NOTICE_ID_LIMIT).join(', ');

  return ids.length > NOTICE_ID_LIMIT ? `${shownIds}, …` : shownIds;
}

/**
 * The notice sentence: which baked models the active list lacks and which retired ones it still lists.
 *
 * @param diff - The route's catalogue diff (at least one side non-empty).
 * @returns One line, e.g. "3 new models in the baked catalogue are not in the active list (…) · 2 retired
 *   models still listed (…)".
 */
function describeCatalogueDiff(diff: CatalogueDiff): string {
  const clauses: string[] = [];
  const missingCount = diff.missingIds.length;
  const retiredCount = diff.retiredStillListed.length;

  if (missingCount > 0) {
    const subject =
      missingCount === 1
        ? '1 new model in the baked catalogue is'
        : `${missingCount} new models in the baked catalogue are`;
    clauses.push(`${subject} not in the active list (${listIds(diff.missingIds)})`);
  }

  if (retiredCount > 0) {
    const subject = retiredCount === 1 ? '1 retired model' : `${retiredCount} retired models`;
    clauses.push(`${subject} still listed (${listIds(diff.retiredStillListed)})`);
  }

  return clauses.join(' · ');
}

/** What the catalogue says on screen for each reason it hides a priced model (retired has its own label). */
const HIDDEN_LABEL: Record<Exclude<CatalogueIssue['hidden'], null>, string> = {
  untested: 'Hidden until tested',
  retired: 'Retired',
  unpriced: 'Hidden — no price variants',
  'unknown-family': 'Hidden — unknown wire family',
  'no-catalogue-fields': 'Hidden — no catalogue fields',
};

/**
 * The flag a media table row carries, if any: its retirement (with the replacement users are sent to)
 * or why the catalogue hides it.
 *
 * @param issue - The route's issue for the row, when it has one.
 * @returns The label, or null for a visible, current model.
 */
function catalogueIssueLabel(issue: CatalogueIssue | undefined): string | null {
  if (issue?.retired) {
    return `Retired — use ${issue.retired.replacement}`;
  }

  return issue?.hidden ? HIDDEN_LABEL[issue.hidden] : null;
}

/** Map a vendor feed row onto the panel's three columns. */
function normaliseFeedRow(row: Record<string, unknown>, provider: PriceProvider): FeedRow {
  if (provider === 'FAL') {
    /*
     * fal reports ONE account-specific base price per model, in its own unit word ("images",
     * "seconds"). Variant multipliers (resolution, audio) are not in it — compare the base only.
     */
    const price = row.unitPrice as number | null;

    return {
      label: String(row.endpointId ?? ''),
      detail: `account price · ${String(row.currency ?? '')}`,
      price: price == null ? '—' : `$${price} per ${String(row.unit ?? '?')}`,
    };
  }

  return {
    label: String(row.modelDescription ?? ''),
    detail: String(row.interfaceType ?? ''),
    price: `$${row.usdPrice ?? '?'} ${row.creditUnit ?? ''}`,
  };
}

export function MarketPricesSection() {
  /*
   * Opens on Anthropic: since 2026-10-03 it is the only list that prices agent turns (KIE's and FAL's
   * price media), so it is the list an operator comes here to read or change.
   */
  const [provider, setProvider] = useState<PriceProvider>('Anthropic');
  const [state, setState] = useState<MarketPricesState | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [feed, setFeed] = useState<FeedRow[] | null>(null);
  const [feedFilter, setFeedFilter] = useState('');
  const [confirmingAdopt, setConfirmingAdopt] = useState(false);
  const [testModelId, setTestModelId] = useState('');

  const load = (which: PriceProvider = provider) => {
    fetch(`/api/admin/market-prices?provider=${encodeURIComponent(which)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => data && setState(data as MarketPricesState))
      .catch(() => undefined);
  };

  useEffect(() => {
    /*
     * Clear the loaded list BEFORE fetching the new provider's, so the panel cannot show one
     * provider's prices under the other's name for the duration of a round trip. A stale table under
     * a switched heading is exactly the misreading that gets the wrong list promoted.
     */
    setState(null);
    setFeed(null);
    setEditing(false);
    setConfirmingAdopt(false);
    setTestModelId('');
    load(provider);
  }, [provider]);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch('/api/admin/market-prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    return { ok: r.ok, data: (await r.json()) as Record<string, unknown> };
  };

  const promote = async () => {
    let parsed: unknown;

    try {
      parsed = JSON.parse(draft);
    } catch (error) {
      setErrors([`Not valid JSON: ${(error as Error).message}`]);
      return;
    }

    setBusy(true);
    setErrors([]);

    try {
      const { ok, data } = await post({ action: 'promote', provider, list: parsed, note });

      if (!ok) {
        // The route returns EVERY validation error at once — show them all, not just the first.
        setErrors((data.errors as string[]) ?? [String(data.message ?? 'Promotion refused.')]);
        return;
      }

      const pointer = data.pointer as { versionId: string };
      toast.success(`${provider} prices promoted — ${pointer.versionId} is live for all billing.`);
      setEditing(false);
      setNote('');
      load();
    } finally {
      setBusy(false);
    }
  };

  /**
   * Merges an adopted row into the JSON draft (opening the editor on the active list when it is closed),
   * for the admin to confirm before Promote. Nothing is stored here.
   *
   * @param section - `media` or `llm`: which half of the list the row belongs in.
   * @param modelId - The row's id.
   * @param row - The prefilled row.
   * @returns Null when merged, or why it could not be (the open draft is not valid JSON).
   */
  const mergeIntoDraft = (section: AdoptSection, modelId: string, row: unknown): string | null => {
    if (!state) {
      return 'The price list has not loaded yet.';
    }

    let list: Record<AdoptSection, Record<string, unknown>>;

    try {
      list = editing ? JSON.parse(draft) : structuredClone(state.active.list);
    } catch (error) {
      return `The open draft is not valid JSON, so nothing was merged: ${(error as Error).message}`;
    }

    list[section] = { ...list[section], [modelId]: row };
    setDraft(JSON.stringify(list, null, 2));
    setErrors([]);
    setEditing(true);

    return null;
  };

  /**
   * The list a test render prices from: the open draft (so an adopted, unpromoted model can be tested),
   * or none — the active list — when the editor is closed.
   */
  const readDraftList = (): DraftListResult => {
    if (!editing) {
      return { ok: true, list: null };
    }

    try {
      return { ok: true, list: JSON.parse(draft) };
    } catch (error) {
      return { ok: false, message: `The open draft is not valid JSON: ${(error as Error).message}` };
    }
  };

  const rollback = async (versionId: string) => {
    setBusy(true);

    try {
      const { ok, data } = await post({ action: 'rollback', provider, versionId });

      if (!ok) {
        toast.error(String(data.message ?? 'Rollback failed.'));
        return;
      }

      toast.success(`Rolled ${provider} prices back to ${versionId}.`);
      load();
    } finally {
      setBusy(false);
    }
  };

  /**
   * Adopt the baked catalogue's updates. The body names only the provider: the route recomputes the
   * diff from its own active list and promotes it as a new version, so a stale notice cannot promote
   * anything the server would not.
   */
  const adoptBaked = async () => {
    setBusy(true);
    setErrors([]);

    try {
      const { ok, data } = await post({ action: 'adopt-baked', provider });

      if (!ok) {
        setErrors((data.errors as string[]) ?? [String(data.message ?? 'Adoption refused.')]);
        toast.error(String(data.message ?? 'The baked catalogue could not be adopted.'));

        return;
      }

      const pointer = data.pointer as { versionId: string };
      toast.success(`Baked catalogue adopted — ${provider} ${pointer.versionId} is live for all billing.`);
      setConfirmingAdopt(false);
      load();
    } finally {
      setBusy(false);
    }
  };

  const fetchFeed = async () => {
    setBusy(true);

    try {
      const { ok, data } = await post({ action: 'fetch-feed', provider });

      if (!ok) {
        toast.error(String(data.message ?? `Could not reach the ${provider} pricing feed.`));
        return;
      }

      const result = data.feed as { rows: Array<Record<string, unknown>>; reportedTotal: number };
      setFeed(result.rows.map((row) => normaliseFeedRow(row, provider)));
      toast.success(`Fetched ${result.rows.length} of ${result.reportedTotal} ${provider} price rows.`);
    } finally {
      setBusy(false);
    }
  };

  if (!state) {
    return (
      <section>
        <h3 className="text-sm font-semibold text-bolt-elements-textPrimary">Marketplace prices</h3>
        <div className="mt-2 text-sm text-bolt-elements-textSecondary">Loading…</div>
      </section>
    );
  }

  const { active } = state;
  const catalogueDiff = state.catalogueDiff;
  const hasCatalogueUpdates = Boolean(catalogueDiff?.adoptedList);
  const mediaEntries = Object.entries(active.list.media);
  const shownFeed = feed?.filter(
    (row) => !feedFilter || `${row.label} ${row.detail}`.toLowerCase().includes(feedFilter.toLowerCase()),
  );

  return (
    <section>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-bolt-elements-textPrimary">Marketplace prices</h3>
        <div className="flex gap-2">
          {/*
           * Which marketplace is being edited. FIRST in the row and always visible, because every
           * other control on this panel acts on it — a promote button whose target is inferable only
           * from a heading further down is how the wrong list gets repriced.
           */}
          <select
            className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary disabled:opacity-50"
            disabled={busy}
            value={provider}
            onChange={(e) => setProvider(e.target.value as PriceProvider)}
            aria-label="Price list provider"
          >
            {(state.providers ?? ['KIE', 'Anthropic', 'FAL']).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {/* Anthropic publishes a pricing page, not a feed — there is nothing for this button to fetch. */}
          {provider !== 'Anthropic' && (
            <button
              className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary disabled:opacity-50"
              disabled={busy}
              onClick={() => void fetchFeed()}
            >
              Fetch {provider} feed
            </button>
          )}
          <button
            className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary disabled:opacity-50"
            disabled={busy}
            onClick={() => {
              setDraft(JSON.stringify(active.list, null, 2));
              setErrors([]);
              setEditing((e) => !e);
            }}
          >
            {editing ? 'Close editor' : 'Edit price list'}
          </button>
        </div>
      </div>

      <div className="mt-2 text-xs text-bolt-elements-textTertiary">
        {/* The SERVER's echo of what it loaded — never the local selector, which can be mid-switch. */}
        {state.provider ?? provider} ·{' '}
        {active.versionId
          ? `Active version ${active.versionId} · stored in ${state.storage}`
          : 'Using the BAKED defaults (nothing promoted yet)'}
        {' · '}captured {active.list.capturedAt}
      </div>

      {/*
       * The baked catalogue moved on since this list was promoted (plan D7). Nothing changes until the
       * operator confirms — the notice only says what adopting would do.
       */}
      {catalogueDiff && hasCatalogueUpdates && (
        <div className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-bolt-elements-textSecondary">
          <div className="flex items-center gap-2">
            <div className="flex-1">{describeCatalogueDiff(catalogueDiff)}</div>
            {!confirmingAdopt && (
              <button
                className="text-xs px-2 py-1 rounded bg-amber-500/20 text-amber-600 dark:text-amber-400 whitespace-nowrap disabled:opacity-50"
                disabled={busy}
                onClick={() => setConfirmingAdopt(true)}
              >
                Adopt baked updates
              </button>
            )}
          </div>
          {confirmingAdopt && (
            <div
              role="dialog"
              aria-label="Confirm adopting the baked catalogue"
              className="mt-2 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-2"
            >
              <div className="font-medium text-bolt-elements-textPrimary">
                Promote a new {provider} version with these changes? ALL billing prices from it immediately; the current
                version stays available to roll back to.
              </div>
              {catalogueDiff.missingIds.length > 0 && (
                <div className="mt-1.5">
                  <div className="text-bolt-elements-textTertiary">Add from the baked catalogue:</div>
                  <ul className="mt-0.5 list-disc pl-5">
                    {catalogueDiff.missingIds.map((modelId) => (
                      <li key={modelId}>
                        {catalogueDiff.adoptedList?.media[modelId]?.label ?? modelId}
                        <span className="text-bolt-elements-textTertiary"> · {modelId}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {catalogueDiff.retiredStillListed.length > 0 && (
                <div className="mt-1.5">
                  <div className="text-bolt-elements-textTertiary">Remove (retired by kie):</div>
                  <ul className="mt-0.5 list-disc pl-5">
                    {catalogueDiff.retiredStillListed.map((modelId) => (
                      <li key={modelId}>{modelId}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-1.5 text-bolt-elements-textTertiary">
                LLM rows and every other price stay as they are.
              </div>
              {errors.length > 0 && (
                <div className="mt-1.5 rounded-md bg-red-500/10 px-2 py-1 text-red-500">
                  {errors.map((error) => (
                    <div key={error}>{error}</div>
                  ))}
                </div>
              )}
              <div className="mt-2 flex justify-end gap-2">
                <button
                  className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary disabled:opacity-50"
                  disabled={busy}
                  onClick={() => setConfirmingAdopt(false)}
                >
                  Cancel
                </button>
                <button
                  className="text-xs px-3 py-1 rounded bg-green-500/10 text-green-600 dark:text-green-400 disabled:opacity-50"
                  disabled={busy}
                  onClick={() => void adoptBaked()}
                >
                  Promote adopted list
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* What LLM billing is using right now. Cache handling is per FAMILY — see the footer below. */}
      {MEDIA_ONLY_PROVIDERS.includes(provider) ? (
        <div className="mt-2 rounded-md border border-bolt-elements-borderColor px-3 py-2 text-xs text-bolt-elements-textTertiary">
          {provider} is a media-only gateway — it sells no LLM, so its list has no LLM rows (a list carrying any is
          refused). Only the media table below is billed from it.
        </div>
      ) : (
        <div className="mt-2 rounded-md border border-bolt-elements-borderColor overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-bolt-elements-textTertiary">
                <th className="px-3 py-1.5 font-medium">LLM model</th>
                <th className="px-3 py-1.5 font-medium text-right">Input $/MTok</th>
                <th className="px-3 py-1.5 font-medium text-right">Output $/MTok</th>
                <th className="px-3 py-1.5 font-medium text-right">Cached in $/MTok</th>
                <th className="px-3 py-1.5 font-medium text-right">Cache write $/MTok</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(active.list.llm).map(([model, row]) => (
                <tr key={model} className="border-t border-bolt-elements-borderColor">
                  <td className="px-3 py-1.5 text-bolt-elements-textPrimary">{model}</td>
                  <td className="px-3 py-1.5 text-right text-bolt-elements-textSecondary">${row.inputPerMTok}</td>
                  <td className="px-3 py-1.5 text-right text-bolt-elements-textSecondary">${row.outputPerMTok}</td>
                  <td className="px-3 py-1.5 text-right text-bolt-elements-textSecondary">
                    {row.cachedInputPerMTok === undefined ? 'derived' : `$${row.cachedInputPerMTok}`}
                  </td>
                  <td className="px-3 py-1.5 text-right text-bolt-elements-textSecondary">
                    {row.cacheWritePerMTok === undefined ? 'derived' : `$${row.cacheWritePerMTok}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-3 py-1.5 text-[11px] text-bolt-elements-textTertiary border-t border-bolt-elements-borderColor space-y-1">
            <div>
              Only Claude models are listed: every agent turn runs on Anthropic Managed Agents. Cache prices for a{' '}
              <strong>claude-*</strong> row are derived (0.1× input for reads, 2.0× input for 1-hour writes) — quoting
              them is refused.
            </div>
            <div>
              Rows are keyed by the <strong>API model id</strong> (dashes: <code>claude-fable-5-2</code>), never by the
              display name in a pricing feed (<code>claude-fable-5.2</code>) — a feed name prices nothing real.
            </div>
          </div>
        </div>
      )}

      {/* Media pricing — what generate_image / generate_video will debit from (§4.16). */}
      {mediaEntries.length > 0 && (
        <div className="mt-2 rounded-md border border-bolt-elements-borderColor overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-bolt-elements-textTertiary">
                <th className="px-3 py-1.5 font-medium">Media model</th>
                <th className="px-3 py-1.5 font-medium">Kind</th>
                <th className="px-3 py-1.5 font-medium">Unit</th>
                <th className="px-3 py-1.5 font-medium text-right">USD range</th>
              </tr>
            </thead>
            <tbody>
              {mediaEntries.map(([model, row]) => {
                const prices = row.variants.map((v) => v.usd);
                const min = Math.min(...prices);
                const max = Math.max(...prices);
                const issue = state.catalogueIssues?.[model];
                const issueLabel = catalogueIssueLabel(issue);
                const failedTest = issue?.lastTest && !issue.lastTest.passed ? issue.lastTest : null;

                return (
                  <tr key={model} className="border-t border-bolt-elements-borderColor">
                    <td className="px-3 py-1.5 text-bolt-elements-textPrimary">
                      {row.label}
                      <span className="text-bolt-elements-textTertiary"> · {model}</span>
                      {issueLabel && (
                        <span
                          className={HIDDEN_CHIP}
                          title={issue?.retired?.message ?? failedTest?.vendorMessage ?? undefined}
                        >
                          {issueLabel}
                        </span>
                      )}
                      {failedTest && (
                        <span className="ml-1 text-[11px] text-red-500">
                          last test failed: {failedTest.vendorMessage || 'no vendor message'}
                        </span>
                      )}
                      {issue?.hidden === 'untested' && (
                        <button
                          className="ml-2 text-[11px] underline text-bolt-elements-textSecondary"
                          onClick={() => setTestModelId(model)}
                        >
                          Test render
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-bolt-elements-textSecondary">{row.kind}</td>
                    <td className="px-3 py-1.5 text-bolt-elements-textSecondary">{UNIT_LABEL[row.unit]}</td>
                    <td className="px-3 py-1.5 text-right text-bolt-elements-textSecondary">
                      {min === max ? `$${min}` : `$${min}–$${max}`}
                      <span className="text-bolt-elements-textTertiary"> · {row.variants.length} variants</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Web search billing — the flat credit toll for the agent's web_search research tool (§4.2). */}
      <div className="mt-2 rounded-md border border-bolt-elements-borderColor overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-bolt-elements-textTertiary">
              <th className="px-3 py-1.5 font-medium">Web search (web_search)</th>
              <th className="px-3 py-1.5 font-medium text-right">Credits / search</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-bolt-elements-borderColor">
              <td className="px-3 py-1.5 text-bolt-elements-textPrimary">
                Flat toll per billable search
                <span className="text-bolt-elements-textTertiary"> · paid backends (SerpApi / Brave) only</span>
              </td>
              <td className="px-3 py-1.5 text-right text-bolt-elements-textSecondary">
                {active.list.search?.creditsPerSearch ?? state.baked.search?.creditsPerSearch ?? 0}
                {active.list.search === undefined && (
                  <span className="text-bolt-elements-textTertiary"> (baked default)</span>
                )}
              </td>
            </tr>
          </tbody>
        </table>
        <div className="px-3 py-1.5 text-[11px] text-bolt-elements-textTertiary border-t border-bolt-elements-borderColor">
          Free backends (DuckDuckGo / SearXNG) never bill. Set <code>search.creditsPerSearch</code> to 0 to stop billing
          search entirely. web_fetch is always free.
        </div>
      </div>

      {/* What the vendor offers that the active list lacks — adopt into the draft below, test, promote. */}
      <NewModelsSection
        key={provider}
        provider={provider}
        catalogueIssues={state.catalogueIssues ?? {}}
        testModelId={testModelId}
        onTestModelChange={setTestModelId}
        onAdopt={mergeIntoDraft}
        readDraftList={readDraftList}
        onTested={() => load()}
      />

      {editing && (
        <div className="mt-2 flex flex-col gap-2">
          {provider === 'Anthropic' && (
            <RungModelsCard
              draft={draft}
              onDraftChange={setDraft}
              activeRungs={state.active.list.rungs}
              environmentDefaults={state.rungEnvironmentDefaults}
              disabled={busy}
            />
          )}
          <textarea
            className="w-full h-64 font-mono text-xs p-2 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
          />
          {errors.length > 0 && (
            <div className="text-xs px-3 py-2 rounded-md bg-red-500/10 text-red-500">
              {errors.map((error, i) => (
                <div key={i}>{error}</div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <input
              className="flex-1 text-xs px-2 py-1.5 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
              placeholder="Note (e.g. 'Kling reprice, July feed')"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <button
              className="text-xs px-3 py-1.5 rounded bg-green-500/10 text-green-600 dark:text-green-400 disabled:opacity-50"
              disabled={busy}
              onClick={() => {
                if (confirm('Promote this price list? ALL billing prices from it immediately.')) {
                  void promote();
                }
              }}
            >
              Promote
            </button>
          </div>
        </div>
      )}

      {state.versions.filter((v) => !v.active).length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {state.versions
            .filter((v) => !v.active)
            .map((v) => (
              <div
                key={v.versionId}
                className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-bolt-elements-borderColor"
              >
                <div className="flex-1 min-w-0 text-xs text-bolt-elements-textSecondary truncate">
                  {v.versionId}
                  {v.storedAt ? ` · ${new Date(v.storedAt).toLocaleString()}` : ''}
                </div>
                <button
                  className="text-xs px-2 py-1 rounded bg-red-500/10 text-red-500 disabled:opacity-50"
                  disabled={busy}
                  onClick={() => {
                    if (confirm(`Roll ALL billing prices back to ${v.versionId}?`)) {
                      void rollback(v.versionId);
                    }
                  }}
                >
                  Roll back
                </button>
              </div>
            ))}
        </div>
      )}

      {/* The vendor's own feed, for the operator's eyes — comparison only, never machine-applied. */}
      {shownFeed && (
        <div className="mt-2 rounded-md border border-bolt-elements-borderColor">
          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-bolt-elements-borderColor">
            <input
              className="flex-1 text-xs px-2 py-1 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
              placeholder={`Filter ${provider} rows (e.g. kling, banana, claude)…`}
              value={feedFilter}
              onChange={(e) => setFeedFilter(e.target.value)}
            />
            <button
              className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary"
              onClick={() => setFeed(null)}
            >
              Close
            </button>
          </div>
          <div className="max-h-64 overflow-y-auto">
            <table className="w-full text-xs">
              <tbody>
                {shownFeed.map((row, i) => (
                  <tr key={i} className="border-t border-bolt-elements-borderColor first:border-t-0">
                    <td className="px-3 py-1 text-bolt-elements-textSecondary">{row.label}</td>
                    <td className="px-3 py-1 text-bolt-elements-textTertiary">{row.detail}</td>
                    <td className="px-3 py-1 text-right text-bolt-elements-textPrimary whitespace-nowrap">
                      {row.price}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
