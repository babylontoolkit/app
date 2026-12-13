/**
 * How a managed turn's reply is put together — ONE builder for both writers (local-project-creator T2).
 *
 * The engine builds the reply as a turn ends; `reply-recovery.ts` builds the same reply later, from the session's
 * events, for a user who was not there. Both go through here, so a recovered reply cannot drift from a live one.
 * Pure.
 */
import type { AnnotatedGeneration, TurnAnnotations } from '~/lib/.server/agent/turn-annotations';
import { MANAGED_ASSISTANT_ID_PREFIX } from '~/lib/chat/managed-turn';
import { NO_REPLAY, PLAN_MODE } from '~/types/message-marks';

/** A reply as the browser receives it and writes it into the project's chat file. */
export interface StoredMessage {
  id: string;
  role: string;
  content: string;
  annotations?: unknown[];
}

/**
 * The id of a managed turn's reply. It comes from the session's `user.message` event, so a request that was
 * cut off and the one that finishes the turn name the same message.
 * @param turnId - The event id of the turn's user message.
 */
export function managedAssistantId(turnId: string): string {
  return `${MANAGED_ASSISTANT_ID_PREFIX}${turnId}`;
}

/** What differs between two managed generations, as the annotations describe them. */
export interface ManagedGenerationIdentity
  extends Pick<AnnotatedGeneration, 'generationId' | 'model' | 'effort' | 'tier' | 'tierReason' | 'notice'> {
  /** The prompt version the turn ran on; null when none was active. */
  promptVersionId: string | null;
}

/**
 * A managed generation as `buildTurnAnnotations` reads it: its identity plus what is the same for every one.
 * @param identity - The generation's own facts.
 * @returns The described generation.
 */
export function describeManagedGeneration(identity: ManagedGenerationIdentity): AnnotatedGeneration {
  return {
    engine: 'managed',
    generationId: identity.generationId,
    promptVersionId: identity.promptVersionId ?? '',
    model: identity.model,
    provider: 'Anthropic',

    /* The effort the session runs at — shown in `/context` and recorded on the row (D9). */
    effort: identity.effort,

    /* One provisioned agent per rung (D10, §4.6.1a): the rung that RAN and why. */
    tier: identity.tier,
    tierReason: identity.tierReason,
    notice: identity.notice,
    blocksLoaded: [],

    /* The session holds the history on Anthropic's side; nothing is re-sent, so there is nothing to meter. */
    historyStats: { messages: 0, chars: 0, attachments: 0, attachmentTokens: 0, maxTurns: 0 },
    toolContext: { loaded: new Set<string>(), offerLoadSkill: false },
  };
}

/** A finished turn, ready to become a message. */
export interface ManagedReplyInput {
  /** The session's `user.message` event id — it names the turn across requests. */
  turnId: string;

  /** Everything the agent said. */
  narration: string;

  /** A Plan turn's reply is shown, never run, and keeps its "Build this plan" button. */
  isPlanTurn: boolean;

  /** From `buildTurnAnnotations`; `usage` and `credits` are null when the turn's bill is not known. */
  annotations: Omit<TurnAnnotations, 'usage' | 'credits'> & {
    usage: TurnAnnotations['usage'] | null;
    credits: TurnAnnotations['credits'] | null;
  };
}

/**
 * The turn's reply as the conversation keeps it, its annotations in the order the live stream writes them.
 * @param input - The finished turn.
 * @returns The assistant message.
 */
export function buildManagedReply(input: ManagedReplyInput): StoredMessage & { role: 'assistant' } {
  const { usage, agentMeta, agentWorkspace, credits } = input.annotations;

  return {
    id: managedAssistantId(input.turnId),
    role: 'assistant',
    content: input.narration,
    annotations: [
      /* A Plan turn's marks, in the route's order, so its follow-up button survives a reload (D3). */
      ...(input.isPlanTurn ? [PLAN_MODE, NO_REPLAY] : []),
      ...[usage, agentMeta, agentWorkspace, credits].filter((annotation) => annotation !== null),
    ],
  };
}
