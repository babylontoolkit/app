/**
 * Put plans right that a message should have put right (SPEC §4.6). It runs on every billing sweep: plans that
 * must stop are cancelled again, and plans whose month ended without news are read from their company.
 */
import { createScopedLogger } from '~/utils/logger';
import { markPlanCanceled, stopPlan, updatePlanRecord } from './apply-event';
import { getPaymentGateway } from './gateways';
import { getPaymentsStore } from './store';
import type { SubscriptionRecord } from './types';

const logger = createScopedLogger('payment-maintenance');

const HOUR_MS = 60 * 60 * 1000;

/** How long after the end of a paid month the news of its renewal is late. */
const RENEWAL_GRACE_MS = 24 * HOUR_MS;

/** How long one answer of the company is good for. */
const CHECK_INTERVAL_MS = 6 * HOUR_MS;

/** Plans handled per sweep, so that one sweep never takes long. The rest have their turn on the next one. */
const PLANS_PER_SWEEP = 50;

/** What one sweep did. */
export interface MaintenanceReport {
  stopped: number;
  refreshed: number;
  failed: number;
}

/** Stop what must stop and refresh what is stale. Never throws: a failure is logged, counted and tried again later. */
export async function maintainSubscriptions(context?: unknown, now: number = Date.now()): Promise<MaintenanceReport> {
  const report: MaintenanceReport = { stopped: 0, refreshed: 0, failed: 0 };

  await countFailures(report, 'look for plans to stop', async () => {
    for (const plan of await getPaymentsStore(context).listSubscriptionsToStop(PLANS_PER_SWEEP)) {
      const isStopped = await stopPlan(plan, context);
      report[isStopped ? 'stopped' : 'failed'] += 1;
    }
  });

  await countFailures(report, 'look for stale plans', async () => {
    const endedBefore = new Date(now - RENEWAL_GRACE_MS).toISOString();
    const checkedBefore = new Date(now - CHECK_INTERVAL_MS).toISOString();
    const stalePlans = await getPaymentsStore(context).listStaleSubscriptions(
      endedBefore,
      checkedBefore,
      PLANS_PER_SWEEP,
    );

    for (const plan of stalePlans) {
      await countFailures(report, `read the plan ${plan.providerSubscriptionId}`, async () => {
        await refreshPlan(plan, context);
        report.refreshed += 1;
      });
    }
  });

  return report;
}

/** A plan its company does not know any more is cancelled. */
async function refreshPlan(plan: SubscriptionRecord, context: unknown): Promise<void> {
  const change = await getPaymentGateway(plan.provider, context).readSubscription(plan);

  if (change) {
    await updatePlanRecord(plan, change, context);
  } else {
    await markPlanCanceled(plan, context);
  }
}

async function countFailures(report: MaintenanceReport, what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logger.error(`Could not ${what}: ${(error as Error).message}`);
    report.failed += 1;
  }
}
