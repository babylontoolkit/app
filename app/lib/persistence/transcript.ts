/**
 * Showing a saved conversation without re-running it (SPEC §4.5.4d).
 *
 * 🔴 **Parsing a message writes files.** `useMessageParser`'s `onActionClose` calls
 * `workbenchStore.runAction`, and that is deliberate: replaying `<boltAction type="file">` is how
 * upstream rebuilds a project that has no snapshot. Hand it a saved history for a project whose files are
 * already in place and it writes months-old bodies over them, racing the mount, silently.
 *
 * So the messages are marked (`NO_REPLAY`), and marked messages go to a parser that renders them and
 * runs nothing. This module decides what gets marked, as a pure function, because the failure is
 * invisible: mark too much and a live generation stops applying its own files; mark too little and a
 * restore quietly corrupts the project it just mounted.
 */
import type { Message } from 'ai';
import { NO_REPLAY } from '~/lib/hooks/useMessageParser';

/**
 * Mark a restored conversation as history: show it, never re-run it.
 *
 * Applied to every message that was saved, and to a reply recovered from our server. Never applied to a
 * live generation — that one's actions are how the files get written in the first place.
 *
 * Idempotent, and preserves any annotations the message already carried (`chatSummary`, `no-store`),
 * because those drive other behaviour and silently dropping them would be a second bug wearing this
 * one's clothes.
 */
export function markAsTranscript(messages: Message[]): Message[] {
  return messages.map((message) => {
    const annotations = Array.isArray(message.annotations) ? message.annotations : [];

    if (annotations.includes(NO_REPLAY)) {
      return message;
    }

    return { ...message, annotations: [...annotations, NO_REPLAY] };
  });
}

/**
 * Is this history worth restoring at all?
 *
 * An empty or absent history is the normal case for a brand-new project, not an error — and restoring
 * `[]` over a conversation that is already on screen would be a regression dressed as a feature.
 */
export function hasRestorableHistory(messages: unknown): messages is Message[] {
  return Array.isArray(messages) && messages.length > 0;
}

/** The reply a new turn has not said anything in yet: the AI SDK adds it before the server has named it. */
function isUnstartedReply(message: Message): boolean {
  return message.role === 'assistant' && !message.content && !message.annotations?.length;
}

/** The part of a conversation that is worth keeping: no helper messages, and no reply that is still empty. */
export function storableMessages(messages: readonly Message[]): Message[] {
  const kept = messages.filter((message) => !message.annotations?.includes('no-store'));
  const last = kept.at(-1);

  return last && isUnstartedReply(last) ? kept.slice(0, -1) : kept;
}
