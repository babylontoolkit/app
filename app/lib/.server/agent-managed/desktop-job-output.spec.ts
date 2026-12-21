/**
 * A finished desktop job's output on whole managed turns: kept until the session has ACCEPTED the message that
 * carries it, then emptied. The provider does refuse a message now and then ("529 overloaded"), and output
 * emptied before that was gone while the job claimed to have been reported.
 *
 * Everything is real except Anthropic (a scripted session) and the user's computer (a paired row, no helper).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsGenerationStore, setGenerationStore } from '~/lib/.server/billing/generations';
import { FsLedger, setLedger } from '~/lib/.server/billing/ledger';
import { resetJobClaimsForTests } from '~/lib/.server/bridge/finished-jobs';
import { resetBridgeRelayForTests, touchDevice } from '~/lib/.server/bridge/relay';
import { FsBridgeStore, setBridgeStore, type BridgeJobRow } from '~/lib/.server/bridge/store';
import { FsChatIndex, setChatIndex } from '~/lib/.server/projects/chat-index';
import { FsProjectStore, setProjectStore } from '~/lib/.server/projects/store';
import { setPromptStore, type PromptStore } from '~/lib/.server/prompt/store';
import { setObjectStore, type ObjectStore } from '~/lib/.server/storage';
import type { AuthUser } from '~/lib/.server/supabase/auth';
import { setManagedClientForTests } from './config';
import { runManagedGeneration } from './engine';
import { createFakeManagedClient, type FakeClient } from './fake-session.testkit';
import { FsManagedOrphanStore, setManagedOrphanStore } from './orphans';
import type { ManagedAgentRecord } from './record';
import { waitForDetachTails } from './settle';

const MODEL = 'claude-sonnet-5-5';
const PROJECT = 'prj_job_output';
const OUTPUT = 'Exported Level1.gltf';
const USER = {
  id: '44444444-4444-4444-8444-444444444444',
  email: 'dev@example.com',
  emailVerified: true,
  displayName: 'Dev',
  isAdmin: false,
} as AuthUser;

const RECORD: ManagedAgentRecord = {
  key: `${MODEL}:medium`,
  agentId: 'agent_1',
  agentVersion: 3,
  hash: 'h',
  agentHash: 'ah',
  environmentId: 'env_1',
  model: MODEL,
  effort: 'medium',
  referenceSha: 'abc',
  referenceFiles: [],
  skills: [],
  provisionedAt: '2026-10-01T00:00:00Z',
};

const ENV = {
  ANTHROPIC_API_KEY: 'test-key-not-real',
  LLM_MODEL: MODEL,
  LLM_PROVIDER: 'Anthropic',
  MANAGED_AGENT_EFFORT: 'medium',
  MANAGED_SESSION_HOUR_USD: '0.08',
  BILLING_ENFORCED: 'false',
  CREDIT_UNIT_COST_USD: '0.01',
  CREDIT_MARGIN: '4',
  AGENT_TURN_MAX_CREDITS: '1000',
  MANAGED_SUPERSEDE_WAIT_MS: '50',
  MANAGED_DETACH_SETTLE_WAIT_MS: '50',
  MANAGED_DETACH_SETTLE_POLL_MS: '5',
  DESKTOP_CLIENT_BRIDGE_ENABLED: 'true',
};

type SendParams = { events: Array<{ type: string }> };

let tmp: string;
let store: FsBridgeStore;
let fake: FakeClient;
let chatId: string;

/** An object store that keeps nothing on disk. */
function memoryStore(): ObjectStore {
  return {
    backend: 'filesystem',
    put: async () => undefined,
    get: async () => null,
    delete: async () => undefined,
    list: async () => [],
  };
}

/** Stores a finished job whose output no turn has reported yet. */
async function finishJob(): Promise<BridgeJobRow> {
  const now = new Date().toISOString();
  const row: BridgeJobRow = {
    id: 'brg_1',
    userId: USER.id,
    projectId: PROJECT,
    deviceId: 'dev_1',
    operation: 'unity_command bt export_level',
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

/** Makes the session refuse the next event of one type, as a busy provider does. */
function refuseNext(eventType: string, onRefused: () => void = () => undefined): void {
  const events = fake.client.beta.sessions.events as unknown as {
    send: (id: string, params: SendParams) => Promise<unknown>;
  };
  const accept = events.send;

  events.send = async (id, params) => {
    if (params.events[0].type !== eventType) {
      return accept(id, params);
    }

    events.send = accept;
    onRefused();
    throw new Error('529 overloaded');
  };
}

/** Runs one whole turn of the chat, and returns the error it ended with. */
async function runTurn(abortSignal?: AbortSignal): Promise<Error | undefined> {
  const generation = await runManagedGeneration({
    messages: [{ id: randomUUID(), role: 'user', content: 'what did the export say?' }],
    files: {},
    chatId,
    projectId: PROJECT,
    user: USER,
    context: {},
    abortSignal,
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

/** Everything the session accepted of one event type, as text. */
const accepted = (eventType: string): string[] =>
  fake.sends.flatMap((send) => send.events.filter((event) => event.type === eventType).map((e) => JSON.stringify(e)));

beforeEach(async () => {
  Object.entries(ENV).forEach(([key, value]) => vi.stubEnv(key, value));

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'managed-job-output-'));
  setLedger(new FsLedger(path.join(tmp, 'ledger')));
  setGenerationStore(new FsGenerationStore(path.join(tmp, 'generations')));
  setChatIndex(new FsChatIndex(path.join(tmp, 'chats')));
  setPromptStore({
    getActive: async () => ({ id: 'pv_test', managedAgents: { [RECORD.key]: RECORD } }),
    list: async () => [],
  } as unknown as PromptStore);
  setObjectStore(memoryStore());
  setManagedOrphanStore(new FsManagedOrphanStore(path.join(tmp, 'orphans')));
  setProjectStore(new FsProjectStore(path.join(tmp, 'projects')));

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

  fake = createFakeManagedClient(async (api) => {
    api.emit({ type: 'agent.message', content: [{ type: 'text', text: 'It exported.' }] });
    api.endTurn();
  });
  setManagedClientForTests(fake.client);
  chatId = randomUUID();
});

afterEach(async () => {
  await waitForDetachTails();
  resetBridgeRelayForTests();
  setBridgeStore(null);
  setManagedClientForTests(undefined);
  setLedger(undefined);
  setGenerationStore(undefined);
  setChatIndex(undefined);
  setPromptStore(undefined);
  setObjectStore(undefined);
  setManagedOrphanStore(undefined);
  setProjectStore(undefined);
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('a finished job on a managed turn', () => {
  it('the send fails → the output is untouched, and the next turn reports it', async () => {
    const job = await finishJob();

    refuseNext('user.message');
    expect((await runTurn())?.message).toContain('529 overloaded');
    expect(accepted('user.message')).toEqual([]);
    expect(await store.getJob(job.id)).toEqual(job);

    expect(await runTurn()).toBeUndefined();
    expect(accepted('user.message')).toHaveLength(1);
    expect(accepted('user.message')[0]).toContain(OUTPUT);
    await vi.waitFor(async () => expect((await store.getJob(job.id))?.resultText).toBeUndefined());
  });

  it('the send is accepted → reported once and emptied, even when the turn fails after that', async () => {
    const job = await finishJob();

    fake.script = async (api) => {
      /* An empty answer fails the turn, but the session has the message in its history. */
      api.endTurn();
    };
    expect(await runTurn()).toBeInstanceOf(Error);
    await vi.waitFor(async () => expect((await store.getJob(job.id))?.reportedAt).toBeTruthy());
    expect((await store.getJob(job.id))?.resultText).toBeUndefined();

    await runTurn();
    expect(accepted('user.message').map((message) => message.includes(OUTPUT))).toEqual([true, false]);
  });

  it('a `bridge_job` answer that never reached the session → the output is untouched, and the next turn reports it', async () => {
    touchDevice('dev_1', undefined);

    const tab = new AbortController();

    fake.script = async (api) => {
      /* Finished during the turn, so this turn's note did not carry it. */
      await finishJob();
      await api.callTool('bridge_job', { action: 'status', jobId: 'brg_1' });
      api.endTurn();
    };
    refuseNext('user.custom_tool_result', () => tab.abort());

    await runTurn(tab.signal);
    expect(accepted('user.custom_tool_result')).toEqual([]);
    expect(await store.getJob('brg_1')).toMatchObject({ resultText: OUTPUT });
    expect((await store.getJob('brg_1'))?.reportedAt).toBeUndefined();

    fake.script = async (api) => {
      api.emit({ type: 'agent.message', content: [{ type: 'text', text: 'It exported.' }] });
      api.endTurn();
    };
    await runTurn();
    expect(accepted('user.message').at(-1)).toContain(OUTPUT);
  });

  it('a `bridge_job` answer the session took leaves the stored output alone too', async () => {
    touchDevice('dev_1', undefined);

    fake.script = async (api) => {
      await finishJob();
      await api.callTool('bridge_job', { action: 'status', jobId: 'brg_1' });
      api.emit({ type: 'agent.message', content: [{ type: 'text', text: 'It exported.' }] });
      api.endTurn();
    };

    expect(await runTurn()).toBeUndefined();
    expect(accepted('user.custom_tool_result')[0]).toContain(OUTPUT);
    expect(await store.getJob('brg_1')).toMatchObject({ resultText: OUTPUT });
  });
});
