/**
 * Rung models — the Admin control that picks the Standard, Premium and Platinum models (OQ1,
 * `data-driven-media-model-catalogue` T12).
 *
 * It edits the `rungs` field of the ANTHROPIC price-list draft the Marketplace prices section already
 * holds as JSON text, so a choice ships the same way as a price: promote, versioned, rollbackable. A rung
 * set here wins over its env var (`LLM_MODEL` / `PREMIUM_MODEL` / `PLATINUM_MODEL`) with no redeploy;
 * "Use environment default" removes the key and returns the rung to the env var. The route validates
 * the promotion — a rung naming a model this list does not price is refused there, naming the rung.
 *
 * A settings view: state changes on events only, nothing runs per frame. Client-safe — it declares its
 * own types rather than importing server modules.
 */
import { useMemo } from 'react';

/** The three rungs, in ladder order — mirrors `MODEL_TIER_IDS` on the server. */
const RUNG_IDS = ['standard', 'premium', 'platinum'] as const;

/** One rung of the model ladder. */
export type RungId = (typeof RUNG_IDS)[number];

/** The user-facing rung names — mirrors the server's tier labels. */
const RUNG_LABEL: Record<RungId, string> = { standard: 'Standard', premium: 'Premium', platinum: 'Platinum' };

/** The env var each rung falls back to, shown when the route sends no defaults. */
const RUNG_ENV_KEY: Record<RungId, string> = {
  standard: 'LLM_MODEL',
  premium: 'PREMIUM_MODEL',
  platinum: 'PLATINUM_MODEL',
};

/** Anthropic serves Claude only, so only these rows can run a rung. */
const CLAUDE_PREFIX = 'claude-';

/** The select value meaning "no Admin choice — use the env var". */
const USE_ENVIRONMENT = '';

/** Indentation of the draft JSON — matches how the section serialises the list it starts editing from. */
const DRAFT_INDENT = 2;

/** What a rung falls back to when its Admin choice is cleared — the server's `rungEnvironmentDefaults`. */
export interface RungEnvironmentDefault {
  envKey: string;
  model: string;

  /** False when the env var is unset and the in-code default applies. */
  fromEnv: boolean;
}

/** Admin-chosen rung models — the price list's `rungs` field. */
export type RungModels = Partial<Record<RungId, string>>;

export interface RungModelsCardProps {
  /** The Anthropic draft being edited, as JSON text (MarketPricesSection's `draft`). */
  draft: string;

  /** Receives the draft with its `rungs` field updated, re-serialised as JSON text. */
  onDraftChange: (nextDraft: string) => void;

  /** The PROMOTED list's `rungs` — what billing uses right now. Absent = no Admin rung is live. */
  activeRungs?: RungModels;

  /** From the route (`rungEnvironmentDefaults(context)`); absent = only the env var names are shown. */
  environmentDefaults?: Partial<Record<RungId, RungEnvironmentDefault>>;

  /** Disables the selects while the section is busy. */
  disabled?: boolean;
}

/** The parts of a draft this card reads, once it parses as a list. */
interface DraftList {
  list: Record<string, unknown>;
  pricedClaudeModels: string[];
  rungs: RungModels;
}

/**
 * Parses the draft text into the list plus the parts this card needs.
 *
 * @param draft - The JSON text of the draft.
 * @returns The parsed list, its priced claude-* ids (sorted) and its rungs; null when it is not a list.
 */
function parseDraft(draft: string): DraftList | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(draft);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || !isRecord(parsed.llm)) {
    return null;
  }

  const pricedClaudeModels = Object.keys(parsed.llm)
    .filter((modelId) => modelId.startsWith(CLAUDE_PREFIX))
    .sort();
  const rungs: RungModels = {};

  if (isRecord(parsed.rungs)) {
    for (const rungId of RUNG_IDS) {
      const model = parsed.rungs[rungId];

      if (typeof model === 'string') {
        rungs[rungId] = model;
      }
    }
  }

  return { list: parsed, pricedClaudeModels, rungs };
}

/**
 * True for a plain object (not null, not an array).
 *
 * @param value - Any parsed JSON value.
 * @returns Whether it can be read as a keyed object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The draft text with one rung set or cleared. Clearing removes the key, and an empty `rungs` is
 * removed too, so a list with no Admin rungs looks exactly like one promoted before rungs existed.
 *
 * @param parsed - The parsed draft.
 * @param rungId - The rung being changed.
 * @param model - The chosen model, or `USE_ENVIRONMENT` to clear it.
 * @returns The new draft JSON text.
 */
function draftWithRung(parsed: DraftList, rungId: RungId, model: string): string {
  const nextRungs: RungModels = { ...parsed.rungs };

  if (model === USE_ENVIRONMENT) {
    delete nextRungs[rungId];
  } else {
    nextRungs[rungId] = model;
  }

  const { rungs: _previousRungs, ...listWithoutRungs } = parsed.list;
  const nextList = Object.keys(nextRungs).length > 0 ? { ...listWithoutRungs, rungs: nextRungs } : listWithoutRungs;

  return JSON.stringify(nextList, null, DRAFT_INDENT);
}

/**
 * Describes what a rung runs for a given Admin choice, e.g. "claude-opus-9 (set here)" or
 * "claude-opus-5 (from PREMIUM_MODEL)".
 *
 * @param rungId - The rung.
 * @param adminModel - The Admin choice, if any.
 * @param fallback - The env default the route reported, if any.
 * @returns One short phrase.
 */
function describeEffectiveModel(
  rungId: RungId,
  adminModel: string | undefined,
  fallback: RungEnvironmentDefault | undefined,
): string {
  if (adminModel) {
    return `${adminModel} (set here)`;
  }

  if (!fallback) {
    return `from ${RUNG_ENV_KEY[rungId]}`;
  }

  return fallback.fromEnv ? `${fallback.model} (from ${fallback.envKey})` : `${fallback.model} (built-in default)`;
}

/**
 * The label of the "no Admin choice" option, naming the model it falls back to when known.
 *
 * @param rungId - The rung.
 * @param fallback - The env default the route reported, if any.
 * @returns E.g. "Use environment default (claude-opus-5)".
 */
function environmentOptionLabel(rungId: RungId, fallback: RungEnvironmentDefault | undefined): string {
  return `Use environment default (${fallback?.model ?? RUNG_ENV_KEY[rungId]})`;
}

/**
 * The rung selector for the Anthropic price list: one select per rung, listing the draft's priced
 * Claude models plus "Use environment default", with the model in effect now and after promotion.
 *
 * @example
 * <RungModelsCard
 *   draft={draft}
 *   onDraftChange={setDraft}
 *   activeRungs={active.list.rungs}
 *   environmentDefaults={state.rungEnvironmentDefaults}
 *   disabled={busy}
 * />
 */
export function RungModelsCard({
  draft,
  onDraftChange,
  activeRungs,
  environmentDefaults,
  disabled = false,
}: RungModelsCardProps) {
  const parsed = useMemo(() => parseDraft(draft), [draft]);

  if (!parsed) {
    return (
      <div className="mt-2 rounded-md border border-bolt-elements-borderColor px-3 py-2 text-xs text-bolt-elements-textTertiary">
        Rung models: fix the draft JSON to choose the Standard, Premium and Platinum models.
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-md border border-bolt-elements-borderColor px-3 py-2 text-xs">
      <div className="font-medium text-bolt-elements-textPrimary">Rung models</div>
      <div className="mt-0.5 text-[11px] text-bolt-elements-textTertiary">
        A model chosen here wins over its environment variable once this list is promoted — no redeploy. Only models
        this list prices can be chosen.
      </div>
      <div className="mt-2 space-y-2">
        {RUNG_IDS.map((rungId) => {
          const draftModel = parsed.rungs[rungId];
          const fallback = environmentDefaults?.[rungId];
          const isUnpriced = draftModel !== undefined && !parsed.pricedClaudeModels.includes(draftModel);
          const effectiveNow = describeEffectiveModel(rungId, activeRungs?.[rungId], fallback);
          const effectiveAfter = describeEffectiveModel(rungId, draftModel, fallback);

          return (
            <div key={rungId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <label className="w-20 text-bolt-elements-textSecondary" htmlFor={`rung-model-${rungId}`}>
                {RUNG_LABEL[rungId]}
              </label>
              <select
                id={`rung-model-${rungId}`}
                className="text-xs px-2 py-1 rounded bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary disabled:opacity-50"
                disabled={disabled}
                value={draftModel ?? USE_ENVIRONMENT}
                onChange={(event) => onDraftChange(draftWithRung(parsed, rungId, event.target.value))}
              >
                <option value={USE_ENVIRONMENT}>{environmentOptionLabel(rungId, fallback)}</option>
                {parsed.pricedClaudeModels.map((modelId) => (
                  <option key={modelId} value={modelId}>
                    {modelId}
                  </option>
                ))}
                {isUnpriced && <option value={draftModel}>{draftModel} — not priced, promotion will be refused</option>}
              </select>
              <span className="text-[11px] text-bolt-elements-textTertiary">
                In effect: {effectiveNow}
                {effectiveAfter !== effectiveNow && <> · after promotion: {effectiveAfter}</>}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-2 text-[11px] text-bolt-elements-textTertiary">
        Every rung's new agent, Standard included, is provisioned on its first turn after promotion — no Provision,
        Synchronize or redeploy needed.
      </div>
    </div>
  );
}
