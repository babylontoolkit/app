/**
 * A finished desktop job's output on whole turns of the legacy engine: kept until the provider has ANSWERED the
 * request that carries it, then emptied. This engine keeps no session, so a turn that fails takes its note with
 * it — the job must be reported again by the next one.
 *
 * The AI SDK's `streamText` is the only thing replaced: each test scripts the parts it streams.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsGenerationStore, setGenerationStore } from '~/lib/.server/billing/generations';
import { FsLedger, setLedger } from '~/lib/.server/billing/ledger';
import { resetJobClaimsForTests } from '~/lib/.server/bridge/finished-jobs';
import { resetBridgeRelayForTests } from '~/lib/.server/bridge/relay';
import { FsBridgeStore, setBridgeStore, type BridgeJobRow } from '~/lib/.server/bridge/store';
import { FsChatIndex, setChatIndex } from '~/lib/.server/projects/chat-index';
import { FsProjectStore, setProjectStore } from '~/lib/.server/projects/store';
import { setPromptStore, type PromptStore } from '~/lib/.server/prompt/store';
import type { AuthUser } from '~/lib/.server/supabase/auth';
import { runAgentGeneration } from './proxy';

type Part = { type: string; textDelta?: string; error?: Error };

/** The provider: what it streams for each request, and the requests it was sent. */
const provider = vi.hoisted(() => ({
  answers: [] as Array<() => Part[]>,
  requests: [] as string[],
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  streamText: (request: { messages: unknown }) => {
    provider.requests.push(JSON.stringify(request.messages));

    const parts = (provider.answers.shift() ?? (() => []))();

    return {
      fullStream: (async function* () {
        yield* parts;
      })(),
      steps: Promise.resolve([{ toolCalls: [], usage: { promptTokens: 10, completionTokens: 5 } }]),
      finishReason: Promise.resolve('stop'),
      response: Promise.resolve({ messages: [] }),
    };
  },
}));

const PROJECT = 'prj_job_output';
const OUTPUT = 'Exported Level1.gltf';
const USER = {
  id: '55555555-5555-4555-8555-555555555555',
  email: 'dev@example.com',
  emailVerified: true,
  displayName: 'Dev',
  isAdmin: false,
} as AuthUser;

const ENV = {
  ANTHROPIC_API_KEY: 'test-key-not-real',
  LLM_MODEL: 'claude-sonnet-5-5',
  LLM_PROVIDER: 'Anthropic',
  AUTO_MODEL_SELECT: 'false',
  BILLING_ENFORCED: 'false',
  CREDIT_UNIT_COST_USD: '0.01',
  CREDIT_MARGIN: '4',
  AGENT_TOOL_LOOP: 'true',
  DESKTOP_CLIENT_BRIDGE_ENABLED: 'true',
};

/** The SDK opens a step the moment anything arrives, an error included. */
const STEP_START: Part = { type: 'step-start' };
const overloaded = () => [STEP_START, { type: 'error', error: new Error('529 overloaded') }];
const answered = () => [STEP_START, { type: 'text-delta', textDelta: 'It exported.' }, { type: 'step-finish' }];
const brokenMidway = () => [
  STEP_START,
  { type: 'text-delta', textDelta: 'It ' },
  { type: 'error', error: new Error('the answer broke') },
];

let tmp: string;
let store: FsBridgeStore;

/** Stores a finished job whose output no turn has reported yet. */
async function finishJob(): Promise<BridgeJobRow> {
  const now = new Date().toISOString();
  const row: BridgeJobRow = {
    id: 'brg_1',
    userId: USER.id,
    projectId: PROJECT,
    deviceId: 'dev_1',
    operation: 'unity_command bt_export_level',
    tier: 'allowed',
    status: 'succeeded',
    started: true,
    resultText: OUTPUT,
    createdAt: now,
    finishedAt: now,
  };
  await store.putJob(row);

  return row;
}

/** Runs one whole turn, and returns the error it ended with. */
async function runTurn(): Promise<Error | undefined> {
  const generation = await runAgentGeneration({
    messages: [{ id: randomUUID(), role: 'user', content: 'what did the export say?' }],
    files: {},
    chatId: randomUUID(),
    projectId: PROJECT,
    user: USER,
    context: {},
  });

  try {
    for await (const chunk of generation.textStream) {
      void chunk;
    }

    return undefined;
  } catch (error) {
    return error as Error;
  }
}

beforeEach(async () => {
  Object.entries(ENV).forEach(([key, value]) => vi.stubEnv(key, value));
  provider.answers.length = 0;
  provider.requests.length = 0;

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-job-output-'));
  setLedger(new FsLedger(path.join(tmp, 'ledger')));
  setGenerationStore(new FsGenerationStore(path.join(tmp, 'generations')));
  setChatIndex(new FsChatIndex(path.join(tmp, 'chats')));
  setProjectStore(new FsProjectStore(path.join(tmp, 'projects')));
  setPromptStore({
    getActive: async () => ({ id: 'pv_test', content: 'You build games.', onDemand: {}, declarations: {} }),
    list: async () => [],
    readOnDemand: async () => null,
  } as unknown as PromptStore);

  store = new FsBridgeStore(path.join(tmp, 'bridge'));
  setBridgeStore(store);
  resetBridgeRelayForTests();
  resetJobClaimsForTests();
  await store.putDevice({
    id: 'dev_1',
    userId: USER.id,
    name: 'Studio Mac',
    os: 'darwin',
    tokenHash: 'hash',
    createdAt: '2026-10-01T00:00:00.000Z',
  });
});

afterEach(async () => {
  resetBridgeRelayForTests();
  setBridgeStore(null);
  setLedger(undefined);
  setGenerationStore(undefined);
  setChatIndex(undefined);
  setProjectStore(undefined);
  setPromptStore(undefined);
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('a finished job on a legacy-engine turn', () => {
  it('the provider refuses every attempt → the output is untouched, and the next turn reports it', async () => {
    const job = await finishJob();

    provider.answers.push(...Array.from({ length: 10 }, () => overloaded));
    expect((await runTurn())?.message).toContain('529 overloaded');
    expect(provider.requests[0], 'the refused request carried it').toContain(OUTPUT);
    expect(await store.getJob(job.id)).toEqual(job);

    provider.answers.length = 0;
    provider.requests.length = 0;
    provider.answers.push(answered);
    expect(await runTurn()).toBeUndefined();
    expect(provider.requests[0]).toContain(OUTPUT);
    await vi.waitFor(async () => expect((await store.getJob(job.id))?.resultText).toBeUndefined());
  });

  it('the provider answers → reported once and emptied', async () => {
    const job = await finishJob();

    provider.answers.push(answered, answered);
    expect(await runTurn()).toBeUndefined();
    await vi.waitFor(async () => expect((await store.getJob(job.id))?.reportedAt).toBeTruthy());
    expect((await store.getJob(job.id))?.resultText).toBeUndefined();

    await runTurn();
    expect(provider.requests.map((request) => request.includes(OUTPUT))).toEqual([true, false]);
  });

  it('the answer breaks halfway → the turn took its note with it, so the job is reported again', async () => {
    const job = await finishJob();

    provider.answers.push(...Array.from({ length: 10 }, () => brokenMidway));
    expect(await runTurn()).toBeInstanceOf(Error);
    expect(await store.getJob(job.id)).toEqual(job);

    provider.answers.length = 0;
    provider.requests.length = 0;
    provider.answers.push(answered);
    await runTurn();
    expect(provider.requests[0]).toContain(OUTPUT);
  });
});
