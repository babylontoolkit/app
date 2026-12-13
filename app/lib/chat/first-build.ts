/**
 * What a finished reply says about a project's first build (SPEC §4.4e).
 *
 * The agent's reply carries an `agentMeta` annotation that names the steps it completed. That annotation is
 * read in two situations: when the reply ends in this tab, and when a chat is opened whose build ended while
 * no tab was watching.
 */
import type { Message } from 'ai';
import {
  advanceCreationPlanTo,
  parseCreationPhasesCompleted,
  type CreationPhaseId,
  type CreationPlan,
} from '~/lib/agent/creation-plan';

interface AgentMetaAnnotation {
  type: 'agentMeta';
  value?: { creationPhasesCompleted?: unknown; generationId?: string };
}

function findAgentMeta(annotations: readonly unknown[] | undefined): AgentMetaAnnotation | undefined {
  return annotations?.find(
    (annotation): annotation is AgentMetaAnnotation =>
      typeof annotation === 'object' && annotation !== null && (annotation as { type?: unknown }).type === 'agentMeta',
  );
}

/**
 * The steps a first build completed in its one turn.
 * @returns `null` when the reply did not finish a first build.
 */
export function readCreationPhasesCompleted(annotations: readonly unknown[] | undefined): CreationPhaseId[] | null {
  return parseCreationPhasesCompleted(findAgentMeta(annotations)?.value?.creationPhasesCompleted);
}

/**
 * The server's id for the generation that wrote a reply. A repair names what it repairs by it, and a step's
 * record is joined to what that step cost by it.
 */
export function readGenerationId(annotations: readonly unknown[] | undefined): string | undefined {
  return findAgentMeta(annotations)?.value?.generationId;
}

/**
 * Bring a build plan up to date with the replies of a chat that has just been opened: a build that ended with
 * no tab open is known only from the reply it left.
 * @returns The plan with its finished steps counted, or `undefined` when the replies add nothing to it.
 */
export function catchUpCreationPlan(plan: CreationPlan, messages: readonly Message[]): CreationPlan | undefined {
  let current = plan;

  for (const { annotations, createdAt } of messages) {
    current = advanceCreationPlanTo(current, readCreationPhasesCompleted(annotations) ?? [], {
      generationId: readGenerationId(annotations) ?? '',
      at: new Date(createdAt ?? Date.now()).toISOString(),
      state: 'finished',
    });
  }

  return current.next === plan.next ? undefined : current;
}
