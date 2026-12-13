/**
 * A finished turn, read back from its session events (local-project-creator T2).
 *
 * The live engine learns what a turn did by running it: the overlay holds the writes, the turn state holds the
 * commands, the checklist and the last game check. A turn nobody watched leaves the same facts in the session:
 * what the agent said, the tools it called and the answers they got. This module folds those events through the
 * live turn's own reducer, overlay and turn state. Nothing runs again: no tool is relayed and no file is touched.
 *
 * Only the ANSWERS and the checklist are read from a tool call, never the file contents it carried.
 */
import { CREATION_PHASES, MANAGED_BUILD_OPEN, type CreationPhaseId } from '~/lib/agent/creation-plan';
import {
  newWorkspaceTurnState,
  TODO_NUDGE,
  TODO_TICK_HINT,
  WorkspaceOverlay,
  type WorkspaceTurnState,
} from '~/lib/.server/agent/workspace-tools';
import { createManagedDispatcher } from './dispatch';
import { createEventReducer, type CustomToolUse, type SessionEventLike } from './events';
import { PLAN_MODE_NOTE_OPEN } from './message';
import type { ManagedTurnEnd } from './turn';

/** What a finished turn said and did. */
export interface ReplayedTurn {
  /** The session's `user.message` event id. */
  turnId: string;

  /** When the session took the user's message (ISO time); undefined when the event carries no time. */
  startedAt?: string;

  /** Everything the agent said, exactly as the live stream joins it. */
  narration: string;

  /** How it ended; `detached` is a Stop. Null when the events hold no end yet. */
  end: ManagedTurnEnd['kind'] | null;
  isPlanTurn: boolean;

  /** The first-build phases the turn was asked to run; empty on every other turn. */
  buildPhases: CreationPhaseId[];

  /** The turn's writes: paths only, their contents are never read. */
  overlay: WorkspaceOverlay;
  state: WorkspaceTurnState;
}

/** The answer of a successful `project_write` / `project_edit`, which names the path it wrote. */
const WRITE_ANSWER = /^(?:Wrote|Edited) (.+) \(\d+ (?:lines|replacement\(s\))\)\./;

/** The answer of a `project_run` that ran. */
const RUN_ANSWER = /^exit (-?\d+)\n/;

/** The npm commands after which the browser reports the `package.json` they changed (`executor.ts`). */
const INSTALL_COMMAND = /(?:^|&&)\s*npm\s+(?:install|i|uninstall|remove|un)\b/;

const CHECK_PASSED = 'check_game: PASSED';
const CHECK_FAILED = 'check_game: FAILED';

/** The lines a `check_game` answer may carry after its errors. */
const CHECK_TRAILERS = [
  TODO_NUDGE,
  TODO_TICK_HINT,
  'Typecheck: unavailable in this sandbox',
  'Scene: hasScene=',
  'Game: rendering=',
  'Game frame: running=',
  '(The screenshot was too large to attach.)',
];

/**
 * The text of an event's content blocks.
 * @param event - A session event.
 * @returns Its text blocks, joined; empty when it has none.
 */
function eventText(event: SessionEventLike): string {
  const blocks = Array.isArray(event.content) ? (event.content as Array<{ type?: string; text?: string }>) : [];

  return blocks.map((block) => (block?.type === 'text' ? (block.text ?? '') : '')).join('');
}

/**
 * The phases a first build's message asked for, read from its guidance block (`managedBuildGuidance`).
 * @param messageText - The text of the turn's `user.message`.
 * @returns The phases in build order; empty when the message is not a first build's.
 */
function requestedBuildPhases(messageText: string): CreationPhaseId[] {
  const guidanceStart = messageText.lastIndexOf(MANAGED_BUILD_OPEN);

  if (guidanceStart < 0) {
    return [];
  }

  const stepLabels = [...messageText.slice(guidanceStart).matchAll(/^## Step \d+ — (.+)$/gm)].map((match) => match[1]);

  return stepLabels
    .map((label) => CREATION_PHASES.find((phase) => phase.label === label)?.id)
    .filter((id): id is CreationPhaseId => id !== undefined);
}

/**
 * Record a game check from the answer the agent was given.
 * @param answer - The `check_game` answer.
 * @param overlay - The turn's writes so far: a check vouches only for what came before it.
 * @param state - The turn state to update.
 */
function recordCheck(answer: string, overlay: WorkspaceOverlay, state: WorkspaceTurnState): void {
  const [verdict, ...lines] = answer.split('\n');

  if (verdict !== CHECK_PASSED && verdict !== CHECK_FAILED) {
    return;
  }

  const trailerAt = lines.findIndex((line) => CHECK_TRAILERS.some((trailer) => line.startsWith(trailer)));
  const errors = trailerAt < 0 ? lines : lines.slice(0, trailerAt);

  state.lastCheck = {
    ok: verdict === CHECK_PASSED,
    errors: verdict === CHECK_PASSED ? [] : errors.filter(Boolean),
    afterWriteSeq: overlay.gateWriteSeq,
  };
}

/**
 * Record what one answered tool call did to the project.
 * @param call - The tool call.
 * @param answer - The answer it got.
 * @param overlay - The turn's writes.
 * @param state - The turn state.
 */
function recordToolAnswer(
  call: CustomToolUse,
  answer: string,
  overlay: WorkspaceOverlay,
  state: WorkspaceTurnState,
): void {
  if (call.name === 'project_write' || call.name === 'project_edit') {
    const writtenPath = WRITE_ANSWER.exec(answer)?.[1];

    if (writtenPath) {
      overlay.write(writtenPath, '');
    }

    return;
  }

  if (call.name === 'check_game') {
    recordCheck(answer, overlay, state);
    return;
  }

  const exitCode = call.name === 'project_run' ? RUN_ANSWER.exec(answer)?.[1] : undefined;

  if (exitCode === undefined) {
    return;
  }

  const command = String(call.input.command ?? '').trim();

  if (INSTALL_COMMAND.test(command)) {
    overlay.write('package.json', '');
  }

  state.commands.push({ command, exitCode: Number(exitCode) });
}

/**
 * Fold the current turn's events into what the turn said and did. Like the live turn, it stops at the first
 * event that ends the turn.
 * @param events - The current turn's events, oldest first (`listCurrentTurnEvents`).
 * @param userId - The project's owner.
 * @returns The turn, or null when the events do not start with a user message.
 */
export async function replayTurn(events: SessionEventLike[], userId: string): Promise<ReplayedTurn | null> {
  const userMessage = events[0];

  if (userMessage?.type !== 'user.message' || !userMessage.id) {
    return null;
  }

  const messageText = eventText(userMessage);
  const overlay = new WorkspaceOverlay({});
  const state = newWorkspaceTurnState();
  const reducer = createEventReducer();
  const calls = new Map<string, CustomToolUse>();

  /* Only ever asked for the checklist, which it normalises itself: nothing is relayed, so every emitter is idle. */
  const checklist = createManagedDispatcher({
    generationId: userMessage.id,
    userId,
    files: {},
    overlay,
    state,
    emitWorkspace: () => undefined,
    emitPreview: () => undefined,
    emitTodos: () => undefined,
  });

  let narration = '';
  let wasStopped = false;
  let end: ReplayedTurn['end'] = null;

  for (const event of events) {
    const { chunks, toolCall, terminal } = reducer.apply(event);

    narration += chunks.map((chunk) => (chunk.type === 'text' ? chunk.value : '')).join('');

    if (toolCall) {
      calls.set(toolCall.id, toolCall);
    }

    if (event.type === 'user.interrupt') {
      wasStopped = true;
    }

    const answeredCall =
      event.type === 'user.custom_tool_result' ? calls.get(String(event.custom_tool_use_id)) : undefined;

    if (answeredCall?.name === 'update_todos') {
      await checklist.dispatch(answeredCall, { reply: false });
    } else if (answeredCall) {
      recordToolAnswer(answeredCall, eventText(event), overlay, state);
    }

    if (terminal) {
      end = wasStopped ? 'detached' : terminal.kind;
      break;
    }
  }

  return {
    turnId: userMessage.id,
    startedAt: userMessage.processed_at ?? (userMessage.created_at as string | undefined),
    narration,
    end,
    isPlanTurn: messageText.includes(PLAN_MODE_NOTE_OPEN),
    buildPhases: requestedBuildPhases(messageText),
    overlay,
    state,
  };
}
