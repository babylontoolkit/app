/**
 * What `GET /api/agent/managed/reply` answers (local-project-creator T2).
 *
 * Types only, with no runtime code and no server import, so the browser can `import type` them:
 *
 *   import type { ManagedReplyResponse } from '~/lib/.server/agent-managed/reply-types';
 */
import type { JSONValue } from 'ai';

/** The chat's last reply, rebuilt: the message the live turn would have left in the conversation. */
export interface RecoveredReplyMessage {
  /** `managed-<turn id>` — the id the live stream gives the same reply, so the two can never be added twice. */
  id: string;
  role: 'assistant';

  /** What the agent said. Never a file body: those travel in tool calls, which are not part of a reply. */
  content: string;

  /** The live turn's annotations. `usage` and `credits` are absent while `usageKnown` is false. */
  annotations: JSONValue[];
}

/** The turn ended and said something. */
export interface RecoveredReply {
  status: 'reply';
  message: RecoveredReplyMessage;

  /** False while the turn's bill is not final (or cannot be read): the message then carries no cost. */
  usageKnown: boolean;
}

/**
 * The answer of the reply route. A failure to ask is an HTTP error (`isRetryable`), never one of these.
 *
 *  - `running` — the turn is still under way; the resume path takes over.
 *  - `reply` — the turn ended and said something.
 *  - `none` — nothing to recover: no session, a session that no longer exists, or a turn that said nothing.
 */
export type ManagedReplyResponse = { status: 'running' } | RecoveredReply | { status: 'none' };
