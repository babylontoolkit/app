/**
 * What a finished turn was charged, read back (local-project-creator T2). READ ONLY: it settles, claims and
 * refunds nothing; the turn's own settlement, its tail and the billing sweep do that.
 *
 * A turn's bill can be spread over several `generations` rows: the request's own row, and the settlement of what
 * the session used after that request detached (its `_tail`, or the sweep's row when the process died first). The
 * user's LEDGER finds them: it is indexed by user, and every charge names its generation.
 *
 * A bill that is not final is reported as not known, never guessed.
 */
import type { GenerationUsage } from '~/lib/.server/agent/step-usage';
import type { AgentSettlement } from '~/lib/.server/agent/proxy';
import { getGenerationStore, type GenerationRecord } from '~/lib/.server/billing/generations';
import { isManagedTurnInFlight } from '~/lib/.server/billing/in-flight';
import { getLedger, type LedgerEntry } from '~/lib/.server/billing/ledger';
import { projectCreateNote } from '~/lib/.server/billing/project-create-service';
import { sumProjectSpend } from '~/lib/.server/billing/project-spend';
import { createScopedLogger } from '~/utils/logger';
import { hasUnsettledTokens, parseCostCursor, type TierTokens } from './session-cost';
import { getManagedSettledAt } from './sessions';
import { CARRIED_USAGE_ID_SUFFIX, DETACHED_TAIL_ID_SUFFIX } from './settle';
import { sweepIdPrefix } from './sweep';
import { emptyUsage } from './usage';

const logger = createScopedLogger('managed-turn-billing');

/** How many of the user's newest ledger rows are searched for the turn's charges. */
const RECENT_LEDGER_ROWS = 500;

/** Which turn to read the bill of. */
export interface TurnBillingInput {
  /** The project's owner — the ledger the turn was charged to. */
  userId: string;
  projectId: string;
  chatId: string;
  sessionId: string;

  /** When the turn began (ISO time); charges before it belong to earlier turns. */
  turnStartedAt?: string;

  /** The user pressed Stop: the live reply shows the stopped request's own charge, without its tail. */
  wasStopped: boolean;

  /** Everything the session has used so far. */
  sessionTokens: TierTokens;
  context?: unknown;
}

/** A turn's final cost. */
export interface TurnBill {
  usage: GenerationUsage;
  settlement: AgentSettlement | null;

  /** The newest ledger row of the turn; null when it was charged nothing. */
  lastEntry: LedgerEntry | null;
}

/** What is on record about a turn's generation and its cost. */
export interface TurnBilling {
  /** The row of the turn's latest request; null when none can be found. */
  generation: GenerationRecord | null;

  /** Null while the bill is not final or cannot be read. */
  bill: TurnBill | null;
}

/** The turn's rows, as far as the stores know them. */
interface TurnRows {
  generation: GenerationRecord | null;

  /** Settlements of what the session used after the request detached. */
  followUps: GenerationRecord[];
}

const createdAtOf = (row: GenerationRecord): string => row.createdAt ?? '';

/** The id of the request a carried-over charge or a detached tail belongs to; any other id is its own. */
function requestIdOf(generationId: string): string {
  const suffix = [CARRIED_USAGE_ID_SUFFIX, DETACHED_TAIL_ID_SUFFIX].find((ending) => generationId.endsWith(ending));

  return suffix ? generationId.slice(0, -suffix.length) : generationId;
}

/**
 * Find the turn's `generations` rows.
 * @param input - The turn.
 * @param entries - The user's recent ledger rows.
 * @returns The request's row and the settlements that followed it.
 */
async function findTurnRows(input: TurnBillingInput, entries: LedgerEntry[]): Promise<TurnRows> {
  const turnStart = Date.parse(input.turnStartedAt ?? '') || 0;
  const chargedIds = entries
    .filter((entry) => Date.parse(entry.createdAt) >= turnStart)
    .map((entry) => entry.generationId)
    .filter((id): id is string => Boolean(id));
  const store = getGenerationStore(input.context);
  const [running, charged] = await Promise.all([
    store.listRunning({ chatIds: [input.chatId], engines: ['managed'] }),
    store.listByIds([...new Set(chargedIds.flatMap((id) => [id, requestIdOf(id)]))]),
  ]);
  const rows = [...running, ...charged]
    .filter((row) => row.chatId === input.chatId)
    .sort((left, right) => createdAtOf(right).localeCompare(createdAtOf(left)));

  /* Only a request opens its row with the session it runs on, so this is never a tail or a media render. */
  const generation = rows.find((row) => row.managedSessionId === input.sessionId) ?? null;
  const followUps = rows.filter((row) => {
    const isTail = row.id === `${generation?.id}${DETACHED_TAIL_ID_SUFFIX}`;
    const isSwept =
      row.id.startsWith(sweepIdPrefix(input.chatId)) && (!generation || createdAtOf(row) >= createdAtOf(generation));

    return isTail || isSwept;
  });

  return { generation, followUps };
}

/**
 * Is everything the session used on the books, with nothing still settling?
 * @param input - The turn.
 * @param generation - The turn's request row, when one was found.
 * @returns True when the figures can no longer change.
 */
async function isBillFinal(input: TurnBillingInput, generation: GenerationRecord | null): Promise<boolean> {
  if (generation?.status === 'running' || isManagedTurnInFlight(input.chatId)) {
    return false;
  }

  const cursor = parseCostCursor(await getManagedSettledAt(input.projectId, input.chatId, input.context));

  return !cursor?.pending?.length && !hasUnsettledTokens(input.sessionTokens, cursor);
}

/** The rows' usage, added up. */
function addUsage(rows: GenerationRecord[]): GenerationUsage {
  return rows.reduce<GenerationUsage>(
    (sum, row) => ({
      promptTokens: sum.promptTokens + row.promptTokens,
      completionTokens: sum.completionTokens + row.completionTokens,
      totalTokens: sum.totalTokens + row.totalTokens,
      cacheReadTokens: sum.cacheReadTokens + row.cacheReadTokens,
      cacheCreationTokens: sum.cacheCreationTokens + row.cacheCreationTokens,
    }),
    emptyUsage(),
  );
}

/**
 * Read what a finished turn was charged. Never throws: a bill that cannot be read is an unknown one, and the
 * reply it decorates is still worth showing.
 * @param input - The turn.
 * @returns The turn's generation and its bill, each null when not known.
 */
export async function readTurnBilling(input: TurnBillingInput): Promise<TurnBilling> {
  try {
    const entries = await getLedger(input.context).list(input.userId, RECENT_LEDGER_ROWS);
    const { generation, followUps } = await findTurnRows(input, entries);
    const requestRows = generation ? [generation] : [];
    const billedRows = input.wasStopped ? requestRows : [...requestRows, ...followUps];

    if (billedRows.length === 0 || !(await isBillFinal(input, generation))) {
      return { generation, bill: null };
    }

    const billedIds = new Set(billedRows.map((row) => row.id));

    /* Newest first, so this is the balance the turn left behind. */
    const lastEntry = entries.find((entry) => entry.generationId && billedIds.has(entry.generationId)) ?? null;

    return {
      generation,
      bill: {
        usage: addUsage(billedRows),
        settlement: lastEntry && {
          creditsCharged: billedRows.reduce((sum, row) => sum + (row.creditsCharged ?? 0), 0),
          balanceAfter: lastEntry.balanceAfter,
          savings: null,
        },
        lastEntry,
      },
    };
  } catch (error) {
    logger.warn(`Chat ${input.chatId}: could not read what its last turn cost: ${(error as Error)?.message}`);

    return { generation: null, bill: null };
  }
}

/**
 * What creating the project had cost when a finished first build was billed. It counts only up to that charge, so
 * the figure does not move when the user spends more later. Never throws.
 * @param input - The turn that finished the build.
 * @param lastEntry - The turn's newest ledger row.
 * @returns The credits, or null when they cannot be read.
 */
export async function readCreationCredits(
  input: Pick<TurnBillingInput, 'userId' | 'projectId' | 'context'>,
  lastEntry: LedgerEntry,
): Promise<number | null> {
  try {
    const ledger = getLedger(input.context);
    const [recent, createFee] = await Promise.all([
      ledger.list(input.userId, RECENT_LEDGER_ROWS),
      ledger.listByNote(input.userId, projectCreateNote(input.projectId)),
    ]);
    const upToTheBuild = recent.slice(recent.findIndex((entry) => entry.id === lastEntry.id));
    const entries = [...new Map([...upToTheBuild, ...createFee].map((entry) => [entry.id, entry])).values()];
    const generationIds = entries.map((entry) => entry.generationId).filter((id): id is string => Boolean(id));
    const generations = await getGenerationStore(input.context).listByIds([...new Set(generationIds)]);
    const projectGenerations = generations.filter((row) => row.projectId === input.projectId);

    return sumProjectSpend({
      entries,
      projectId: input.projectId,
      projectGenerationIds: new Set(projectGenerations.map((row) => row.id)),
    });
  } catch (error) {
    logger.warn(`Project ${input.projectId}: could not total its creation: ${(error as Error)?.message}`);

    return null;
  }
}
