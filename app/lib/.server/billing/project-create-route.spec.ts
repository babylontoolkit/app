/**
 * The flat New Project charge, end to end through the route that takes it and the delete that keeps it
 * (§4.4a, §4.6, migration 0015, `spec/fail-loud.md`).
 *
 * `project-create.spec.ts` pins the pure decision and the config; this file pins the WIRING, which is
 * where every failure of this feature is silent and costs money in one direction or the other:
 *
 * - **A refusal that leaves a row behind** is a free project — nothing downstream ever notices an
 *   unpaid project, and the user cannot tell. So the refusal is asserted as a PROPERTY of the whole
 *   system after the call ("zero project rows, zero ledger rows"), never as a status code alone.
 * - **A debit that lands without the project** is the same bug facing the other way: the user paid for
 *   nothing. The route's rollback path (`debitProjectCreate` throwing because a concurrent debit drained
 *   the balance between the quote and the debit) is driven here with a ledger that refuses.
 * - **A delete that gives the charge back** hands out the private starter for free: create, keep the files,
 *   delete, repeat (owner, 2026-12-12). So a delete must move no money, built or not.
 *
 * ⚠️ The `oauth.spec.ts` trap: `env()` falls back to `process.env` and vitest loads `.env.local`, so
 * every assertion about the price or about enforcement scrubs the WHOLE precedence chain first —
 * `.env.example` actively tells operators to set `PROJECT_CREATE_CREDITS`, so a developer who followed
 * it would otherwise fail these locally with CI green.
 *
 * Route specs live BESIDE the code they exercise, never in `app/routes/` — Remix compiles a spec file
 * there as a route and every request 500s.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsObjectStore } from '~/lib/.server/storage/store';
import { setObjectStore } from '~/lib/.server/storage';
import { saveLastKnownGood } from '~/lib/.server/templates/last-known-good';
import { platformOrDefault } from '~/lib/registry/platforms';
import { FsChatIndex, setChatIndex } from '~/lib/.server/projects/chat-index';
import { FsProjectStore, setProjectStore } from '~/lib/.server/projects/store';
import { FsLedger, setLedger, type Ledger } from './ledger';
import { FsGenerationStore, setGenerationStore } from './generations';
import { projectCreateNote } from './project-create-service';

const USER = { id: 'user-1', email: 'a@example.com', emailVerified: true } as const;

vi.mock('~/lib/.server/supabase/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireVerifiedUser: async () => USER,
  requireUser: async () => USER,
}));

/**
 * Mocked, not driven: `~/lib/.server/sandbox/service` imports `@codesandbox/sdk` at module scope, so an
 * unmocked route import drags the vendor SDK (and its API key requirement) into a test about money.
 */
vi.mock('~/lib/.server/sandbox/service', () => ({
  deleteSandbox: async () => undefined,
}));

/**
 * The full precedence chain that can reach the creation price and the enforcement flag. Scrubbing only
 * the variable under test is the failure `billing.spec.ts` records twice.
 */
const SCRUBBED_ENV = [
  'PROJECT_CREATE_CREDITS',
  'BILLING_ENFORCED',

  /* The retired predecessor — `getBillingConfig` THROWS when it is set (§4.4a). */
  'CREATION_FLAT_CREDITS',
] as const;

const PRICE = 100;

let tmp: string;
let ledger: FsLedger;
let projects: FsProjectStore;
let generations: FsGenerationStore;

/** Enforced billing at the default price — the state in which the charge is real. */
const enforced = () => {
  vi.stubEnv('BILLING_ENFORCED', 'true');
  vi.stubEnv('PROJECT_CREATE_CREDITS', String(PRICE));
};

const grant = async (credits: number) => {
  await ledger.append({ userId: USER.id, delta: credits, reason: 'grant' });
};

const createProject = async (name = 'Kart Racer') => {
  const { action } = await import('~/routes/api.projects');

  return action({
    request: new Request('https://app.example.com/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, templateId: 'racing' }),
    }),
    params: {},
    context: {},
  } as never);
};

const deleteProject = async (projectId: string) => {
  const { action } = await import('~/routes/api.projects.$projectId');

  return action({
    request: new Request('https://app.example.com/api/projects/p', { method: 'DELETE' }),
    params: { projectId },
    context: {},
  } as never);
};

const rows = async () => ledger.list(USER.id, 500);
const rowsWithReason = async (reason: string) => (await rows()).filter((r) => r.reason === reason);

beforeEach(async () => {
  for (const key of SCRUBBED_ENV) {
    vi.stubEnv(key, undefined as unknown as string);
  }

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'project-create-route-'));

  ledger = new FsLedger(path.join(tmp, 'ledger'));
  setLedger(ledger);

  projects = new FsProjectStore(path.join(tmp, 'projects'));
  setProjectStore(projects);

  generations = new FsGenerationStore(path.join(tmp, 'generations'));
  setGenerationStore(generations);

  /*
   * Both storage seams, or the DELETE path writes into the developer's real `.data/`.
   */
  const objects = new FsObjectStore(path.join(tmp, 'objects'));
  setObjectStore(objects);

  // A create is refused before the quote unless its platform's starter is stored.
  await saveLastKnownGood(objects, platformOrDefault('babylonjs').starter_repo, [
    { name: 'package.json', path: 'package.json', content: '{}' },
  ]);
  setChatIndex(new FsChatIndex(path.join(tmp, 'index')));
});

afterEach(async () => {
  setLedger(undefined);
  setGenerationStore(undefined);
  setProjectStore(undefined);
  setObjectStore(undefined);
  setChatIndex(undefined);
  await fs.rm(tmp, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('POST /api/projects — refused because the balance cannot cover the price', () => {
  beforeEach(async () => {
    enforced();
    await grant(PRICE - 1); // One credit short: the boundary is inclusive, so this is the first refusal.
  });

  it('402s and NAMES the price, so the user knows how many credits to buy', async () => {
    const response = await createProject();

    expect(response.status).toBe(402);

    const body = (await response.json()) as { message: string; balance: number; isRetryable: boolean };

    expect(body.message).toContain(String(PRICE));
    expect(body.message).toContain(String(PRICE - 1));

    // Retrying with the same balance would refuse identically — telling the client otherwise is a loop.
    expect(body.isRetryable).toBe(false);
    expect(body.balance).toBe(PRICE - 1);
  });

  /*
   * 🔴 The property that matters. A 402 with a project row behind it is a free project: nothing
   * downstream ever notices an unpaid project, and the user cannot see one either.
   */
  it('writes ZERO project rows', async () => {
    await createProject();

    expect(await projects.listByUser(USER.id)).toEqual([]);
  });

  /*
   * And zero ledger rows: a refusal is not a transaction. A zero-value or half-taken row here would
   * make the audit trail claim a charge that never happened.
   */
  it('writes ZERO ledger rows beyond the grant that was already there', async () => {
    await createProject();

    expect(await rowsWithReason('project_create')).toEqual([]);
    expect(await rows()).toHaveLength(1);
    expect(await ledger.balance(USER.id)).toBe(PRICE - 1);
  });
});

describe('POST /api/projects — charged', () => {
  beforeEach(async () => {
    enforced();
    await grant(1_000);
  });

  it('creates the project and takes exactly one project_create debit for the configured price', async () => {
    const response = await createProject();

    expect(response.status).toBe(201);

    const { project } = (await response.json()) as { project: { id: string }; balance: number };

    expect(await projects.get(project.id)).not.toBeNull();

    const debits = await rowsWithReason('project_create');

    expect(debits).toHaveLength(1);
    expect(debits[0].delta).toBe(-PRICE);
  });

  /*
   * `balanceAfter` is written by the ledger, not computed by the caller — deriving it in TypeScript is
   * the race migration 0003 exists to prevent. Assert the row agrees with the DERIVED balance.
   */
  it('records a balanceAfter that matches the derived balance, and hands it back on the response', async () => {
    const response = await createProject();
    const body = (await response.json()) as { balance: number };

    const debit = (await rowsWithReason('project_create'))[0];

    expect(debit.balanceAfter).toBe(1_000 - PRICE);
    expect(await ledger.balance(USER.id)).toBe(debit.balanceAfter);

    // A settled charge the UI cannot see reads to the user as a leak (the enhancer's drift defect).
    expect(body.balance).toBe(debit.balanceAfter);
  });

  /** The note is the ONLY link between the charge and the project — the refund path matches on it. */
  it('names the project in the debit note, which is what makes the charge attributable', async () => {
    const response = await createProject();
    const { project } = (await response.json()) as { project: { id: string } };

    expect((await rowsWithReason('project_create'))[0].note).toBe(projectCreateNote(project.id));
  });

  /** A balance EXACTLY at the price buys a project — the boundary is inclusive, and it lands at zero. */
  it('allows a balance exactly equal to the price', async () => {
    // Spend down to exactly the price first, so this user has precisely enough and no more.
    await ledger.append({ userId: USER.id, delta: -(1_000 - PRICE), reason: 'adjustment' });

    expect((await createProject()).status).toBe(201);
    expect(await ledger.balance(USER.id)).toBe(0);
  });
});

describe('POST /api/projects — free (PROJECT_CREATE_CREDITS=0)', () => {
  /*
   * `0` is the operator's real "creation is free" switch, not "unset", and it must write NO row: a
   * zero-value entry is noise in an audit, not evidence. The account still needs a balance above zero.
   */
  it('creates the project and writes no ledger row at all', async () => {
    vi.stubEnv('BILLING_ENFORCED', 'true');
    vi.stubEnv('PROJECT_CREATE_CREDITS', '0');
    await grant(1);

    const response = await createProject();

    expect(response.status).toBe(201);
    expect(await projects.listByUser(USER.id)).toHaveLength(1);
    expect((await rows()).map((row) => row.reason)).toEqual(['grant']);
  });

  it('still refuses an account with no credits', async () => {
    vi.stubEnv('BILLING_ENFORCED', 'true');
    vi.stubEnv('PROJECT_CREATE_CREDITS', '0');

    expect((await createProject()).status).toBe(402);
    expect(await projects.listByUser(USER.id)).toEqual([]);
  });

  /** Omitted, not zero: reporting `balance: 0` would wipe the displayed number on every free creation. */
  it('omits `balance` from the response when nothing was charged', async () => {
    vi.stubEnv('BILLING_ENFORCED', 'true');
    vi.stubEnv('PROJECT_CREATE_CREDITS', '0');
    await grant(1);

    const body = (await (await createProject()).json()) as Record<string, unknown>;

    expect('balance' in body).toBe(false);
  });

  /** Unmetered mode: the same free path, reached by the other switch. */
  it('is free when billing is not enforced', async () => {
    vi.stubEnv('BILLING_ENFORCED', 'false');
    vi.stubEnv('PROJECT_CREATE_CREDITS', String(PRICE));

    expect((await createProject()).status).toBe(201);
    expect(await rows()).toEqual([]);
  });
});

describe('POST /api/projects — the ledger refuses AFTER the row exists', () => {
  /*
   * The window the two-step ordering opens: a concurrent debit drains the balance between the quote and
   * the debit, and `project_create` may not overdraw, so the ledger throws. An unpaid project is worse
   * than a refused one (nothing downstream will ever notice it), so the row must be rolled back.
   */
  it('rolls the project row back and 402s retryably', async () => {
    enforced();
    await grant(1_000);

    const refusing: Ledger = {
      ...ledger,
      balance: (userId: string) => ledger.balance(userId),
      list: (userId: string, limit?: number) => ledger.list(userId, limit),
      append: async (entry) => {
        if (entry.reason === 'project_create') {
          throw new Error('Refusing to append project_create: it would drive the balance negative.');
        }

        return ledger.append(entry);
      },
    } as Ledger;

    setLedger(refusing);

    const response = await createProject();

    expect(response.status).toBe(402);
    expect(((await response.json()) as { isRetryable: boolean }).isRetryable).toBe(true);

    // The row is GONE — not left unpaid.
    expect(await projects.listByUser(USER.id)).toEqual([]);
  });
});

describe('DELETE /api/projects/:id — the creation charge is never given back', () => {
  beforeEach(async () => {
    enforced();
    await grant(1_000);
  });

  const createAndGetId = async () => {
    const { project } = (await (await createProject()).json()) as { project: { id: string } };
    return project.id;
  };

  /** The loophole: create, keep the template files, delete before building, get the credits back. */
  it('deletes a project that was never built and moves no money', async () => {
    const id = await createAndGetId();
    const rowsBefore = await rows();

    expect((await deleteProject(id)).status).toBe(200);

    expect(await projects.get(id)).toBeNull();
    expect(await rows()).toEqual(rowsBefore);
    expect(await ledger.balance(USER.id)).toBe(1_000 - PRICE);
  });

  it('charges every project when create-and-delete is repeated', async () => {
    await deleteProject(await createAndGetId());
    await deleteProject(await createAndGetId());

    expect(await rowsWithReason('project_create')).toHaveLength(2);
    expect(await rowsWithReason('refund')).toEqual([]);
    expect(await ledger.balance(USER.id)).toBe(1_000 - 2 * PRICE);
  });

  it('gives nothing back for a project that was built', async () => {
    const id = await createAndGetId();

    await generations.upsert({
      id: 'gen-1',
      userId: USER.id,
      projectId: id,
      model: 'claude-opus-5',
      creditsCharged: 42,
    });

    await deleteProject(id);

    expect(await rowsWithReason('refund')).toEqual([]);
    expect(await ledger.balance(USER.id)).toBe(1_000 - PRICE);
  });
});
