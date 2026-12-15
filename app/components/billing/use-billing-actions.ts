import { useState } from 'react';

/** The part of the page a request belongs to, so its problem is shown where the user clicked. */
export type BillingArea = 'plan' | 'pack';

/** How a request ended: the browser is on its way to another page, or the user stays here. */
export type ActionEnd = 'leaving' | 'done';

/** The one purchase or plan change that can run at a time. */
export interface BillingActions {
  /** The request that is running, or `null`. Every other button waits for it. */
  busyAction: string | null;
  problem: { area: BillingArea; message: string } | null;

  /** Run one request. A failure becomes `problem`; this never throws. */
  run: (area: BillingArea, actionId: string, work: () => Promise<ActionEnd>) => Promise<void>;
}

/** Keeps purchases and plan changes of the page apart: a second one cannot start while the first one runs. */
export function useBillingActions(): BillingActions {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [problem, setProblem] = useState<BillingActions['problem']>(null);

  const run: BillingActions['run'] = async (area, actionId, work) => {
    if (busyAction) {
      return;
    }

    setBusyAction(actionId);
    setProblem(null);

    try {
      const end = await work();

      // While the next page loads the button stays busy, so nobody pays twice.
      if (end === 'done') {
        setBusyAction(null);
      }
    } catch (error) {
      setProblem({ area, message: (error as Error).message });
      setBusyAction(null);
    }
  };

  return { busyAction, problem, run };
}
