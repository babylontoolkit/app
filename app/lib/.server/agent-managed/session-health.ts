/**
 * Getting a chat's EXISTING session ready for a new turn (`_specs/managed-agents-engine_plan.md` D5, D6).
 *
 * Two states a stored session can be in that a plain `user.message` would trip over:
 *
 *   1. **Dead** — terminated, archived, or gone (404). Nothing can be sent to it, and the chat's id is set
 *      once (`claimManagedSession`), so without a rebind every later turn of the chat fails the same way.
 *      `inspectSession` reports it; the engine settles the old session's unbilled tail (when it is still
 *      listable), releases the id (compare-and-clear, `releaseManagedSession`) and creates a fresh one.
 *   2. **Mid-turn** — still running a detached turn, or idle at `requires_action` waiting on tool results
 *      no browser answered (the tab closed and the user typed instead of waiting for the auto-resume).
 *      The user's NEW message supersedes it: `supersedePendingTurn` sends `user.interrupt` and waits,
 *      bounded, for the session to settle. Measured live (2026-10-01): an interrupt at `requires_action`
 *      makes the API answer the pending call itself (`agent.tool_result`) and idle at `end_turn`, after
 *      which a `user.message` is accepted. If calls are STILL unanswered after the wait, each gets an
 *      error `user.custom_tool_result` — the documented way to clear a pending call.
 *
 * The old turn's usage is not settled here: the new turn's settlement reads the chat's cursor, so the
 * tail is billed once, with the next settlement, like any detached tail.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { EFFORT_LEVELS, type EffortLevel } from '~/lib/modules/llm/capabilities';
import { createScopedLogger } from '~/utils/logger';
import { awaitingToolResults, listCurrentTurnEvents, unansweredToolCalls } from './turn';

const logger = createScopedLogger('managed-session-health');

/** A custom tool as a session carries it. */
export interface SessionTool {
  name: string;

  /** The names of its arguments; undefined when the session does not report its schema. */
  argumentNames?: string[];
}

export type SessionInspection =
  | {
      kind: 'live';
      status: string;
      listCostCents: number;

      /** The model the session's agent runs — a session's model is fixed for its life. */
      model?: string;

      /**
       * The effort the session runs at (`session.agent.model.effort`) — fixed for its life like the model
       * (`_specs/effort-selector_plan.md` D3). Undefined when not reported or not a level we know.
       */
      effort?: EffortLevel;

      /**
       * The session's CUSTOM tools (`session.agent.tools`), or undefined when not reported — how a turn finds a
       * session created before a tool, or one of its arguments, existed (`_specs/managed-only_plan.md` D7).
       */
      tools?: SessionTool[];
    }
  | { kind: 'dead'; reason: 'terminated' | 'archived' | 'missing' };

/** The custom tools a retrieved session carries, or undefined when it reports no tool list. */
export function sessionTools(session: unknown): SessionTool[] | undefined {
  const tools = (session as { agent?: { tools?: unknown } } | null)?.agent?.tools;

  if (!Array.isArray(tools)) {
    return undefined;
  }

  return tools
    .filter(
      (tool): tool is { name: string; input_schema?: { properties?: object | null } } =>
        Boolean(tool) && tool.type === 'custom' && typeof tool.name === 'string',
    )
    .map(({ name, input_schema: schema }) => ({
      name,
      ...(schema ? { argumentNames: Object.keys(schema.properties ?? {}) } : {}),
    }));
}

/**
 * Whether a session has a tool as this deploy declares it. Only the argument names are compared, not the whole
 * definition: the provider may give a schema back in another form, and a difference in form alone would send the tool
 * list again on every turn, which costs the session its prompt cache.
 * @param tools - The session's tools.
 * @param current - The tool as it is declared now.
 * @param current.name - Its name.
 * @param current.input_schema - Its arguments.
 * @returns False when the tool is missing or lacks an argument. A session that reports no schema is taken as current.
 */
export function hasCurrentTool(
  tools: readonly SessionTool[] | undefined,
  current: { name: string; input_schema: { properties?: object | null } },
): boolean {
  const known = tools?.find(({ name }) => name === current.name);

  if (!known) {
    return false;
  }

  const { argumentNames } = known;

  return (
    !argumentNames || Object.keys(current.input_schema.properties ?? {}).every((name) => argumentNames.includes(name))
  );
}

/** The model a retrieved session runs (`session.agent.model.id`), or undefined when not reported. */
export function sessionModel(session: unknown): string | undefined {
  const id = (session as { agent?: { model?: { id?: unknown } } } | null)?.agent?.model?.id;

  return typeof id === 'string' && id ? id : undefined;
}

/**
 * The effort a retrieved session runs at (`session.agent.model.effort`). Measured (T1) as a bare string;
 * an object form (`{ type: 'xhigh' }` / `{ effort: 'xhigh' }`) is tolerated. Anything that is not a known
 * level is undefined — never guessed.
 */
export function sessionEffort(session: unknown): EffortLevel | undefined {
  const raw = (session as { agent?: { model?: { effort?: unknown } } } | null)?.agent?.model?.effort;
  const value =
    typeof raw === 'string'
      ? raw
      : raw && typeof raw === 'object'
        ? ((raw as { type?: unknown; effort?: unknown }).type ?? (raw as { effort?: unknown }).effort)
        : undefined;

  return typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value)
    ? (value as EffortLevel)
    : undefined;
}

const isNotFound = (error: unknown) => (error as { status?: number })?.status === 404;

/** Is the stored session usable? A 404 is "missing"; any OTHER error is thrown (not a reason to rebind). */
export async function inspectSession(client: Anthropic, sessionId: string): Promise<SessionInspection> {
  try {
    const session = await client.beta.sessions.retrieve(sessionId);

    if (session.status === 'terminated') {
      return { kind: 'dead', reason: 'terminated' };
    }

    if (session.archived_at) {
      return { kind: 'dead', reason: 'archived' };
    }

    const cents = Number(session.usage?.list_cost?.amount ?? 0);

    return {
      kind: 'live',
      status: session.status,
      listCostCents: Number.isFinite(cents) ? cents : 0,
      model: sessionModel(session),
      effort: sessionEffort(session),
      tools: sessionTools(session),
    };
  } catch (error) {
    if (isNotFound(error)) {
      return { kind: 'dead', reason: 'missing' };
    }

    throw error;
  }
}

export const SUPERSEDED_RESULT = 'Superseded: the user sent a new message.';

/** How long a superseding turn waits for the old one to stop. */
export const SUPERSEDE_WAIT_MS = 15_000;

export interface SupersedeResult {
  /** A `user.interrupt` was sent. */
  interrupted: boolean;

  /** Calls still unanswered after the wait, answered here with an error result. */
  answeredWithError: number;
}

/**
 * Make a mid-turn session ready for a new `user.message`. A session that is idle with nothing pending is
 * left alone (no interrupt). Never throws for a slow session: after `waitMs` it proceeds.
 */
export async function supersedePendingTurn(
  client: Anthropic,
  sessionId: string,
  status: string,
  options: { waitMs?: number; pollMs?: number; signal?: AbortSignal } = {},
): Promise<SupersedeResult> {
  const waitMs = options.waitMs ?? SUPERSEDE_WAIT_MS;
  const pollMs = options.pollMs ?? 500;
  const running = status === 'running' || status === 'rescheduling';

  if (!running && !awaitingToolResults(await listCurrentTurnEvents(client, sessionId, options.signal))) {
    return { interrupted: false, answeredWithError: 0 };
  }

  logger.info(`Session ${sessionId}: a new message supersedes the unfinished turn — interrupting it`);

  const interrupt = () =>
    client.beta.sessions.events.send(sessionId, { events: [{ type: 'user.interrupt' }] }, { signal: options.signal });

  /** Poll until the session is idle with nothing awaited (and our interrupt in the turn), or the deadline. */
  const settle = async (deadline: number) => {
    for (;;) {
      const events = await listCurrentTurnEvents(client, sessionId, options.signal);
      const session = await client.beta.sessions.retrieve(sessionId);

      if (
        session.status === 'idle' &&
        events.some((e) => e.type === 'user.interrupt') &&
        !awaitingToolResults(events)
      ) {
        return { events, settled: true };
      }

      if (Date.now() >= deadline || options.signal?.aborted) {
        logger.warn(`Session ${sessionId}: still ${session.status} after the interrupt — continuing`);
        return { events, settled: false };
      }

      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  };

  await interrupt();

  const first = await settle(Date.now() + waitMs);

  if (!awaitingToolResults(first.events)) {
    return { interrupted: true, answeredWithError: 0 };
  }

  /*
   * The API did not resolve the pending calls itself: answer each with an error — the documented way to
   * clear a pending call — then interrupt again so the agent does not start a new round on those errors.
   */
  const stillPending = unansweredToolCalls(first.events);

  await client.beta.sessions.events.send(
    sessionId,
    {
      events: stillPending.map((call) => ({
        type: 'user.custom_tool_result' as const,
        custom_tool_use_id: call.id,
        content: [{ type: 'text' as const, text: SUPERSEDED_RESULT }],
        is_error: true,
      })),
    },
    { signal: options.signal },
  );
  await interrupt();
  await settle(Date.now() + waitMs);

  return { interrupted: true, answeredWithError: stillPending.length };
}
