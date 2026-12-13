/**
 * The reply a user missed (local-project-creator T2).
 *
 * Chats live on the user's computer, so a turn that finishes with the tab closed leaves its reply in ONE place:
 * the chat's Anthropic session. This reads the session's last turn and builds the message the live turn would
 * have left, with the live turn's own parts: the event reducer, `managedOutcomeFacts`, `buildTurnAnnotations`
 * and `buildManagedReply`.
 *
 * ## It only reads
 *
 * Nothing is sent to the session, and no row, ledger entry, cursor or stored file is written, so asking twice
 * gives the same answer. A bill still being settled is reported as not known (`usageKnown: false`), and the
 * reply's words are returned all the same.
 *
 * ## "No reply" is a statement, not a fallback
 *
 * `none` means we asked and there is nothing. When we could not ask (Anthropic unreachable, rate limited, our key
 * refused) this throws a retryable 503, so a network blip never reads as "the agent said nothing".
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { JSONValue } from 'ai';
import { buildTurnAnnotations } from '~/lib/.server/agent/turn-annotations';
import { completeTodosOnDone, summarizeWorkspace } from '~/lib/.server/agent/workspace-tools';
import { getModelTiers } from '~/lib/.server/billing/rates';
import { createScopedLogger } from '~/utils/logger';
import { getManagedClient, getManagedEngineConfig, resolveAgentEngine } from './config';
import { isPendingTurn, sessionFor } from './control';
import { managedOutcomeFacts } from './engine';
import type { SessionEventLike } from './events';
import { buildManagedReply, describeManagedGeneration } from './managed-reply';
import type { ManagedReplyResponse, RecoveredReplyMessage } from './reply-types';
import { tokensOf, type ApiUsageLike } from './session-cost';
import { sessionEffort, sessionModel } from './session-health';
import { listCurrentTurnEvents } from './turn';
import { readCreationCredits, readTurnBilling, type TurnBilling } from './turn-billing';
import { replayTurn, type ReplayedTurn } from './turn-replay';
import { emptyUsage } from './usage';

const logger = createScopedLogger('managed-reply-recovery');

/** HTTP statuses that mean the session no longer exists. */
const GONE_STATUSES: readonly number[] = [404, 410];

/** The session could not be asked right now, which says nothing about the reply: the caller should try again. */
export class ManagedReplyUnavailableError extends Error {
  readonly statusCode = 503;
  readonly isRetryable = true;

  constructor(message: string) {
    super(message);
    this.name = 'ManagedReplyUnavailableError';
  }
}

/** Whose reply to recover. Ownership of the project is already proven by the route. */
export interface RecoverReplyInput {
  projectId: string;

  /** The project's owner. */
  userId: string;

  /** The chat id from the request, untrusted. */
  chatId: unknown;
  context?: unknown;
}

/** The session as Anthropic reports it, with its current turn's events. */
interface SessionReading {
  session: Awaited<ReturnType<Anthropic['beta']['sessions']['retrieve']>>;

  /** Oldest first; empty while the session is running, when nothing needs them. */
  events: SessionEventLike[];
}

/**
 * Read the session and its current turn.
 * @param client - The Managed Agents client.
 * @param sessionId - The chat's session.
 * @returns The reading, or null when the session no longer exists.
 * @throws ManagedReplyUnavailableError when Anthropic cannot be asked right now.
 */
async function readSession(client: Anthropic, sessionId: string): Promise<SessionReading | null> {
  try {
    const session = await client.beta.sessions.retrieve(sessionId);

    if (isPendingTurn(session.status, [])) {
      return { session, events: [] };
    }

    return { session, events: await listCurrentTurnEvents(client, sessionId) };
  } catch (error) {
    if (GONE_STATUSES.includes((error as { status?: number })?.status ?? 0)) {
      return null;
    }

    throw new ManagedReplyUnavailableError(`Session ${sessionId} could not be read: ${(error as Error)?.message}`);
  }
}

/**
 * Build the reply's message from the replayed turn and its bill.
 * @param input - Whose reply it is.
 * @param session - The session, for what its row does not say.
 * @param turn - The replayed turn.
 * @param end - How the turn ended.
 * @param billing - What is on record about its cost.
 * @returns The message, without its cost annotations while the bill is not known.
 */
async function buildRecoveredMessage(
  input: RecoverReplyInput,
  session: SessionReading['session'],
  turn: ReplayedTurn,
  end: NonNullable<ReplayedTurn['end']>,
  billing: TurnBilling,
): Promise<RecoveredReplyMessage> {
  const { generation, bill } = billing;
  const outcome = managedOutcomeFacts({
    end,
    isFirstBuildTurn: turn.buildPhases.length > 0,
    overlay: turn.overlay,
    lastCheck: turn.state.lastCheck,
  });
  const completedPhases = end === 'end_turn' && turn.buildPhases.length > 0 ? turn.buildPhases : undefined;

  if (end === 'end_turn') {
    /* A finished, verified turn leaves no unchecked items, as on the live turn. */
    completeTodosOnDone(turn.state, outcome.lastCheckOk !== false, () => undefined);
  }

  const standardModel = getManagedEngineConfig(input.context).model;
  const model = generation?.model ?? sessionModel(session) ?? standardModel;

  /* The row records the model that ran, not the rung: each rung runs its own, and the first match is the cheapest. */
  const tier = getModelTiers(standardModel, input.context).find((rung) => rung.model === model)?.id ?? 'standard';
  const annotations = buildTurnAnnotations(
    describeManagedGeneration({
      generationId: generation?.id ?? '',
      promptVersionId: generation?.promptVersionId ?? null,
      model,
      effort: generation?.effort ?? sessionEffort(session),
      tier,
      tierReason: tier === 'standard' ? 'standard_requested' : 'sufficient_credits',
    }),
    {
      usage: bill?.usage ?? emptyUsage(),
      outcome,
      workspaceSummary: summarizeWorkspace(turn.overlay, turn.state),
      settlement: bill?.settlement ?? null,
      creationPhasesCompleted: completedPhases,
      creationCredits:
        completedPhases && bill?.lastEntry ? await readCreationCredits(input, bill.lastEntry) : undefined,
    },
  );
  const reply = buildManagedReply({
    turnId: turn.turnId,
    narration: turn.narration,
    isPlanTurn: turn.isPlanTurn,
    annotations: {
      ...annotations,
      usage: bill ? annotations.usage : null,
      credits: bill ? annotations.credits : null,
    },
  });

  /* Plain data by construction: the annotations are what the live route writes onto its JSON stream. */
  return { ...reply, annotations: reply.annotations as JSONValue[] };
}

/**
 * The last reply of a chat, rebuilt from its Anthropic session. Writes nothing and charges nothing.
 * @param input - The owned project and the chat.
 * @returns `running` while the turn is under way, `reply` with its message, or `none`.
 * @throws NotFoundError for a malformed chat id or another project's chat.
 * @throws ManagedReplyUnavailableError when the session cannot be read right now; the caller should retry.
 */
export async function recoverManagedReply(input: RecoverReplyInput): Promise<ManagedReplyResponse> {
  const { projectId, userId, context } = input;
  const sessionId = await sessionFor(projectId, input.chatId, context);

  if (!sessionId || resolveAgentEngine(context) !== 'managed') {
    return { status: 'none' };
  }

  const reading = await readSession(getManagedClient(context), sessionId);

  if (!reading) {
    logger.info(`Session ${sessionId} no longer exists — there is no reply to recover`);
    return { status: 'none' };
  }

  const { session, events } = reading;

  if (isPendingTurn(session.status, events)) {
    return { status: 'running' };
  }

  const turn = await replayTurn(events, userId);

  if (!turn) {
    return { status: 'none' };
  }

  /* A terminated session may stop without saying so in its events; the live turn fails there too. */
  const end = turn.end ?? (session.status === 'terminated' ? 'failed' : null);

  if (!end) {
    throw new ManagedReplyUnavailableError(`Session ${sessionId} is idle but its last turn has no end yet`);
  }

  /* A turn that said nothing has no reply: the live transcript stores none either (a blank bubble). */
  if (!turn.narration.trim()) {
    return { status: 'none' };
  }

  const billing = await readTurnBilling({
    userId,
    projectId,
    chatId: input.chatId as string,
    sessionId,
    turnStartedAt: turn.startedAt,
    wasStopped: end === 'detached',
    sessionTokens: tokensOf(session.usage as ApiUsageLike | null | undefined),
    context,
  });

  return {
    status: 'reply',
    message: await buildRecoveredMessage(input, session, turn, end, billing),
    usageKnown: billing.bill !== null,
  };
}
