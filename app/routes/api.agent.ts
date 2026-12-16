/**
 * The agent proxy entry point (SPEC §3, §4.2).
 *
 * This is the platform's generation route: the client's chat posts here, and the platform key never
 * leaves the server. The visible stream is deliberately PURE TEXT + ACTIONS — the server-side skill
 * tool loop runs inside a single generation and the client sees only latency, never the tool calls
 * (§4.2 step 3).
 */
import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { projectOwesBuild } from '~/lib/agent/creation-plan';
import { isCompanionName } from '~/lib/bridge/companions';
import { parseProjectCompanion } from '~/lib/bridge/validate';
import { createDataStream, formatDataStreamPart, type DataStreamWriter, type Message } from 'ai';
import { createScopedLogger } from '~/utils/logger';
import type { AgentGeneration } from '~/lib/.server/agent/proxy';
import { runManagedGeneration } from '~/lib/.server/agent-managed/engine';
import { NotConfiguredError } from '~/lib/.server/agent/config';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { readGameBackendNoteInput, type GameBackendNoteInput } from '~/lib/.server/agent/project-notes';
import { sanitizeGameBackend } from '~/lib/.server/game-backend/separation';
import type { Project } from '~/lib/.server/projects/types';
import { validateAttachments } from '~/lib/.server/agent/attachments';
import { claimProject, resolveClaimTtlMs, shouldClaimProject } from '~/lib/.server/agent/inflight';
import { env } from '~/lib/.server/env';
import { ShellActionStreamFilter } from '~/lib/.server/agent/shell-strip';
import { ProtocolTagStreamFilter } from '~/lib/.server/agent/protocol-strip';
import { typicalDurationMs } from '~/lib/.server/agent/delivery';
import { withGenerationHeartbeat } from '~/lib/.server/agent/heartbeat';
import { buildTurnAnnotations } from '~/lib/.server/agent/turn-annotations';
import { NO_REPLAY, PLAN_MODE } from '~/types/message-marks';
import { getMonitor } from '~/lib/.server/monitoring';
import { keepAlive } from '~/lib/.server/runtime/keep-alive';
import type { FileMap } from '~/lib/.server/llm/constants';

const logger = createScopedLogger('api.agent');

export async function action(args: ActionFunctionArgs) {
  return agentAction(args);
}

async function agentAction({ context, request }: ActionFunctionArgs) {
  const body = await request.json<{
    messages: Message[];
    files?: FileMap;
    chatId?: string;
    projectId?: string;
    errors?: string[];
    repairOf?: string;
    repairAttempt?: number;
    model?: string;

    /**
     * The rung of the MODEL TIER LADDER the user picked (§4.6.1a): `'standard' | 'premium'`.
     *
     * An enum tier ID, never a model string — the server maps it to THAT rung's operator-configured,
     * operator-priced model, which is what keeps §4.2a's "model choice is config, never a user choice"
     * true while still letting a user pick a class. Typed as a plain `string` on purpose: it is an
     * untrusted browser value, and `decideModelTier` narrows it (resolving anything unrecognised DOWN
     * to `standard`) rather than a cast that would let a typo through. Sent by every client, honored
     * only if the user actually holds that rung's threshold — a request, never authorization.
     */
    tier?: string;

    /**
     * @deprecated The pre-ladder boolean (§4.6.1), still accepted as an alias for `tier: 'premium'`.
     *
     * Kept because a browser holding the previous bundle keeps sending it across a deploy, and the
     * failure of dropping it is SILENT: the user's premium preference simply stops being honored and
     * nothing anywhere says so. `tier` wins when both are present.
     */
    premium?: boolean;

    /**
     * The user's chosen thinking effort for this session (§4.2.9): `'medium'` (the default), `'high'`,
     * `'xhigh'`, or `'max'` when the operator enables it. Typed as a plain string here on purpose — it is
     * an untrusted browser value, and the server validates it with `parseUserEffort` against the deploy's
     * offered levels rather than a cast that would let `max` through with the switch off.
     */
    effort?: string;

    /**
     * The chat's Discuss toggle (§4.2.9): `'discuss'` asks for a prose-only planning turn — no
     * artifacts, no file writes. Honored via a volatile-tail note, ignored on the creation turn.
     */
    chatMode?: 'discuss' | 'build';

    /**
     * Which phase of the creation plan this turn is (§4.4e, `~/lib/agent/creation-plan`).
     *
     * Forwarded RAW: the proxy owns the parse, and `parseCreationPhaseId` resolves an unrecognised
     * value DOWN to "no phase" rather than to a default. That direction matters here because one phase
     * (`art`) carries the media tools, which spend credits — inventing a more capable phase than the
     * caller named is the expensive direction, and it throws nothing.
     *
     * Meaningless on any turn that is not a first build turn; the proxy ignores it there, so a forged
     * value on an ordinary edit buys nothing at all.
     */
    creationPhase?: string;

    /**
     * The open project's Game Backend (§4.15, supabase-game-backend T10): `{ projectRef, gameId, services }` from
     * its committed `src/config/game-backend.json`. Only public facts, never a key. Untrusted: read by
     * `readGameBackendNoteInput` and kept only when the ref is the project row's own (`sanitizeGameBackend`); it
     * becomes the per-turn Game Backend note and is never used to reach the user's Supabase from here.
     */
    gameBackend?: unknown;

    /**
     * The game's companion project and the name to create one under (§4.17), from the user's own project folder.
     * Both are checked here, used for this one turn, and never stored or logged (§4.5.4d).
     */
    companion?: unknown;
    companionName?: unknown;

    /** What the user's 3D models contain, read in the browser (§4.9). Untrusted: `modelComponentsNote` caps it. */
    assetNotes?: unknown;

    /**
     * MCP tools actually running in the project's WebContainer (§4.14). The proxy uses them to tell the
     * model what it can call — `inputSchema` is what tells it the arguments; execution stays client-side
     * in the sandbox. All third-party and untrusted: the proxy caps how much of a schema reaches the
     * prompt, and the sandbox's own server is the real validator of any call.
     */
    mcpTools?: Array<{ name: string; description?: string; server: string; inputSchema?: unknown }>;

    /**
     * The sending browser tab's id (`~/lib/chat/agent-request`). Lets a send from the same tab replace
     * a turn that tab has given up on instead of being refused by it (`inflight.ts`, "same tab").
     * Untrusted and only ever compared for equality with the claim holder's, under the same user.
     */
    clientId?: unknown;

    /**
     * Re-attach to a managed turn still running on Anthropic's side (managed-agents-engine T6): a
     * reopened chat whose session is waiting on tool results. Only meaningful on the managed engine — a
     * resume sends no new message; it replays the turn and answers what is outstanding.
     */
    managedResume?: boolean;
  }>();

  /*
   * Held across the whole STREAM, not just this function — the response returns while generation is
   * still running, so releasing on return would free the project while its files are still being
   * written. Released in the stream's `finally`, or in the catch below if we never got that far.
   */
  let releaseProject: (() => void) | undefined;

  try {
    /*
     * THE TWO WALLS (§4.5.3), in order, before a single token is spent.
     *
     * 1. Session — and VERIFIED, because generation is what costs us money. An unverified account may
     *    open the builder and look around; it may not burn credits (§4.5.1).
     * 2. Ownership — if this generation names a project, the caller must own it. `projectId` arrives
     *    from the client, so without this check it is just a number someone can change in DevTools to
     *    write files into a stranger's game.
     */
    const user = await requireVerifiedUser(request, context);

    /*
     * 🔴 THE PROJECT IS KEPT, NOT DISCARDED — it is what tells the server this is a FIRST BUILD.
     *
     * `requireOwnedProject` has always run here and its result was thrown away. It carries
     * `creationHandoff`, whose presence has meant "created, never built" since migration 0016, and
     * that is the only unforgeable answer to "does this project still owe a build?"
     * (`projectOwesBuild`). The alternative — a `firstBuild` flag in the body — puts a browser value
     * on a path that decides whether a turn gets REFUNDED for writing no files.
     *
     * Free: the row is already loaded and already ownership-checked. See `projectOwesBuild` for the
     * six-day outage this closes.
     */
    const project = body.projectId ? await requireOwnedProject(user, body.projectId, context) : undefined;

    /*
     * Attachments (§4.12), BEFORE the credit gate — a rejected upload must never cost the user
     * credits and must never reach the model. The client already limits size and type, but that limit
     * lives in a browser the user controls; this is a plain HTTP endpoint and `curl` does not run our
     * React code. Vision tokens bill through the normal formula, so an unbounded attachment is an
     * unbounded bill on OUR platform key.
     */
    validateAttachments(body.messages, context);

    /*
     * One in-flight BUILD generation per project (§4.12). Two build generations against one project
     * interleave their file actions and leave a working tree that is a mix of two different ideas — a
     * corruption the user cannot see and cannot undo. Claimed here, released in `finally` so a Stop, a
     * crash, or a closed tab all free it — and the claim carries THIS request's signal, so a holder
     * that was STOPPED yields to the next send immediately rather than only when its settlement tail
     * finishes.
     *
     * A Plan-mode turn (§4.2.9) takes NO claim and therefore cannot be refused by one: it is read-only
     * by guarantee, so it can neither corrupt the tree nor be corrupted by a build. `shouldClaimProject`
     * owns that rule — see the header of `inflight.ts` for why the scope is the fix.
     */
    /*
     * The generation stops when the client disconnects (Stop, a closed tab) OR when a later send from
     * the same tab supersedes it. Either way it is a Stop to the proxy: billed for what it consumed,
     * never refunded, and no further file actions.
     */
    const superseded = new AbortController();
    const turnSignal = AbortSignal.any([request.signal, superseded.signal]);

    releaseProject =
      body.projectId && shouldClaimProject({ projectId: body.projectId, chatMode: body.chatMode })
        ? claimProject(body.projectId, user.id, turnSignal, {
            clientId: parseClientId(body.clientId),
            supersede: () => superseded.abort('superseded'),
            ttlMs: resolveClaimTtlMs(env(context, 'AGENT_CLAIM_TTL_MINUTES')),
          })
        : undefined;

    /*
     * THE ENGINE — Anthropic Managed Agents, the ONLY one (owner, 2026-10-03, `_specs/anthropic-only_plan.md`
     * D1/D2). Reached only AFTER the walls, the attachment caps and the claim above (`engine-seam.spec.ts`
     * pins the order). Every turn — build, Plan mode, MCP, repair, resume — runs here; the legacy
     * `runAgentGeneration` loop is not a path any more (`anthropic-only.spec.ts` fails if a route calls it).
     */
    const resume = body.managedResume === true;

    const generation = await runManagedGeneration({
      messages: body.messages,
      files: body.files,
      chatId: body.chatId,
      user,
      projectId: body.projectId,
      abortSignal: turnSignal,
      errors: body.errors,
      repairOf: body.repairOf,
      repairAttempt: body.repairAttempt,

      /*
       * `tier` wins; a stale bundle's deprecated `premium: true` (no `tier`) still asks for Premium — the
       * alias the legacy loop honoured, kept here since this is now the only route to an engine. A request,
       * re-derived by `decideModelTier`, so it can never grant more than the balance allows.
       */
      tier: body.tier ?? (body.premium === true ? 'premium' : undefined),
      effort: body.effort,
      owesBuild: projectOwesBuild(project?.creationHandoff),

      /* The ROW's plan (phases a first build still owes, T9) and game platform (T6) — never the body's. */
      creationPlan: project?.creationHandoff?.plan,
      starterId: project?.templateId,
      gamePlatform: project?.platform,

      companion: parseProjectCompanion(body.companion),
      companionName: isCompanionName(body.companionName) ? body.companionName : undefined,

      assetNotes: body.assetNotes,
      gameBackend: checkedGameBackend(body.gameBackend, project ?? null, context),

      /* Plan mode (§4.2.9, read-only by the dispatcher's wall, D1) and the live MCP tools (§4.14, `mcp_*`, D4). */
      chatMode: body.chatMode,
      mcpTools: body.mcpTools,
      resume,
      context,
    });

    const dataStream = createDataStream({
      async execute(stream) {
        /*
         * 🔴 THE DRIVER IS KEPT ALIVE PAST A DISCONNECT (`_specs/no-unbilled-usage_plan.md` D1, measured
         * 2026-10-02). Under workerd a closed tab tears the request down and every pending promise stops —
         * including this drain, which is what carries the generation to its settlement `finally`. Nothing
         * throws; the turn is simply never billed. Registered with `waitUntil`, the drain keeps pulling,
         * the abort (`enable_request_signal`) stops the provider, and the settlement lands.
         */
        await keepAlive(
          context,
          (async () => {
            try {
              await streamGeneration(stream, generation, context);
            } finally {
              releaseProject?.();
            }
          })(),
          `generation ${generation.generationId}`,
        );
      },
      onError: (error: any) => `Custom error: ${error?.message || 'Unknown error'}`,
    });

    return new Response(dataStream.pipeThrough(new TextEncoderStream()), {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'Cache-Control': 'no-cache',
        'Text-Encoding': 'chunked',
      },
    });
  } catch (error: any) {
    // Never hold a project because the request failed before the stream started.
    releaseProject?.();

    logger.error(error);

    // "Not configured" is a first-class, describable state — never a crash, never a silent fallback.
    if (error instanceof NotConfiguredError) {
      return new Response(
        JSON.stringify({ error: true, message: error.message, statusCode: 503, isRetryable: false }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({
        error: true,
        message: error?.message || 'An unexpected error occurred',
        statusCode: error?.statusCode || 500,
        isRetryable: error?.isRetryable !== false,
      }),
      { status: error?.statusCode || 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
}

/** A tab id is an opaque short token; anything else is treated as absent (an older bundle). */
function parseClientId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : undefined;
}

/**
 * The Game Backend the agent may be told about this turn (supabase-game-backend T10, D38): the body's claim, read
 * strictly, and kept only when its ref is this project row's own `gameBackendRef` and not the platform's.
 * @param claim - The body's `gameBackend` (untrusted).
 * @param project - The owned project row of this turn, or `null` for a turn with no project.
 * @param context - The Remix load context.
 * @returns The note input, or `undefined` — no note — for anything else.
 */
function checkedGameBackend(
  claim: unknown,
  project: Project | null,
  context: unknown,
): GameBackendNoteInput | undefined {
  const noteInput = readGameBackendNoteInput(claim);

  return sanitizeGameBackend(noteInput, context, project) ? noteInput : undefined;
}

/** The visible stream: prose + actions, then the annotations the client's badges are built from. */
async function streamGeneration(stream: DataStreamWriter, generation: AgentGeneration, context: unknown) {
  /*
   * Two channels, and they must NOT be merged.
   *
   * `text` is prose + boltArtifact markup, and the client feeds it straight into the artifact parser —
   * so a sentence of the model's reasoning leaking into `text` mid-`<boltAction>` would be written
   * into the user's file. `reasoning` rides the AI SDK's own reasoning part (`g:`), which `useChat`
   * collects onto `message.reasoning` and never shows the parser.
   *
   * The proxy has already resolved the whole server-side tool loop, so what arrives here is exactly
   * what the user should see.
   *
   * The TEXT channel is passed through the shell-action strip (§4.2.5, §5): a disallowed
   * `<boltAction type="shell">` in the model's output is dropped server-side before it reaches the
   * client — defense-in-depth behind the client executor's allow-list. Reasoning is never filtered.
   */
  /*
   * MCP tool-call relay (§4.14). Subscribe BEFORE draining, so no tool-call the model makes early can be
   * missed. Each call is written to the client as a data part; the client runs it in its WebContainer
   * and POSTs the result to `/api/agent/tool-result`, which unblocks the server-side `execute` that is
   * awaiting it. Execution NEVER happens on platform infrastructure (§5).
   */
  generation.onMcpToolCall((event) => {
    stream.writeData({
      type: 'mcp-tool-call',
      generationId: generation.generationId,
      toolCallId: event.toolCallId,
      toolName: event.toolName,

      // Pins the call to the server that owns the tool — two servers may expose the same tool name.
      server: event.server,
      args: event.args as any,
    });
  });

  /*
   * Preview dev-tools relay (`lib/preview/protocol.ts`). Same shape and same reasoning as the MCP
   * subscription above: subscribed BEFORE the drain so an early call cannot be missed, executed in the
   * user's own browser against their running game, never on platform infrastructure (§5).
   */
  generation.onPreviewToolCall((event) => {
    stream.writeData({
      type: 'preview-tool-call',
      generationId: generation.generationId,
      toolCallId: event.toolCallId,
      method: event.method,
      params: (event.params ?? null) as any,
    });
  });

  /*
   * The tool loop's workspace relay (tool-loop plan D5) — writes, commands and the game check, run by
   * the browser in the user's sandbox and answered via `/api/agent/tool-result`. Subscribed before the
   * drain for the same reason as the two relays above. Never fires with `AGENT_TOOL_LOOP` off.
   */
  generation.onWorkspaceToolCall((event) => {
    stream.writeData({
      type: 'workspace-tool-call',
      generationId: generation.generationId,
      toolCallId: event.toolCallId,
      op: event.op,
      params: event.params as any,
    });
  });

  /* The agent's live todo checklist (D20b) — the whole list, each time `update_todos` replaces it. */
  generation.onAgentTodos((items) => {
    stream.writeData({ type: 'agent-todos', generationId: generation.generationId, items: items as any });
  });

  /*
   * WHICH SKILLS THIS TURN IS RUNNING — emitted BEFORE the model writes a token (§4.11).
   *
   * The server already knows: `/slash` invocations are resolved and skills pre-loaded while building
   * the prompt, well before the stream opens. The same list also rides on the `agentMeta` annotation
   * at the end (which is what survives a reload), but that arrives with the token counts — i.e. only
   * once the turn is over, which is the least useful moment to learn what it was doing.
   *
   * A DATA part, exactly like the heartbeat: server→client only, never `text`, so it reaches the
   * model as zero tokens and can never leak into the artifact parser.
   */
  if (generation.toolContext.loaded.size > 0) {
    stream.writeData({
      type: 'skills-loaded',
      generationId: generation.generationId,
      skills: [...generation.toolContext.loaded],
    });
  }

  /*
   * Media renders the model started (§4.16). Fire-and-forget, unlike the MCP relay: the debit is
   * taken and the KIE task is running — the client's only job is to poll the task route and write
   * the bytes into the WebContainer at `destPath` when the render lands.
   */
  /*
   * Unity Bridge consent requests and job status (§4.17) — the client answers a consent through
   * `/api/agent/tool-result`, like the MCP relay.
   */
  generation.onBridgeEvent((event) => {
    stream.writeData({ ...event, generationId: generation.generationId } as any);
  });

  /*
   * Managed engine (T10): give the assistant message the turn's own id, so a reply saved
   * part-way and the resumed reply agree on ONE id per turn. `start_step` is the AI
   * SDK's own way to set it; the legacy engine never fires this, so its stream is unchanged.
   */
  generation.onAssistantMessageId?.((messageId) => {
    stream.write(formatDataStreamPart('start_step', { messageId }));
  });
  generation.onMediaTask((event) => {
    stream.writeData({
      type: 'media-task',
      taskId: event.taskId,
      projectId: event.projectId,
      destPath: event.destPath,
      kind: event.kind,
      model: event.model,
      credits: event.credits,
    });
  });

  /*
   * Discussion mode's HARD WALL (§4.2.9): mark the message render-only BEFORE any text streams. The
   * client routes NO_REPLAY messages to the transcript parser (renders artifacts, never executes
   * them), so even a disobedient `<boltAction type="file">` displays as a proposal and cannot touch
   * the project. Ordering is the wall — annotate after the text and the parser has already run the
   * actions. The mark rides into IndexedDB with the message, so a reload cannot replay it either.
   */
  if (generation.discussMode) {
    /*
     * Tag it as a plan-mode message (§4.2.9) — distinct from the restore path that ALSO writes
     * NO_REPLAY — so the client can offer "Build & Apply" on a plan turn that proposed a write (and
     * route the turn to the plan parser, whose `_specs/` door is what lets bt-spec/bt-plan write
     * their artifacts). See `PLAN_MODE` in `~/types/message-marks`.
     *
     * 🔴 PLAN_MODE is written BEFORE NO_REPLAY, deliberately. They are separate stream parts, and a
     * client render can commit between them — a frame carrying NO_REPLAY without PLAN_MODE is
     * indistinguishable from a restored build message, and the client's sticky parser routing froze
     * a live plan turn onto the transcript parser off exactly that frame (observed 2026-07-24: the
     * artifact said "Spec written" while the file 404'd). In this order the ambiguous state cannot
     * exist on the wire; the client additionally refuses to freeze a route until text arrives.
     */
    stream.writeMessageAnnotation(PLAN_MODE);
    stream.writeMessageAnnotation(NO_REPLAY);
  }

  const shellFilter = new ShellActionStreamFilter();

  /*
   * Chained AFTER the shell filter, on its pass-through output (§4.2, §5): the shell filter forwards
   * file-action bodies verbatim, and a stray tool-call tag (`</parameter>`) leaks INTO those bodies, so
   * it must be scrubbed from what the shell filter emits — including the file text — before it reaches
   * the client's artifact parser and lands in a source file as a syntax error.
   */
  const protocolFilter = new ProtocolTagStreamFilter();

  const forwardText = (text: string) => {
    const safe = protocolFilter.push(text);

    if (safe.length > 0) {
      stream.write(formatDataStreamPart('text', safe));
    }
  };

  /*
   * Liveness heartbeat (§4.2a). A thinking model's stream is legitimately silent for MINUTES —
   * KIE buffers the whole reasoning window and (measured 2026-07-24) currently returns EVERY
   * model's thinking text empty, so during a long think there is no event to render at all. While
   * the drain is quiet, `withGenerationHeartbeat` writes `agent-status` data parts on a timer:
   * elapsed time + phase, proving the pipe alive end to end. Data channel only — never `text`
   * (artifact parser), never `reasoning` (`g:`), never the model's context. The moment real
   * content streams (including real thinking text, when KIE fixes their adapter), the quiet clock
   * resets and the heartbeat goes silent on its own.
   */
  const heartbeatSource = withGenerationHeartbeat(
    generation.textStream,
    generation.generationId,

    /*
     * The optional retry fields widen the part's index signature to include `undefined`, which
     * `JSONValue` refuses. They are written by conditional spread, so an absent one is a MISSING KEY
     * rather than a present-but-undefined one — the shape on the wire really is JSON-safe.
     */
    (status) => stream.writeData(status as Record<string, string | number>),

    {
      /* What the turn IS, so the panel can say "Building your project" instead of an anonymous "Thinking". */
      kind: generation.statusKind,

      /*
       * And what the user should EXPECT (`agent/delivery.ts`): whether this provider streams at all,
       * and roughly how long a turn of this kind runs. Measured 2026-08-03 — KIE holds the entire
       * answer and flushes it at the end — so on that provider a silent stretch is not a symptom, and
       * the panel is only able to say so because these two facts reach it.
       */
      deliveryMode: generation.deliveryMode,
      typicalMs: typicalDurationMs(generation.statusKind),

      /*
       * And what is happening to the REQUEST — a provider retry reads as a four-minute "Thinking" from
       * out here, because the retry loop lives inside `textStream`. Pulled per tick so the panel can say
       * "the provider stalled, retrying 2 of 3" instead of implying the user is paying to think.
       */
      activity: () => generation.currentActivity(),

      /* What the turn is doing right now — the managed engine observes it from session events. */
      step: () => generation.currentStep?.() ?? null,

      /* And what it has cost so far — an estimate; the ledger shows the settled number (managed only). */
      creditsSoFar: () => generation.currentCreditsEstimate?.() ?? null,
    },
  );

  for await (const chunk of heartbeatSource) {
    if (chunk.type === 'text') {
      forwardText(shellFilter.push(chunk.value));
    } else {
      stream.write(formatDataStreamPart(chunk.type, chunk.value));
    }
  }

  // Flush in order: the shell filter's tail is text that still has to pass the protocol scrub.
  forwardText(shellFilter.flush());

  const protocolTail = protocolFilter.flush();

  if (protocolTail.length > 0) {
    stream.write(formatDataStreamPart('text', protocolTail));
  }

  // Surface leaked tool-call tags — invisible otherwise, and a signal the model/provider is misbehaving.
  if (protocolFilter.strippedCount > 0) {
    getMonitor(context).captureMessage(
      `Stripped ${protocolFilter.strippedCount} stray tool-call tag(s) from the output stream`,
      { scope: 'protocol-strip', level: 'warning' },
    );
  }

  // Surface any disallowed command the model tried — the client already refuses it; this makes it visible.
  if (shellFilter.stripped.length > 0) {
    getMonitor(context).captureMessage(
      `Stripped ${shellFilter.stripped.length} disallowed shell action(s): ` +
        shellFilter.stripped.map((s) => s.command).join(' | '),
      { scope: 'shell-strip', level: 'warning' },
    );
  }

  /*
   * The four annotations — built by `buildTurnAnnotations` (`agent/turn-annotations.ts`), one
   * builder for both engines, and the client saves them with the message in the project's folder, so a
   * reopened chat shows the same turn. Written in the same order as ever: usage, agentMeta, agentWorkspace
   * (absent with the loop off), credits — the credits AFTER the text, from a settled number (§4.6).
   *
   * What each carries, and why, is documented on the builder: `generationId` (the repair loop names
   * it, §4.2.7), the provider and the rung that RAN (§4.2a, §4.6.1a), the history as it went on the wire
   * (§4.5.6), the turn's outcome for the user (`turn-outcome.ts` — persisted so the warning survives a
   * reload), what the tool loop did (paths, never bodies, §4.2.8), the charge and its savings.
   */
  const usage = await generation.usage;
  const outcomeFacts = await generation.outcome;
  const workspaceSummary = await generation.workspaceSummary;
  const settlement = await generation.settlement;
  const creationPhasesCompleted = generation.creationPhasesCompleted
    ? await generation.creationPhasesCompleted
    : undefined;
  const creationCredits = generation.creationCredits ? await generation.creationCredits : undefined;

  const annotations = buildTurnAnnotations(generation, {
    usage,
    outcome: outcomeFacts,
    workspaceSummary,
    settlement,
    creationPhasesCompleted,
    creationCredits,
  });

  stream.writeMessageAnnotation(annotations.usage as any);
  stream.writeMessageAnnotation(annotations.agentMeta as any);

  if (annotations.agentWorkspace) {
    stream.writeMessageAnnotation(annotations.agentWorkspace as any);
  }

  stream.writeMessageAnnotation(annotations.credits as any);
}
