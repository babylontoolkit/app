/**
 * Unity Bridge service (SPEC §4.17) — the operation pipeline a bridge tool call runs:
 * target → validate → tier → (consent) → dispatch → wait for `started` → wait for the result.
 *
 * 🔴 Bridge operations are NOT billed separately (D53, owner 2026-09-29): the model turn that drives
 * Unity/Blender is billed like any generation (its tokens, including the extra tool rounds), and running
 * a command on the user's machine costs nothing extra. This module writes NO ledger row, ever — pinned by
 * `service.spec.ts`. Do not re-add a quote/debit/refund here.
 *
 * Rules, each failing silently when wrong:
 *   - consent comes FIRST: a consent-tier call is never dispatched before the user said yes (D16);
 *   - a job that never started is settled by ONE function, `markNotStarted`, which never touches a
 *     terminal row or a started one (the latch);
 *   - every row write goes through one rule: never overwrite a terminal row;
 *   - nothing on a tool path throws: every outcome is a sentence for the model;
 *   - every dispatch carries the device's own Allow scripts switch (D58, on by default), read from the
 *     store AT DISPATCH so a switch the user just turned applies to the next call of the same turn; a
 *     failed read says `false` (never absent-means-on). The helper refuses a model-supplied script when
 *     it is off, and its own `--no-scripts` still wins on that computer.
 *
 * All writes for one job are serialised through an in-process chain (`withJobLock`). The relay lives on
 * ONE server instance (D5), so this makes the latch a real guarantee there rather than a read-then-write
 * check two settlers (a cancel and a pickup timeout) could both pass.
 */
import {
  COMPANION_ENGINE_BY_PLATFORM,
  findKnownProject,
  listedProjectName,
  projectOfEngine,
  type ProjectCompanion,
} from '~/lib/bridge/companions';
import { consentTarget, describeOperation } from '~/lib/bridge/describe';
import { createScopedLogger } from '~/utils/logger';
import {
  BRIDGE_CONSENT_TIMEOUT_MS,
  BRIDGE_JOB_WAIT_MAX_S,
  BRIDGE_MAX_IMAGE_BASE64,
  BRIDGE_PICKUP_TIMEOUT_MS,
  BRIDGE_SYNC_WAIT_MS,
  BRIDGE_UPDATE_HELPER_MESSAGE,
  capText,
  type BridgeHello,
  type BridgeImageMimeType,
  type BridgeJobEvent,
  type BridgeJobStatus,
  type BridgeOperation,
  type BridgeResultPayload,
  isSupportedBridgeProtocol,
  isUnrealOperation,
  type UnrealCallOperation,
  type UnrealOperation,
} from '~/lib/bridge/protocol';
import { platformOrDefault } from '~/lib/registry/platforms';
import type { GamePlatformId } from '~/types/game-registry';
import { classifyOperation, type BridgeTier } from '~/lib/bridge/tiers';
import {
  launcherVersion,
  noUsableUnrealEngineSentence,
  unrealEngineFor,
  UNREAL_PACKAGE_OPTIONS_MISSING,
  WASM_MISSING_WARNING,
} from '~/lib/bridge/unreal-engines';
import {
  classifyUnrealTool,
  innerToolName,
  toolsetOf,
  UNREAL_CALL_TOOL,
  UNREAL_DISCOVERY_META_TOOLS,
  type UnrealAccessModeLookup,
} from '~/lib/bridge/unreal-tiers';
import { validateOperation } from '~/lib/bridge/validate';
import { awaitClientToolResult } from '~/lib/.server/agent/mcp-relay';
import { isBridgeEnabled, mintId } from './auth';
import {
  catchUpCompanion,
  companionRecordedBy,
  engineMadeKnown,
  recordCompanion,
  type BridgeCompanionEvent,
  type BridgeGame,
} from './game-companion';
import { isProjectWork } from './project-work';
import { cancelBridgeJob, deviceHello, deviceLastSeen, enqueueBridgeJob, getJobHandle, isDevicePresent } from './relay';
import { getBridgeStore, isScriptsAllowed, type BridgeDeviceRow, type BridgeJobRow } from './store';
import { targetOperation, type RequestedProject } from './targets';
import {
  lookupUnrealTool,
  parseUnrealToolListing,
  rememberUnrealTools,
  syncUnrealCatalogSession,
  unrealAccessModeLookup,
  type UnrealEditorKey,
} from './unreal-catalog';

const logger = createScopedLogger('bridge.service');

/** The label of a platform, as the user knows it. */
const platformLabel = (platform: GamePlatformId): string => platformOrDefault(platform).label;

export interface BridgeRunContext {
  userId: string;
  projectId: string;
  generationId: string;
  toolCallId: string;

  /** The paired device this turn dispatches to (D54: the user's most recently seen present device). */
  deviceId: string;
  deviceName: string;

  /**
   * The game the turn works on, with its own companion: the project a call works in when it names none. The same
   * object on every call of the turn.
   */
  game?: BridgeGame;
  abortSignal?: AbortSignal;
  context: unknown;
  emit: (event: BridgeUiEvent) => void;
}

export type BridgeUiEvent =
  | { type: 'bridge-consent'; toolCallId: string; operation: string; tier: 'consent'; target: string }

  /** The consent wait ended — answered, timed out, or the turn stopped. The client closes the prompt. */
  | { type: 'bridge-consent'; toolCallId: string; closed: true }
  | {
      type: 'bridge-job';
      jobId: string;
      status: BridgeJobStatus;
      label: string;
      line?: string;

      /** A finished capture's picture, so the USER sees it too (the capture popup) — never over the cap. */
      image?: { base64: string; mimeType: 'image/png' };
    }
  | BridgeCompanionEvent;

export type BridgeToolOutcome = string | { text: string; image: { base64: string; mimeType: BridgeImageMimeType } };

const TERMINAL: ReadonlySet<BridgeJobStatus> = new Set(['succeeded', 'failed', 'refused', 'cancelled']);

const isTerminal = (row: BridgeJobRow) => TERMINAL.has(row.status);

/**
 * The capture a final result may be shown to the user with: a PNG within `BRIDGE_MAX_IMAGE_BASE64`, else
 * nothing. The result route already drops a larger one; this is the backstop on the way to the browser
 * (the data part rides every stream chunk the rest of the turn).
 */
export function displayableImage(
  image: BridgeResultPayload['image'] | undefined,
): { base64: string; mimeType: 'image/png' } | undefined {
  if (
    !image ||
    image.mimeType !== 'image/png' ||
    typeof image.base64 !== 'string' ||
    image.base64.length === 0 ||
    image.base64.length > BRIDGE_MAX_IMAGE_BASE64
  ) {
    return undefined;
  }

  return { base64: image.base64, mimeType: 'image/png' };
}

/** Appended to a capture's tool-result text, so the model never refers to "the capture above". */
export const CAPTURE_SHOWN_NOTE = '(The user sees this capture in a popup, not in the chat.)';

/*
 * ---------------------------------------------------------------------------------------------
 * Per-job serialisation
 * ---------------------------------------------------------------------------------------------
 */

const jobChains = new Map<string, Promise<unknown>>();

/**
 * Run `fn` after every earlier write for this job. The chain is registered SYNCHRONOUSLY, so a caller
 * that enqueues before its first `await` is ordered before anything enqueued later.
 */
export function withJobLock<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
  const previous = jobChains.get(jobId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => undefined);

  jobChains.set(jobId, tail);
  void tail.then(() => {
    if (jobChains.get(jobId) === tail) {
      jobChains.delete(jobId);
    }
  });

  return run;
}

function safeEmit(emit: (event: BridgeUiEvent) => void, event: BridgeUiEvent): void {
  try {
    emit(event);
  } catch (error) {
    logger.warn(`bridge UI event dropped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * The ONE not-started writer
 * ---------------------------------------------------------------------------------------------
 */

/** Caller holds the job lock. Returns true when this call settled the job. */
async function markNotStartedLocked(
  jobId: string,
  status: 'cancelled' | 'refused',
  reason: string,
  context: unknown,
): Promise<boolean> {
  const store = getBridgeStore(context);
  const row = await store.getJob(jobId);

  if (!row) {
    logger.warn(`markNotStarted: no row for bridge job ${jobId}`);
    return false;
  }

  // The latch: a terminal row is already settled; a started job is the helper's to finish.
  if (isTerminal(row) || row.started) {
    return false;
  }

  await store.putJob({ ...row, status, error: reason, finishedAt: new Date().toISOString() });

  return true;
}

/** THE not-started writer. Terminal row or started → no-op. Status only — no ledger row (D53). */
export async function markNotStarted(
  jobId: string,
  status: 'cancelled' | 'refused',
  reason: string,
  context: unknown,
): Promise<void> {
  await withJobLock(jobId, () => markNotStartedLocked(jobId, status, reason, context));
}

/** markNotStarted(id, 'cancelled', 'cancelled before it started', context) for each id; never throws. */
export async function settleDropped(jobIds: string[], context: unknown): Promise<void> {
  for (const jobId of jobIds) {
    try {
      await markNotStarted(jobId, 'cancelled', 'cancelled before it started', context);
    } catch (error) {
      logger.error(`settleDropped failed for ${jobId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Helper events → the job row
 * ---------------------------------------------------------------------------------------------
 */

function makeOnEvent(input: {
  jobId: string;
  label: string;
  context: unknown;
  emit: (event: BridgeUiEvent) => void;

  /** Told the result once, when the job ends, before the turn's answer is written. */
  onFinal: (result: BridgeResultPayload) => void;
}): (event: BridgeJobEvent) => Promise<void> {
  const { jobId, label, context, emit, onFinal } = input;
  const store = () => getBridgeStore(context);
  const job = (status: BridgeJobStatus, line?: string): Extract<BridgeUiEvent, { type: 'bridge-job' }> => ({
    type: 'bridge-job',
    jobId,
    status,
    label,
    ...(line === undefined ? {} : { line }),
  });

  return (event) =>
    withJobLock(jobId, async () => {
      try {
        switch (event.type) {
          case 'started': {
            const row = await store().getJob(jobId);

            if (!row || isTerminal(row)) {
              return;
            }

            // Idempotent: a duplicate `started` writes nothing and never regresses the row.
            if (!row.started || row.status !== 'running') {
              await store().putJob({ ...row, status: 'running', started: true });
            }

            safeEmit(emit, job('running'));

            return;
          }

          case 'progress': {
            safeEmit(emit, job('running', event.line));
            return;
          }

          case 'final': {
            const row = await store().getJob(jobId);

            if (!row || isTerminal(row)) {
              return;
            }

            const status: BridgeJobStatus = event.result.ok ? 'succeeded' : 'failed';

            await store().putJob({
              ...row,
              status,
              started: true,
              resultText: capText(event.result.text ?? ''),
              finishedAt: new Date().toISOString(),
            });

            onFinal(event.result);

            const image = event.result.ok ? displayableImage(event.result.image) : undefined;
            safeEmit(emit, image ? { ...job(status), image } : job(status));

            return;
          }

          case 'refused': {
            const row = await store().getJob(jobId);

            if (!row || isTerminal(row)) {
              return;
            }

            if (row.started) {
              // Refused after it began: record the failure.
              await store().putJob({
                ...row,
                status: 'failed',
                error: event.reason,
                finishedAt: new Date().toISOString(),
              });
              safeEmit(emit, job('failed'));

              return;
            }

            await markNotStartedLocked(jobId, 'refused', event.reason, context);
            safeEmit(emit, job('refused'));

            return;
          }

          default:
            return;
        }
      } catch (error) {
        logger.error(`bridge job ${jobId} event ${event.type} failed: ${(error as Error).message}`);
      }
    });
}

/*
 * ---------------------------------------------------------------------------------------------
 * Formatting
 * ---------------------------------------------------------------------------------------------
 */

/**
 * What the model is told about the project of a job.
 * @param project - The name the helper answered with, when the job opened or created one, or the project the job made
 *   the game's companion by working in it.
 * @param isCompanion - Whether the project is the game's companion now.
 * @returns One line, or an empty string when there is nothing to say.
 */
function projectLine(project: string | undefined, isCompanion: boolean): string {
  if (!project) {
    return '';
  }

  return isCompanion
    ? `\n"${project}" is this game's companion project: calls that name no project work in it.`
    : `\nName this project "${project}" in later calls (project).`;
}

/**
 * The result a finished job answers the model with: its text, the name of the project it opened or created, and its
 * picture.
 * @param final - The helper's final result.
 * @param isCompanion - Whether the project it names is the game's companion now.
 * @param recorded - The companion this very job gave the game, if it did.
 * @returns The text, or the text with the picture.
 */
function formatFinal(
  final: BridgeResultPayload,
  isCompanion: boolean,
  recorded: ProjectCompanion | undefined,
): BridgeToolOutcome {
  const header = final.ok ? '' : 'The operation ran but reported a failure:\n';
  const text =
    header +
    (final.text ?? '') +
    projectLine(final.project ?? recorded?.project, isCompanion || recorded !== undefined);

  if (!final.image) {
    return text;
  }

  // Only a picture the capture popup actually received is claimed as shown to the user.
  const shown = final.ok && displayableImage(final.image) !== undefined;

  return { text: shown ? `${text}\n${CAPTURE_SHOWN_NOTE}` : text, image: final.image };
}

/** Said instead of an output that was already handed to the chat and is not kept after that. */
export const JOB_OUTPUT_REPORTED = '(Its output was already reported in this chat and is no longer stored.)';

function formatRow(row: BridgeJobRow): string {
  const detail = row.resultText ?? row.error ?? (row.reportedAt ? JOB_OUTPUT_REPORTED : undefined);

  return `Job ${row.id} (${row.operation}): ${row.status}.${detail ? `\n${detail}` : ''}`;
}

const notFound = (jobId: string) => `No Desktop Client Bridge job "${jobId}" was found.`;

async function ownedRow(jobId: string, userId: string, context: unknown): Promise<BridgeJobRow | null> {
  const row = await getBridgeStore(context).getJob(jobId);

  return row && row.userId === userId ? row : null;
}

/** After a lock drains: read the settled row (a refusal's reason is written by `onEvent`). */
const settledRow = (jobId: string, context: unknown) => withJobLock(jobId, () => getBridgeStore(context).getJob(jobId));

/*
 * ---------------------------------------------------------------------------------------------
 * The pipeline
 * ---------------------------------------------------------------------------------------------
 */

/**
 * Runs one bridge operation for the model: decides the project it works in, checks it, asks the user when its tier
 * needs it, sends it to the paired computer and waits for the result.
 * @param requestedOp - The operation as the tool built it.
 * @param label - The tool label recorded on the job row.
 * @param ctx - The run context.
 * @param requested - The project the model named, if any; without one the job runs in the game's companion.
 * @returns The result or a sentence for the model; it never throws.
 */
export async function runBridgeOperation(
  requestedOp: BridgeOperation,
  label: string,
  ctx: BridgeRunContext,
  requested: RequestedProject = {},
): Promise<BridgeToolOutcome> {
  try {
    const hello = deviceHello(ctx.deviceId);
    const notThisGames = requested.companion ? wrongCompanionRefusal(requestedOp, ctx.game) : null;

    if (notThisGames) {
      return notThisGames;
    }

    // An older helper would run the job in a project the job never named.
    if (hello && !isSupportedBridgeProtocol(hello.protocol)) {
      return `The Desktop Client Bridge refused this: the Desktop Agent on ${ctx.deviceName} is too old. ${BRIDGE_UPDATE_HELPER_MESSAGE} Nothing ran.`;
    }

    const targeted = targetOperation(forPlatform(requestedOp, ctx.game), {
      requested,
      companion: ctx.game?.companion,
      hello,
    });

    if ('sentence' in targeted) {
      return targeted.sentence;
    }

    const { op } = targeted;
    const invalid = validateOperation(op);

    if (invalid) {
      return `The Desktop Client Bridge refused this: ${invalid}`;
    }

    const engineRefusal = isUnrealOperation(op) ? unrealEngineRefusal(op, hello, ctx.deviceName) : null;

    if (engineRefusal) {
      return engineRefusal;
    }

    const catalog = op.kind === 'unreal.call' ? await prepareUnrealCatalog(op, ctx) : undefined;

    if (typeof catalog === 'string') {
      return catalog;
    }

    const { tier, reason } = classifyOperation(op, catalog);

    if (tier === 'refused') {
      return `The Desktop Client Bridge does not run this: ${reason}`;
    }

    // D16: consent BEFORE dispatch.
    if (tier === 'consent') {
      const refusal = await askConsent(op, label, hello, ctx);

      if (refusal) {
        return refusal;
      }
    }

    const dispatched = await dispatchAndWait(op, label, tier, ctx, {
      replacesCompanion: requested.companion,
      doesWork: isProjectWork(op, catalog),
    });

    if (dispatched.status !== 'finished') {
      return dispatched.sentence;
    }

    const { final, jobId } = dispatched;
    const companion = ctx.game?.companion;
    const isCompanion = companion?.engine === engineMadeKnown(op) && companion?.project === final.project;

    return formatFinal(final, isCompanion, companionRecordedBy(ctx, jobId));
  } catch (error) {
    logger.error(`bridge operation ${label} failed: ${error instanceof Error ? error.message : String(error)}`);

    return `The Desktop Client Bridge could not run this operation (${label}): ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * An operation as the game's platform needs it. A Unity Engine game is a Unity player build, which must never hold the
 * Babylon Toolkit; the model cannot know that a create installs it, so the server decides.
 * @param op - The operation as the tool built it.
 * @param game - The game the turn works on.
 * @returns The operation; a Unity project created for a Unity Engine game is a plain one.
 */
function forPlatform(op: BridgeOperation, game: BridgeGame | undefined): BridgeOperation {
  return op.kind === 'unity.project' && op.action === 'create' && game?.platform === 'unity'
    ? { ...op, babylonToolkit: false }
    : op;
}

/**
 * Refuses to make a project of another editor the game's companion.
 * @param op - The operation the model asked to record as the game's companion.
 * @param game - The game the turn works on.
 * @returns The sentence, or null when the project can be this game's companion.
 */
function wrongCompanionRefusal(op: BridgeOperation, game: BridgeGame | undefined): string | null {
  const engine = engineMadeKnown(op);

  if (!game || !engine) {
    return null;
  }

  const platformEngine = COMPANION_ENGINE_BY_PLATFORM[game.platform];

  if (engine === platformEngine) {
    return null;
  }

  const whoseCompanion = platformEngine
    ? `whose companion is ${projectOfEngine(platformEngine)}`
    : 'which has no companion project';

  return `The Desktop Client Bridge refused this: this is a game on ${platformLabel(game.platform)}, ${whoseCompanion}, so ${projectOfEngine(engine)} cannot become it. Leave companion out to work in that project. Nothing ran.`;
}

/** What a job may mean for the game's companion, decided before it is sent. */
interface CompanionEffect {
  /** The user asked for the project this job opens or creates, instead of the one the game has. */
  replacesCompanion?: boolean;

  /** The job works in its target, so a game without a companion keeps that project. */
  doesWork?: boolean;
}

/**
 * The project a finished job gives the game as its companion, if it has none: the one it created or opened — also when
 * the job failed after that — or the one it did work in.
 * @param op - The operation, with the project it ran in.
 * @param result - The helper's result.
 * @param doesWork - Whether the operation is work rather than a look.
 * @param deviceId - The computer: its list says what the project is called.
 * @returns The project, or undefined when the job gives the game none.
 */
function companionFromJob(
  op: BridgeOperation,
  result: BridgeResultPayload,
  doesWork: boolean,
  deviceId: string,
): ProjectCompanion | undefined {
  const engine = engineMadeKnown(op);

  if (engine) {
    return result.project ? { engine, project: result.project } : undefined;
  }

  if (!doesWork || !result.ok || !('target' in op) || !op.target) {
    return undefined;
  }

  const { target } = op;

  return {
    engine: target.engine,
    project: listedProjectName(deviceHello(deviceId), target.engine, target.project),
  };
}

/**
 * Records the project of a finished job as the game's companion when the game should keep it, and tells the browser.
 * @param jobId - The job.
 * @param companion - The project, with its engine.
 * @param replaces - Whether the user asked for this project for this game.
 * @param ctx - The run context of the turn that sent the job.
 */
function keepCompanion(jobId: string, companion: ProjectCompanion, replaces: boolean, ctx: BridgeRunContext): void {
  const event = ctx.game && recordCompanion(ctx, ctx.game, { jobId, companion, replaces });

  if (event) {
    safeEmit(ctx.emit, event);
  }
}

/**
 * Shows the consent prompt for one operation and waits for the user's answer (D16).
 * @param op - The operation about to run.
 * @param label - The tool label, used when the operation has no text of its own.
 * @param hello - The device's latest hello: a takeover prompt reads the open editors from it.
 * @param ctx - The run context.
 * @returns A sentence for the model when nothing may run, or null when the user allowed it.
 */
async function askConsent(
  op: BridgeOperation,
  label: string,
  hello: BridgeHello | undefined,
  ctx: BridgeRunContext,
): Promise<string | null> {
  safeEmit(ctx.emit, {
    type: 'bridge-consent',
    toolCallId: ctx.toolCallId,

    // The exact operation, not the tool label — the person deciding must see what will run (T25 step 4).
    operation: describeOperation(op, hello?.unrealOpenEditors) || label,
    tier: 'consent',
    target: consentTarget(op, ctx.deviceName),
  });

  let answer: Awaited<ReturnType<typeof awaitClientToolResult>>;

  try {
    answer = await awaitClientToolResult({
      generationId: ctx.generationId,
      toolCallId: 'consent:' + ctx.toolCallId,
      userId: ctx.userId,
      abortSignal: ctx.abortSignal,
      timeoutMs: BRIDGE_CONSENT_TIMEOUT_MS,
    });
  } finally {
    // However the wait ended, the prompt must not stay on the user's screen asking about nothing.
    safeEmit(ctx.emit, { type: 'bridge-consent', toolCallId: ctx.toolCallId, closed: true });
  }

  /*
   * An unanswered prompt (timeout, Stop, the turn ending) is NOT a refusal: the relay settles it with
   * an `error` and no `result`. Telling the model "the user did not allow this" would be false — the
   * user never saw it long enough to decide.
   */
  if (answer.result === undefined) {
    return `The user did not answer the consent prompt in time (${label}); nothing ran. Ask them again if it's still needed.`;
  }

  if ((answer.result as { approved?: unknown } | null)?.approved !== true) {
    return `The user did not allow this operation (${label}). Nothing ran.`;
  }

  return null;
}

/**
 * How a dispatched job stood when the server stopped waiting: finished with the helper's result, still running on
 * the user's machine, or never run (not picked up, or refused by the helper) — each of the last two with the
 * sentence the model is told.
 */
type DispatchOutcome =
  | { status: 'finished'; jobId: string; final: BridgeResultPayload }
  | { status: 'running'; sentence: string }
  | { status: 'not-run'; sentence: string };

/**
 * Records a job, hands it to the device's helper and waits for it: 30 s for the pickup, then 60 s for the result.
 * A successful `unreal.tools` listing also fills the project's tool catalog (D-P3), and a job that ends records the
 * game's companion when it gives it one.
 * @param op - The operation, already validated, tiered and (when asked) consented to.
 * @param label - The tool label recorded on the job row.
 * @param tier - The operation's tier, recorded on the job row.
 * @param ctx - The run context.
 * @param effect - What the job may mean for the game's companion; nothing for the bridge's own listing.
 * @returns How the job stood when the wait ended.
 */
async function dispatchAndWait(
  op: BridgeOperation,
  label: string,
  tier: BridgeTier,
  ctx: BridgeRunContext,
  { replacesCompanion = false, doesWork = false }: CompanionEffect = {},
): Promise<DispatchOutcome> {
  // Read before the job is recorded, so `queued` is only ever announced for a job already in the queue.
  const allowScripts = await readAllowScripts(ctx.deviceId, ctx.context);
  const jobId = mintId('brg');
  const store = getBridgeStore(ctx.context);

  await store.putJob({
    id: jobId,
    userId: ctx.userId,
    projectId: ctx.projectId,
    deviceId: ctx.deviceId,
    operation: label,
    tier,
    status: 'queued',
    started: false,
    createdAt: new Date().toISOString(),
  });
  safeEmit(ctx.emit, { type: 'bridge-job', jobId, status: 'queued', label });

  const handle = enqueueBridgeJob({
    deviceId: ctx.deviceId,
    userId: ctx.userId,
    generationId: ctx.generationId,
    dispatch: {
      jobId,
      op,
      allowScripts, // D58 — the device's switch; the helper refuses a model-supplied script when false
      consentGranted: tier === 'consent',
    },
    onEvent: makeOnEvent({
      jobId,
      label,
      context: ctx.context,
      emit: ctx.emit,
      onFinal: (result) => {
        const companion = companionFromJob(op, result, doesWork, ctx.deviceId);

        if (companion) {
          keepCompanion(jobId, companion, replacesCompanion, ctx);
        }
      },
    }),
  });

  const started = await handle.waitStarted(BRIDGE_PICKUP_TIMEOUT_MS, ctx.abortSignal);

  if (!started) {
    const cancelled = cancelBridgeJob(jobId, ctx.userId);

    // It started in the gap between the timer and this line: wait for the result.
    if (cancelled !== 'signalled') {
      await markNotStarted(jobId, 'cancelled', 'not picked up', ctx.context);
      safeEmit(ctx.emit, { type: 'bridge-job', jobId, status: 'cancelled', label });

      return {
        status: 'not-run',
        sentence:
          'The Desktop Client Bridge helper did not pick up the job within 30 s. Nothing ran. Ask the user to check the helper is running.',
      };
    }
  }

  const final = await handle.waitFinal(BRIDGE_SYNC_WAIT_MS, ctx.abortSignal);

  if (final === 'refused') {
    const row = await settledRow(jobId, ctx.context);

    return {
      status: 'not-run',
      sentence: `The Desktop Client Bridge helper refused to run this: ${row?.error ?? 'no reason given'}. Nothing ran.`,
    };
  }

  if (final === null) {
    return {
      status: 'running',
      sentence: `Still running on the user's machine as job ${jobId}. Call bridge_job with action "wait" and jobId "${jobId}" to wait for it (up to 90 s per call).`,
    };
  }

  if (op.kind === 'unreal.tools' && op.target && final.ok) {
    rememberListing({ deviceId: ctx.deviceId, project: op.target.project }, final.text);
  }

  // The result reaches this line before its event is handled: the answer says what the game's companion is by then.
  await settledRow(jobId, ctx.context);

  return { status: 'finished', jobId, final };
}

/*
 * ---------------------------------------------------------------------------------------------
 * Unreal (unreal-engine-control T7)
 * ---------------------------------------------------------------------------------------------
 */

/** The label of the listing a catalog miss runs before an `unreal.call` (D-P3). */
const CATALOG_LISTING_LABEL = 'unreal_tools (listing the editor tools first)';

/**
 * Refuses an Unreal operation the device's engines cannot run, before any job: creating a companion project with
 * no usable engine, packaging on an engine without the Wasm platform (`WASM_MISSING_WARNING`), and packaging with
 * `release` or `mobile` on a helper that would ignore them (`UNREAL_PACKAGE_OPTIONS_MISSING`).
 * @param op - An `unreal.*` operation.
 * @param hello - The device's latest hello.
 * @param computerName - The paired computer's name, for the "no engine" sentence.
 * @returns The refusal sentence, or null when the operation may go on.
 */
export function unrealEngineRefusal(
  op: UnrealOperation,
  hello: BridgeHello | undefined,
  computerName: string,
): string | null {
  const needsEngine = (op.kind === 'unreal.project' && op.action === 'create') || op.kind === 'unreal.package';

  if (!needsEngine) {
    return null;
  }

  const engine = unrealEngineFor(hello, op.target?.project);

  if (!engine) {
    return noUsableUnrealEngineSentence(computerName);
  }

  if (op.kind === 'unreal.package' && !engine.hasWasmPlatform) {
    return `The Desktop Client Bridge refused this: ${WASM_MISSING_WARNING(launcherVersion(engine.version))} Nothing was packaged.`;
  }

  if (op.kind === 'unreal.package' && (op.release || op.mobile) && !hello?.unrealPackageOptions) {
    return `The Desktop Client Bridge refused this: ${UNREAL_PACKAGE_OPTIONS_MISSING}`;
  }

  return null;
}

/**
 * The full name of the editor tool an `unreal.call` reaches: the tool itself, or the one a `call_tool` names.
 * The discovery meta-tools need no catalog entry.
 * @param op - The call.
 * @returns The tool to look up, or undefined when none is needed.
 */
function catalogTargetOf(op: UnrealCallOperation): string | undefined {
  if (UNREAL_DISCOVERY_META_TOOLS.includes(op.tool)) {
    return undefined;
  }

  return op.tool === UNREAL_CALL_TOOL ? innerToolName(op.arguments) : op.tool;
}

/**
 * Makes sure the project's catalog can tier an `unreal.call` (D-P3): drops a catalog listed from an older editor
 * session, and on a miss lists the editor's tools first, as its own job. A call refused by its toolset alone (a
 * shell or file-system tool) lists nothing.
 * @param op - The call, with the project whose editor it reaches.
 * @param ctx - The run context.
 * @returns The access-mode lookup to tier with, or a sentence for the model when the call cannot go on.
 */
async function prepareUnrealCatalog(
  op: UnrealCallOperation,
  ctx: BridgeRunContext,
): Promise<UnrealAccessModeLookup | string> {
  const project = op.target?.project ?? '';
  const editor: UnrealEditorKey = { deviceId: ctx.deviceId, project };

  syncUnrealCatalogSession(editor, findKnownProject(deviceHello(ctx.deviceId), 'unreal', project)?.editor?.sessionId);

  const calledTool = catalogTargetOf(op);

  // A tool refused by its toolset is refused whatever its access mode: no listing is needed to say so.
  const refusedByName = classifyUnrealTool({ name: op.tool, arguments: op.arguments }).tier === 'refused';

  if (calledTool === undefined || refusedByName || lookupUnrealTool(editor, calledTool)) {
    return unrealAccessModeLookup(editor);
  }

  // Only the called tool's toolset: a whole-editor listing may be too long and come back as a toolset summary.
  const toolset = toolsetOf(calledTool);
  const listingOp: BridgeOperation = {
    kind: 'unreal.tools',
    target: op.target,
    ...(toolset ? { toolset } : {}),
  };
  const listing = await dispatchAndWait(listingOp, CATALOG_LISTING_LABEL, 'allowed', ctx);

  if (listing.status === 'not-run') {
    return listing.sentence;
  }

  // A listing still running leaves the catalog without the tool: the call is tiered without it, which asks first.
  if (listing.status === 'running') {
    return unrealAccessModeLookup(editor);
  }

  if (!listing.final.ok) {
    return `The Desktop Client Bridge could not list the Unreal Editor's tools before calling ${op.tool}, so nothing ran:\n${listing.final.text}`;
  }

  /*
   * Only a full listing proves the tool is missing. A summary names toolsets only, and unreadable text proves
   * nothing: then the call is tiered without the catalog, which asks first.
   */
  const parsedListing = parseUnrealToolListing(listing.final.text);
  const listedInFull = parsedListing !== null && parsedListing.summarized !== true;

  if (listedInFull && !lookupUnrealTool(editor, calledTool)) {
    return `The Desktop Client Bridge refused this: the Unreal Editor has no tool named "${calledTool}". Call unreal_tools to list its tools and use the exact name.`;
  }

  return unrealAccessModeLookup(editor);
}

/**
 * Fills a project's catalog from the text of a successful `unreal.tools` job. Unparseable text is logged, not fatal.
 * @param editor - The computer and the project the listing came from.
 * @param text - The job's result text.
 */
function rememberListing(editor: UnrealEditorKey, text: string): void {
  const listing = parseUnrealToolListing(text);

  if (!listing) {
    logger.warn(`unreal.tools on ${editor.deviceId} returned no tool listing the catalog can read`);
    return;
  }

  rememberUnrealTools(editor, listing);
}

/**
 * The result of a job this call waited for but did not send. An earlier turn may have sent it, so the companion it
 * recorded is given to this turn first.
 * @param jobId - The job.
 * @param final - Its result.
 * @param ctx - The run context of this turn.
 * @returns The answer for the model.
 */
async function finalOfEarlierJob(
  jobId: string,
  final: BridgeResultPayload,
  ctx: Omit<BridgeRunContext, 'toolCallId'>,
): Promise<BridgeToolOutcome> {
  const row = await settledRow(jobId, ctx.context);
  const event = ctx.game && catchUpCompanion(ctx, ctx.game);

  if (event) {
    safeEmit(ctx.emit, event);
  }

  const companion = ctx.game?.companion;

  // The job's label starts with its tool, which says the editor: two editors may have a project of the same name.
  const isCompanion =
    companion?.project === final.project && Boolean(row?.operation.startsWith(`${companion?.engine}_project`));

  return formatFinal(final, isCompanion, companionRecordedBy(ctx, jobId));
}

export async function jobControl(
  action: 'status' | 'wait' | 'cancel',
  jobId: string,
  maxSeconds: number,
  ctx: Omit<BridgeRunContext, 'toolCallId'>,
): Promise<BridgeToolOutcome> {
  try {
    switch (action) {
      case 'status': {
        const row = await ownedRow(jobId, ctx.userId, ctx.context);

        if (!row) {
          return notFound(jobId);
        }

        /* A note shows only the start of a long output; the relay still holds all of it for a few minutes. */
        const held = row.reportedAt ? await getJobHandle(jobId, ctx.userId)?.waitFinal(0) : null;

        return held && held !== 'refused' ? finalOfEarlierJob(jobId, held, ctx) : formatRow(row);
      }

      case 'wait': {
        const handle = getJobHandle(jobId, ctx.userId);

        if (!handle) {
          const row = await ownedRow(jobId, ctx.userId, ctx.context);
          return row ? formatRow(row) : notFound(jobId);
        }

        const seconds = Number.isFinite(maxSeconds) && maxSeconds > 0 ? maxSeconds : BRIDGE_JOB_WAIT_MAX_S;
        const final = await handle.waitFinal(Math.min(seconds, BRIDGE_JOB_WAIT_MAX_S) * 1000, ctx.abortSignal);

        if (final === 'refused') {
          const row = await settledRow(jobId, ctx.context);
          return row ? formatRow(row) : notFound(jobId);
        }

        if (final === null) {
          // A job cancelled while we waited resolves null too — report the settled row, not "running".
          const row = await ownedRow(jobId, ctx.userId, ctx.context);

          if (row && isTerminal(row)) {
            return formatRow(row);
          }

          return `Job ${jobId} is still running. Call bridge_job wait again.`;
        }

        return finalOfEarlierJob(jobId, final, ctx);
      }

      case 'cancel': {
        const outcome = cancelBridgeJob(jobId, ctx.userId);

        if (outcome === 'dropped') {
          await markNotStarted(jobId, 'cancelled', 'cancelled by the agent', ctx.context);
          return `Job ${jobId} was cancelled before it started. Nothing ran.`;
        }

        if (outcome === 'signalled') {
          return `Job ${jobId} had already started on the user's machine; a cancel was sent to the helper.`;
        }

        const row = await ownedRow(jobId, ctx.userId, ctx.context);

        if (!row) {
          return notFound(jobId);
        }

        if (!isTerminal(row) && !row.started) {
          // The relay no longer holds it (e.g. a server restart): it can never run, so settle it.
          await markNotStarted(jobId, 'cancelled', 'cancelled by the agent', ctx.context);
          return `Job ${jobId} was cancelled before it started. Nothing ran.`;
        }

        return `Job ${jobId} is already ${row.status}; there is nothing to cancel.`;
      }

      default:
        return `Unknown bridge_job action "${String(action)}". Use status, wait or cancel.`;
    }
  } catch (error) {
    logger.error(`bridge_job ${action} ${jobId} failed: ${error instanceof Error ? error.message : String(error)}`);
    return `The Desktop Client Bridge could not ${action} job ${jobId}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The device's Allow scripts switch (D58). A store failure is OFF — a script never runs on a guess. */
async function readAllowScripts(deviceId: string, context: unknown): Promise<boolean> {
  try {
    return isScriptsAllowed(await getBridgeStore(context).getDevice(deviceId));
  } catch (error) {
    logger.warn(
      `Could not read Allow scripts for ${deviceId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Turn-level helpers (proxy wiring)
 * ---------------------------------------------------------------------------------------------
 */

/**
 * The Desktop Client Bridge as one turn sees it: whether the bridge is on, and which paired device (if any) the
 * turn may drive, with that device's latest hello while it is online. Read by both engines (D-P1).
 */
export interface BridgeTurn {
  state: 'none' | 'disabled' | 'offline' | 'online';
  device?: BridgeDeviceRow;
  hello?: BridgeHello;
}

/**
 * Which paired device (if any) this turn may drive (D54 — there is no project link). The user's
 * present, non-revoked devices are candidates and the most recently seen one wins; with devices but none
 * present the turn is `offline`; with none it is `none`. Offered only on turns with a project, because a
 * job is recorded under the project id.
 */
export async function resolveBridgeTurn(input: {
  user: { id: string };
  projectId?: string;
  context: unknown;
}): Promise<BridgeTurn> {
  if (!input.projectId) {
    return { state: 'none' };
  }

  if (!isBridgeEnabled(input.context)) {
    return { state: 'disabled' };
  }

  try {
    const picked = pickBridgeDevice(await getBridgeStore(input.context).listDevices(input.user.id), input.user.id);

    if (picked.state === 'online') {
      return { ...picked, hello: deviceHello(picked.device.id) ?? picked.device.capabilities };
    }

    return picked;
  } catch (error) {
    // A store outage must not take the turn down — the bridge is simply not offered.
    logger.warn(`resolveBridgeTurn failed: ${error instanceof Error ? error.message : String(error)}`);
    return { state: 'none' };
  }
}

/**
 * THE device rule (D54), shared by the turn and the panel so they can never disagree: revoked rows and
 * other users' rows are ignored; the most recently seen PRESENT device wins (`online`); with devices but
 * none present, the most recently seen one is reported (`offline`); with none, `none`.
 */
export function pickBridgeDevice(
  rows: BridgeDeviceRow[],
  userId: string,
): { state: 'none' } | { state: 'online' | 'offline'; device: BridgeDeviceRow } {
  const devices = rows.filter((device) => !device.revokedAt && device.userId === userId);

  if (devices.length === 0) {
    return { state: 'none' };
  }

  const present = devices
    .filter((device) => isDevicePresent(device.id))
    .sort((a, b) => deviceLastSeen(b.id) - deviceLastSeen(a.id))[0];

  if (present) {
    return { state: 'online', device: present };
  }

  return { state: 'offline', device: [...devices].sort((a, b) => storedLastSeen(b) - storedLastSeen(a))[0] };
}

/** The stored last-seen (or, never seen, the pairing time) as epoch ms; unparseable → 0. */
function storedLastSeen(device: BridgeDeviceRow): number {
  const seen = Date.parse(device.lastSeenAt ?? device.createdAt);

  return Number.isFinite(seen) ? seen : 0;
}
