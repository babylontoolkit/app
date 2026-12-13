/**
 * Taking the flat New Project charge (SPEC §4.4a, §4.6, `spec/billing.md`,
 * `spec/fail-loud.md`).
 *
 * The pure decision lives in `project-create.ts`; this is the half that touches the ledger. Kept apart
 * because the decision is the money rule and the I/O is not — the same split as `decideCredits` vs
 * `settleGeneration`.
 *
 * ## The three terminal states (`spec/fail-loud.md` §"When you add a paid path")
 *
 * - **Refused** — `quoteProjectCreate` returns `{ok: false}` and the route 402s. Nothing is provisioned
 *   and no ledger row is written. This is the ONLY thing permitted to stop a creation, and it is
 *   permitted precisely because it happens before there is anything to leave half-made.
 * - **Delivered** — the project row is created, then one `project_create` debit names it.
 * - **Free** — the price is 0, the caller is BYOK, or billing is unmetered. No row: a zero-value ledger
 *   entry is noise in an audit, not evidence.
 *
 * 🔴 **There is no refund (owner, 2026-12-12).** The charge buys the private starter's files, and they are
 * the user's from the moment they are served. Giving it back on delete let someone create a project, keep
 * the template, delete it and be paid back. Old `refund` rows stay in the append-only ledger.
 *
 * 🔴 **The REFUSAL must land before the project row exists.** The debit itself lands just after the row (it
 * needs the id to be attributable) and rolls the row back if the ledger refuses it.
 */
import { getLedger } from './ledger';
import { getBillingConfig } from './rates';
import { decideProjectCreateCharge } from './project-create';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('project-create-billing');

/**
 * The audit note, and the ONLY link between a `project_create` row and the project it paid for.
 *
 * `credit_ledger` has no project column and `generation_id` is null for this reason (there is no
 * generation), so the note is what makes the charge attributable — and what the refund path matches on.
 * Machine-readable prefix first so a scan cannot mistake it for prose.
 */
export function projectCreateNote(projectId: string): string {
  return `project_create:${projectId}`;
}

export type ProjectCreateQuote =
  | { ok: true; charge: number; balance: number }
  | { ok: false; message: string; balance: number };

/**
 * Step 1 — can this user create a project, and what does it cost?
 *
 * Deliberately separate from the debit, because the two happen either side of `store.create`: a refusal
 * must leave NOTHING behind (so it has to run before the row exists), while the debit's audit note is
 * the project id (which only exists after). Ordering the route any other way trades one of those two
 * properties away.
 */
export async function quoteProjectCreate(input: {
  userId: string;
  byok?: boolean;
  context?: unknown;
}): Promise<ProjectCreateQuote> {
  const config = getBillingConfig(input.context);
  const balance = await getLedger(input.context).balance(input.userId);

  const decision = decideProjectCreateCharge({
    credits: config.projectCreateCredits,
    balance,
    enforced: config.enforced,
    byok: input.byok,
  });

  if (decision.refuse) {
    logger.info(`Refused project creation for ${input.userId}: ${decision.message}`);
    return { ok: false, message: decision.message!, balance };
  }

  return { ok: true, charge: decision.charge, balance };
}

/**
 * Step 2 — take the quoted charge, now that the project has an id to attribute it to.
 *
 * Returns the post-charge balance so the caller can hand it back on the response: a settled charge the
 * UI cannot see reads to the user as a leak (the enhancer's drifted-balance defect, CLAUDE.md).
 *
 * THROWS if the ledger refuses (a concurrent debit landed between the quote and here, and
 * `project_create` may not overdraw). The caller must undo the project row on that path — an unpaid
 * project is the one outcome worse than a refused one, because nothing later will ever notice it.
 */
export async function debitProjectCreate(input: {
  userId: string;
  projectId: string;
  charge: number;
  context?: unknown;
}): Promise<number | undefined> {
  if (input.charge <= 0) {
    return undefined;
  }

  const row = await getLedger(input.context).append({
    userId: input.userId,
    delta: -input.charge,
    reason: 'project_create',
    note: projectCreateNote(input.projectId),
  });

  logger.info(`Charged ${input.charge} credits to ${input.userId} for project ${input.projectId}`);

  return row.balanceAfter;
}
