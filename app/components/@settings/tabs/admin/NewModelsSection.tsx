/**
 * New models — the Marketplace prices panel's view of what a vendor offers that the active list does not
 * (spec FR12–FR15, `data-driven-media-model-catalogue` T11).
 *
 * Everything here is on demand and read-only until the admin promotes:
 *  - **Find new models** asks the route's `vendor-diff` (KIE's pricing feed, fal's model API, Anthropic's
 *    Models API — all free) and lists the candidates and the models the vendor no longer lists;
 *  - **Adopt** asks `adopt-draft` for a prefilled row and hands it to the panel's JSON draft, where the
 *    admin confirms the id, family, offers, defaults and prices before the existing **Promote**;
 *  - **Test render** (media gateways only) shows the platform's price first, runs only after an in-panel
 *    confirm, then polls every 3 s until the gateway answers pass or fail (FR14).
 *
 * A settings view: state changes on clicks and on the poll timer only — nothing runs per frame.
 */
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { ask } from './admin-ui';

/** The price lists the panel switches between. */
export type PriceListProvider = 'KIE' | 'Anthropic' | 'FAL';

/** Which half of the price list an adopted row belongs in. */
export type AdoptSection = 'media' | 'llm';

/** Why the catalogue hides a priced media model (the route's `HiddenReason`). */
export type HiddenReason = 'no-catalogue-fields' | 'unknown-family' | 'retired' | 'unpriced' | 'untested';

/** The outcome of one admin test render (the route's `ModelTestRecord`). */
export interface ModelTestResult {
  family: string;
  passed: boolean;
  testedAt: string;
  vendorMessage: string;
  outputUrl: string | null;
  usd: number;
}

/** What Admin flags on one priced media model (the route's `catalogueIssues` entry). */
export interface CatalogueIssue {
  hidden: HiddenReason | null;
  retired: { replacement: string; retiredOn: string; message: string } | null;
  lastTest: ModelTestResult | null;
}

/** The admin's JSON draft as a test render needs it: the parsed list, none (use the active list), or why not. */
export type DraftListResult = { ok: true; list: unknown } | { ok: false; message: string };

/** One model a vendor lists (the route's `VendorModel`). */
interface VendorModel {
  id: string;
  displayName: string;
  kind?: string;
  vendor?: string;
  quotedUsd?: number;
  quotedUnit?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  retiresAt?: string;
}

/** A row of the active list the vendor no longer lists. */
interface VanishedModel {
  id: string;
  aliases: string[];
  label?: string;
}

/** The route's `vendor-diff` answer. */
interface VendorDiffAnswer {
  fetched: number;
  diff: { candidates: VendorModel[]; vanished: VanishedModel[] };
}

/** A prefilled media row (the route's `MediaAdoptDraft`). */
interface MediaAdoptDraft {
  type: 'media';
  suggestedId: string;
  sibling: { id: string; sharedPrefix: string } | null;
  row: { variants: unknown[]; catalogue?: { family?: string } } & Record<string, unknown>;
}

/** A prefilled Anthropic LLM row (the route's `LlmAdoptDraft`). */
interface LlmAdoptDraft {
  type: 'llm';
  suggestedId: string;
  family: string | null;
  policy: { cacheProfile: string; maxTokenAllowed: number; maxCompletionTokens: number } | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  rate: { inputPerMTok: number | null; outputPerMTok: number | null };
}

/** What `adopt-draft` returns. */
type AdoptDraft = MediaAdoptDraft | LlmAdoptDraft;

/** The cheapest priced render of a model, shown before anything is spent (the route's `TestRenderPreview`). */
interface TestRenderPreview {
  modelId: string;
  label: string;
  role: string;
  family: string;
  options: Record<string, string | number | boolean>;
  durationSeconds?: number;
  usd: number;
}

/** A running test render (the route's `TestRenderHandle`). */
interface TestRenderHandle {
  taskId: string;
  modelId: string;
  usd: number;
}

/** One `test-render-status` answer. */
type TestRenderPollResult =
  | { state: 'running'; taskId: string }
  | { state: 'finished'; taskId: string; modelId: string; record: ModelTestResult };

/** Where the test render flow is: idle, priced and waiting for the confirm, running, or finished. */
type TestRenderStage =
  | { stage: 'idle' }
  | { stage: 'confirming'; preview: TestRenderPreview }
  | { stage: 'running'; handle: TestRenderHandle }
  | { stage: 'finished'; modelId: string; record: ModelTestResult };

/** fal lists more than a thousand models: the list shows this many matches, and the filter narrows them. */
const CANDIDATE_LIST_LIMIT = 50;

/** How often a running test render is polled, in milliseconds (FR14: every 3 s while it runs). */
const TEST_RENDER_POLL_MS = 3000;

/** The route every action here posts to. */
const MARKET_PRICES_URL = '/api/admin/market-prices';

/** The Admin panel's small neutral button. */
const BUTTON =
  'text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary whitespace-nowrap disabled:opacity-50';

/** The amber chip the panel flags a hidden or retired model with (the media table uses the same look). */
export const HIDDEN_CHIP =
  'ml-2 rounded px-1.5 py-0.5 text-[11px] font-normal bg-amber-500/15 text-amber-600 dark:text-amber-400';

/** What each vendor's list is called in the panel's sentences. */
const VENDOR_SOURCE: Readonly<Record<PriceListProvider, string>> = {
  KIE: "KIE's public pricing feed",
  FAL: "fal's model API",
  Anthropic: "Anthropic's Models API",
};

/** The text a filter is matched against for one candidate. */
function candidateSearchText(model: VendorModel): string {
  return [model.id, model.displayName, model.vendor ?? '', model.kind ?? ''].join(' ').toLowerCase();
}

/** A token count in thousands, e.g. `200K`. */
function formatTokens(tokens: number): string {
  const THOUSAND = 1000;

  return tokens >= THOUSAND ? `${Math.round(tokens / THOUSAND)}K` : String(tokens);
}

/**
 * The detail line under a candidate: what it renders and costs (KIE, fal) or its caps (Anthropic).
 *
 * @param model - The vendor model.
 * @returns The parts to join with a middle dot.
 */
function candidateDetail(model: VendorModel): string {
  const parts: string[] = [];

  if (model.kind) {
    parts.push(model.kind);
  }

  if (model.vendor) {
    parts.push(model.vendor);
  }

  if (model.quotedUsd !== undefined) {
    parts.push(`from $${model.quotedUsd}${model.quotedUnit ? ` ${model.quotedUnit.replace('_', ' ')}` : ''}`);
  }

  if (model.contextWindow !== undefined) {
    parts.push(`context ${formatTokens(model.contextWindow)} tokens`);
  }

  if (model.maxOutputTokens !== undefined) {
    parts.push(`output ${formatTokens(model.maxOutputTokens)} tokens`);
  }

  if (model.retiresAt) {
    parts.push(`retires ${model.retiresAt.slice(0, 10)}`);
  }

  return parts.join(' · ');
}

/**
 * A test render's option set in words, e.g. `resolution 720p · aspectRatio 16:9 · 5 s`.
 *
 * @param preview - The priced render.
 * @returns The sentence fragment.
 */
function describeRenderOptions(preview: TestRenderPreview): string {
  const parts = Object.entries(preview.options).map(([key, value]) => `${key} ${String(value)}`);

  if (preview.durationSeconds !== undefined) {
    parts.push(`${preview.durationSeconds} s`);
  }

  return parts.length > 0 ? parts.join(' · ') : 'default options';
}

/** Props of {@link NewModelsSection}. */
export interface NewModelsSectionProps {
  /** The price list the panel shows; the parent remounts this section when it changes. */
  provider: PriceListProvider;

  /** The route's flags for the active list's media models. */
  catalogueIssues: Readonly<Record<string, CatalogueIssue>>;

  /** The model the Test render control is on (the media table's own Test render sets it). */
  testModelId: string;

  /** Moves the Test render control to another model. */
  onTestModelChange: (modelId: string) => void;

  /**
   * Merges a prefilled row into the panel's JSON draft, opening the editor.
   *
   * @returns Null when merged, or why it could not be (the draft is not valid JSON).
   */
  onAdopt: (section: AdoptSection, modelId: string, row: unknown) => string | null;

  /** The draft a test render prices from: the editor's parsed JSON, or none when the editor is closed. */
  readDraftList: () => DraftListResult;

  /** Called when a test render finishes, so the panel reloads its flags. */
  onTested: () => void;
}

/**
 * The **New models** view for one price list: find candidates, adopt one into the draft, test-render it.
 */
export function NewModelsSection({
  provider,
  catalogueIssues,
  testModelId,
  onTestModelChange,
  onAdopt,
  readDraftList,
  onTested,
}: NewModelsSectionProps) {
  const [finding, setFinding] = useState(false);
  const [vendorFailure, setVendorFailure] = useState<string | null>(null);
  const [vendorDiff, setVendorDiff] = useState<VendorDiffAnswer | null>(null);
  const [filter, setFilter] = useState('');
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [lastAdopted, setLastAdopted] = useState<AdoptDraft | null>(null);
  const [adoptedMediaIds, setAdoptedMediaIds] = useState<string[]>([]);
  const [testRender, setTestRender] = useState<TestRenderStage>({ stage: 'idle' });
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const isMediaGateway = provider !== 'Anthropic';

  // The poll timer never outlives the view (a provider switch remounts it, closing Settings unmounts it).
  useEffect(() => stopPolling, []);

  /** Stops the running test render's poll timer, if any. */
  function stopPolling(): void {
    if (pollTimer.current !== null) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }

  /** Fetches the vendor's models and diffs them against the active list (free, read-only). */
  async function findNewModels(): Promise<void> {
    setFinding(true);
    setVendorFailure(null);

    try {
      const answer = await ask<VendorDiffAnswer>(MARKET_PRICES_URL, { action: 'vendor-diff', provider });
      setVendorDiff(answer);
    } catch (error) {
      setVendorDiff(null);
      setVendorFailure(error instanceof Error ? error.message : `Could not read ${VENDOR_SOURCE[provider]}.`);
    } finally {
      setFinding(false);
    }
  }

  /**
   * Asks for a prefilled row for one candidate and merges it into the JSON draft.
   *
   * @param candidate - The vendor model to adopt.
   */
  async function adopt(candidate: VendorModel): Promise<void> {
    setAdoptingId(candidate.id);

    try {
      const { draft } = await ask<{ draft: AdoptDraft }>(MARKET_PRICES_URL, {
        action: 'adopt-draft',
        provider,
        candidate,
      });
      const mergeError = mergeDraft(draft);

      if (mergeError) {
        toast.error(mergeError);
        return;
      }

      setLastAdopted(draft);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The candidate could not be adopted.');
    } finally {
      setAdoptingId(null);
    }
  }

  /**
   * Hands an adopt draft's row to the panel's JSON draft.
   *
   * @param draft - The route's prefilled row.
   * @returns Null when merged, or why not.
   */
  function mergeDraft(draft: AdoptDraft): string | null {
    if (draft.type === 'llm') {
      return onAdopt('llm', draft.suggestedId, { ...draft.rate });
    }

    const mergeError = onAdopt('media', draft.suggestedId, draft.row);

    if (!mergeError) {
      setAdoptedMediaIds((ids) => (ids.includes(draft.suggestedId) ? ids : [...ids, draft.suggestedId]));
      onTestModelChange(draft.suggestedId);
    }

    return mergeError;
  }

  /** The draft list a test request carries, or null after showing why the draft cannot be read. */
  function draftListOrError(): { list: unknown } | null {
    const draft = readDraftList();

    if (!draft.ok) {
      setTestError(draft.message);
      return null;
    }

    return { list: draft.list };
  }

  /** Prices the selected model's cheapest render and shows the confirm card — nothing is spent yet. */
  async function previewRender(): Promise<void> {
    const draft = draftListOrError();

    if (!draft || !testModelId) {
      return;
    }

    setTestBusy(true);
    setTestError(null);

    try {
      const { preview } = await ask<{ preview: TestRenderPreview }>(MARKET_PRICES_URL, {
        action: 'test-render-preview',
        provider,
        modelId: testModelId,
        draftList: draft.list,
      });
      setTestRender({ stage: 'confirming', preview });
    } catch (error) {
      setTestError(error instanceof Error ? error.message : 'The test render could not be priced.');
    } finally {
      setTestBusy(false);
    }
  }

  /**
   * Starts the confirmed render on the real gateway (paid by the platform) and polls it every 3 s.
   *
   * @param preview - The render the admin confirmed.
   */
  async function startRender(preview: TestRenderPreview): Promise<void> {
    const draft = draftListOrError();

    if (!draft) {
      return;
    }

    setTestBusy(true);
    setTestError(null);

    try {
      const { handle } = await ask<{ handle: TestRenderHandle }>(MARKET_PRICES_URL, {
        action: 'test-render',
        provider,
        modelId: preview.modelId,
        draftList: draft.list,
      });
      setTestRender({ stage: 'running', handle });
      stopPolling();
      pollTimer.current = setInterval(() => void pollRender(handle), TEST_RENDER_POLL_MS);
    } catch (error) {
      setTestError(error instanceof Error ? error.message : 'The test render could not be started.');
    } finally {
      setTestBusy(false);
    }
  }

  /**
   * One poll of a running test render; stops polling and reloads the panel's flags once it finishes.
   *
   * @param handle - The running render.
   */
  async function pollRender(handle: TestRenderHandle): Promise<void> {
    try {
      const { result } = await ask<{ result: TestRenderPollResult }>(MARKET_PRICES_URL, {
        action: 'test-render-status',
        provider,
        taskId: handle.taskId,
      });

      if (result.state === 'running') {
        return;
      }

      stopPolling();
      setTestRender({ stage: 'finished', modelId: result.modelId, record: result.record });
      onTested();
    } catch (error) {
      // A refused poll (unknown id, another gateway) will not recover: stop and say why.
      stopPolling();
      setTestRender({ stage: 'idle' });
      setTestError(error instanceof Error ? error.message : 'The test render could not be polled.');
    }
  }

  const untestedIds = Object.entries(catalogueIssues)
    .filter(([, issue]) => issue.hidden === 'untested')
    .map(([modelId]) => modelId);
  const testableIds = [...new Set([...(testModelId ? [testModelId] : []), ...adoptedMediaIds, ...untestedIds])];
  const candidates = vendorDiff?.diff.candidates ?? [];
  const query = filter.trim().toLowerCase();
  const matches = query ? candidates.filter((model) => candidateSearchText(model).includes(query)) : candidates;
  const shownMatches = matches.slice(0, CANDIDATE_LIST_LIMIT);
  const vanished = vendorDiff?.diff.vanished ?? [];

  return (
    <div className="mt-2 rounded-md border border-bolt-elements-borderColor">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-bolt-elements-borderColor">
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold text-bolt-elements-textPrimary">New models</div>
          <div className="text-[11px] text-bolt-elements-textTertiary">
            Compares the active {provider} list with {VENDOR_SOURCE[provider]}. Fetching is free and nothing changes
            until you promote.
          </div>
        </div>
        <button className={BUTTON} disabled={finding} onClick={() => void findNewModels()}>
          {finding ? (
            <span className="inline-flex items-center gap-1">
              <span className="i-ph:spinner-gap animate-spin" aria-hidden="true" />
              Finding…
            </span>
          ) : (
            'Find new models'
          )}
        </button>
      </div>

      {vendorFailure && (
        <div className="mx-3 my-2 text-xs px-3 py-2 rounded-md bg-red-500/10 text-red-500" role="alert">
          {VENDOR_SOURCE[provider]} could not be read: {vendorFailure}
        </div>
      )}

      {vendorDiff && (
        <div className="px-3 py-2 space-y-2">
          <div className="flex items-center gap-2">
            <input
              className="flex-1 text-xs px-2 py-1 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
              placeholder={`Filter ${candidates.length.toLocaleString()} new ${provider} models (id, name, maker)…`}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              aria-label="Filter new models"
            />
            <div className="text-[11px] text-bolt-elements-textTertiary whitespace-nowrap">
              {matches.length === candidates.length
                ? `${candidates.length.toLocaleString()} new of ${vendorDiff.fetched.toLocaleString()} listed`
                : `${matches.length.toLocaleString()} of ${candidates.length.toLocaleString()} new match`}
              {matches.length > CANDIDATE_LIST_LIMIT && ` · showing the first ${CANDIDATE_LIST_LIMIT}`}
            </div>
          </div>

          {shownMatches.length === 0 ? (
            <div className="text-xs text-bolt-elements-textTertiary">
              {candidates.length === 0
                ? `The active list already has every model ${VENDOR_SOURCE[provider]} lists.`
                : 'No new model matches the filter.'}
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto rounded-md border border-bolt-elements-borderColor">
              <table className="w-full text-xs">
                <tbody>
                  {shownMatches.map((model) => (
                    <tr key={model.id} className="border-t border-bolt-elements-borderColor first:border-t-0">
                      <td className="px-3 py-1.5">
                        <div className="text-bolt-elements-textPrimary">
                          {model.displayName}
                          <span className="text-bolt-elements-textTertiary"> · {model.id}</span>
                        </div>
                        <div className="text-[11px] text-bolt-elements-textTertiary">{candidateDetail(model)}</div>
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          className={BUTTON}
                          disabled={adoptingId !== null}
                          onClick={() => void adopt(model)}
                          aria-label={`Adopt ${model.id}`}
                        >
                          {adoptingId === model.id ? 'Adopting…' : 'Adopt'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {vanished.length > 0 && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-bolt-elements-textSecondary">
              <div className="font-medium text-bolt-elements-textPrimary">
                {vanished.length === 1 ? '1 model' : `${vanished.length} models`} in the active list{' '}
                {vanished.length === 1 ? 'is' : 'are'} no longer listed by {VENDOR_SOURCE[provider]} — never removed
                automatically; check and retire by hand:
              </div>
              <ul className="mt-1 list-disc pl-5">
                {vanished.map((model) => (
                  <li key={model.id}>
                    {model.label ?? model.id}
                    {model.label && <span className="text-bolt-elements-textTertiary"> · {model.id}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {lastAdopted && <AdoptedNote draft={lastAdopted} onDismiss={() => setLastAdopted(null)} />}

      {isMediaGateway && (
        <div className="px-3 py-2 border-t border-bolt-elements-borderColor space-y-2">
          <div className="flex items-center gap-2">
            <div className="flex-1 text-[11px] text-bolt-elements-textTertiary">
              A new model stays hidden from users until one test render on the real {provider} gateway passes. It prices
              from the open draft (else the active list) and is paid by the platform.
            </div>
            <select
              className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary disabled:opacity-50"
              value={testModelId}
              disabled={testBusy || testRender.stage === 'running'}
              onChange={(event) => onTestModelChange(event.target.value)}
              aria-label="Model to test-render"
            >
              <option value="">Pick a model…</option>
              {testableIds.map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </select>
            <button
              className={BUTTON}
              disabled={!testModelId || testBusy || testRender.stage === 'running'}
              onClick={() => void previewRender()}
            >
              Test render
            </button>
          </div>

          {testError && (
            <div className="text-xs px-3 py-2 rounded-md bg-red-500/10 text-red-500" role="alert">
              {testError}
            </div>
          )}

          {testRender.stage === 'confirming' && (
            <div
              role="dialog"
              aria-label="Confirm the test render"
              className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-2 text-xs"
            >
              <div className="font-medium text-bolt-elements-textPrimary">
                Test-render {testRender.preview.label} ({testRender.preview.modelId}) for ${testRender.preview.usd}? The
                platform pays; no user is charged.
              </div>
              <div className="mt-1 text-bolt-elements-textTertiary">
                Family {testRender.preview.family} · {describeRenderOptions(testRender.preview)} · the cheapest priced
                option set
              </div>
              <div className="mt-2 flex justify-end gap-2">
                <button className={BUTTON} disabled={testBusy} onClick={() => setTestRender({ stage: 'idle' })}>
                  Cancel
                </button>
                <button
                  className="text-xs px-3 py-1 rounded bg-green-500/10 text-green-600 dark:text-green-400 disabled:opacity-50"
                  disabled={testBusy}
                  onClick={() => void startRender(testRender.preview)}
                >
                  Run test render (${testRender.preview.usd})
                </button>
              </div>
            </div>
          )}

          {testRender.stage === 'running' && (
            <div className="flex items-center gap-2 text-xs text-bolt-elements-textSecondary">
              <span className="i-ph:spinner-gap animate-spin" aria-hidden="true" />
              Test render of {testRender.handle.modelId} is running (${testRender.handle.usd}) — checking every 3
              seconds.
            </div>
          )}

          {testRender.stage === 'finished' && (
            <TestRenderOutcome modelId={testRender.modelId} record={testRender.record} />
          )}
        </div>
      )}
    </div>
  );
}

/** Props of {@link AdoptedNote}. */
interface AdoptedNoteProps {
  draft: AdoptDraft;
  onDismiss: () => void;
}

/** What the admin must confirm in the draft after an Adopt (FR13, FR15). */
function AdoptedNote({ draft, onDismiss }: AdoptedNoteProps) {
  return (
    <div className="mx-3 my-2 rounded-md border border-green-500/30 bg-green-500/10 px-3 py-2 text-xs text-bolt-elements-textSecondary">
      <div className="flex items-start gap-2">
        <div className="flex-1">
          {draft.type === 'media' ? <MediaAdoptedText draft={draft} /> : <LlmAdoptedText draft={draft} />}
        </div>
        <button className={BUTTON} onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** The confirm list for an adopted media row. */
function MediaAdoptedText({ draft }: { draft: MediaAdoptDraft }) {
  const family = draft.row.catalogue?.family;

  return (
    <>
      <div className="font-medium text-bolt-elements-textPrimary">
        Added <code>{draft.suggestedId}</code> to the draft below. Confirm before you promote:
        <span className={HIDDEN_CHIP}>Hidden until tested</span>
      </div>
      <ul className="mt-1 list-disc pl-5">
        <li>the API id — a feed name is not an id, and the test render proves it;</li>
        <li>
          the wire family{' '}
          {family ? (
            <>
              <code>{family}</code>
              {draft.sibling && (
                <>
                  , copied from <code>{draft.sibling.id}</code>
                </>
              )}
            </>
          ) : (
            <>— none matched: set catalogue.family</>
          )}
          ;
        </li>
        <li>the offers and defaults;</li>
        <li>
          the prices —{' '}
          {draft.row.variants.length > 0
            ? `${draft.row.variants.length} variant prefilled from the vendor's quote`
            : 'none quoted: add the variants'}
          .
        </li>
      </ul>
      <div className="mt-1 text-bolt-elements-textTertiary">It stays hidden from users until a test render passes.</div>
    </>
  );
}

/** The confirm list for an adopted Anthropic LLM row. */
function LlmAdoptedText({ draft }: { draft: LlmAdoptDraft }) {
  return (
    <>
      <div className="font-medium text-bolt-elements-textPrimary">
        Added <code>{draft.suggestedId}</code> to the LLM rows with empty prices — enter input and output USD per
        million tokens from Anthropic&apos;s pricing page, then promote.
      </div>
      <div className="mt-1">
        Family {draft.family ?? 'none (no family claims this id)'}
        {draft.contextWindow !== null && ` · context ${formatTokens(draft.contextWindow)} tokens`}
        {draft.maxOutputTokens !== null && ` · output ${formatTokens(draft.maxOutputTokens)} tokens`}
        {draft.policy &&
          ` · family policy: ${draft.policy.cacheProfile} cache prices, caps ${formatTokens(
            draft.policy.maxTokenAllowed,
          )} / ${formatTokens(draft.policy.maxCompletionTokens)} tokens`}
      </div>
    </>
  );
}

/** Props of {@link TestRenderOutcome}. */
interface TestRenderOutcomeProps {
  modelId: string;
  record: ModelTestResult;
}

/** A finished test render: pass with a link to the file, or fail with the vendor's message. */
function TestRenderOutcome({ modelId, record }: TestRenderOutcomeProps) {
  if (record.passed) {
    return (
      <div className="text-xs px-3 py-2 rounded-md bg-green-500/10 text-green-600 dark:text-green-400">
        Test render of {modelId} passed (${record.usd}) — it is visible to users once its prices are promoted.
        {record.outputUrl && (
          <>
            {' '}
            <a className="underline" href={record.outputUrl} target="_blank" rel="noreferrer">
              Open the file
            </a>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="text-xs px-3 py-2 rounded-md bg-red-500/10 text-red-500">
      Test render of {modelId} failed — it stays hidden. {record.vendorMessage || 'The vendor gave no message.'}
    </div>
  );
}
