/**
 * The reply a chat missed while its tab was closed (SPEC §4.5.4d, local-project-creator T2 and T4).
 *
 * A turn keeps running after its tab closes, and our servers keep no conversation. So when a chat opens and
 * its last message has no finished reply, we ask once: the turn may have ended and said something, may
 * still be running (the resume path takes over), or may have nothing to give back.
 *
 * 🔴 An error is never "no reply". It is tried again and then shown, because the user paid for that answer.
 */
import type { Message } from 'ai';
import { MANAGED_ASSISTANT_ID_PREFIX } from '~/lib/chat/managed-turn';
import type { ManagedReplyResponse, RecoveredReplyMessage } from '~/lib/.server/agent-managed/reply-types';
import { markAsTranscript } from './transcript';

/** Waits between the tries. One more try than there are waits. */
const RETRY_WAITS_MS = [1_000, 3_000];

/** One try may not hold a project's opening for longer than this. */
const REQUEST_TIMEOUT_MS = 8_000;

const ASK_FAILED_MESSAGE =
  'We could not check whether your last message was answered while this tab was closed. Reload the page to check again.';

/**
 * What opening a chat found out about its last reply. `nothing`: every message has its reply, or there is none
 * to fetch. `running`: the turn has not ended, so it has to be resumed.
 */
export type MissedReply =
  | { status: 'nothing' }
  | { status: 'running' }
  | { status: 'recovered'; messages: Message[]; reply: Message }
  | { status: 'failed'; message: string };

export interface MissedReplyRequest {
  projectId: string;
  chatId: string;
  messages: Message[];
  fetchReply?: typeof fetch;
  wait?: (delayMs: number) => Promise<void>;
}

/** A finished reply always ends with what it cost; one that was cut off, or is not billed yet, does not. */
function isFinishedReply(message: Message): boolean {
  return (message.annotations ?? []).some(
    (annotation) =>
      typeof annotation === 'object' && annotation !== null && (annotation as { type?: unknown }).type === 'credits',
  );
}

/**
 * Might this conversation be missing (part of) its last reply? Yes when the user spoke last, and when the
 * last message is an agent reply that never finished.
 */
export function mayHaveMissedReply(messages: readonly Message[]): boolean {
  const last = messages.at(-1);

  if (!last) {
    return false;
  }

  if (last.role === 'user') {
    return true;
  }

  return last.role === 'assistant' && last.id.startsWith(MANAGED_ASSISTANT_ID_PREFIX) && !isFinishedReply(last);
}

/**
 * Put a recovered reply in its place, once. Matched by id: the part that was saved before the tab closed is
 * replaced, never added to.
 * @returns The same array when the reply does not belong at the end of this conversation.
 */
export function withRecoveredReply(messages: Message[], recovered: RecoveredReplyMessage): Message[] {
  const [reply] = markAsTranscript([recovered as Message]);

  if (messages.some((message) => message.id === reply.id)) {
    return messages.map((message) => (message.id === reply.id ? reply : message));
  }

  // The server returns the session's last turn. Only a question still waiting for an answer can own it.
  return messages.at(-1)?.role === 'user' ? [...messages, reply] : messages;
}

type AskResult = ManagedReplyResponse | { status: 'failed'; canRetry: boolean };

async function askOnce(request: MissedReplyRequest): Promise<AskResult> {
  const { projectId, chatId, fetchReply = fetch } = request;
  const query = new URLSearchParams({ projectId, chatId });

  try {
    const response = await fetchReply(`/api/agent/managed/reply?${query}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.ok) {
      return (await response.json()) as ManagedReplyResponse;
    }

    const problem = (await response.json().catch(() => ({}))) as { isRetryable?: boolean };

    return { status: 'failed', canRetry: problem.isRetryable === true };
  } catch {
    // Offline, or no answer in time: the next try may do better.
    return { status: 'failed', canRetry: true };
  }
}

const waitFor = (delayMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, delayMs));

async function askWithRetries(request: MissedReplyRequest): Promise<AskResult> {
  const { wait = waitFor } = request;
  let answer = await askOnce(request);

  for (const delayMs of RETRY_WAITS_MS) {
    if (answer.status !== 'failed' || !answer.canRetry) {
      return answer;
    }

    await wait(delayMs);
    answer = await askOnce(request);
  }

  return answer;
}

/** Fetch the reply this conversation is missing, if it is missing one. Never throws. */
export async function recoverMissedReply(request: MissedReplyRequest): Promise<MissedReply> {
  const { messages } = request;

  if (!mayHaveMissedReply(messages)) {
    return { status: 'nothing' };
  }

  const answer = await askWithRetries(request);

  if (answer.status === 'failed') {
    return { status: 'failed', message: ASK_FAILED_MESSAGE };
  }

  if (answer.status === 'running') {
    return { status: 'running' };
  }

  if (answer.status === 'none') {
    return { status: 'nothing' };
  }

  const recovered = withRecoveredReply(messages, answer.message);
  const reply = recovered.find((message) => message.id === answer.message.id);

  return recovered === messages || !reply ? { status: 'nothing' } : { status: 'recovered', messages: recovered, reply };
}
