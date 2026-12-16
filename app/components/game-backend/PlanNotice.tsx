/**
 * What the developer's plan means for their Game Backends (supabase-game-backend D27, D37, T6, *Screen text*).
 *
 * Inside the panel it explains that backends need an active monthly plan and links to the plans page; when the
 * plan has ended it says when the games go offline (or since when they are). `HeaderPlanNotice` shows the same
 * notice, compact, in the header — only for a developer who has at least one backend and a notice open.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatDay } from '~/components/billing/format-billing';
import { fetchBackendProjects } from '~/lib/game-backend/backend-api';
import { sessionStore } from '~/lib/stores/session';
import { useStore } from '@nanostores/react';
import type { BackendPlanSummary } from '~/lib/game-backend/project-settings';
import { classNames } from '~/utils/classNames';
import { PANEL_PRIMARY_BUTTON } from './sections';

/** The page with the plans. */
export const PLANS_PATH = '/settings/credits';

/** Xsolla's publisher account, where a developer can stop their players' subscriptions. */
const XSOLLA_PUBLISHER_URL = 'https://publisher.xsolla.com';

/** The plan-required text (*Screen text*). */
export const PLAN_REQUIRED_TEXT =
  "Game Backends need an active codewrx monthly plan. While your plan is active, your games' online services run. " +
  'If it ends, they keep running for 14 days while we remind you, then go offline until you renew. Nothing is ever deleted.';

/** The props of `PlanNotice`. */
export interface PlanNoticeProps {
  plan: BackendPlanSummary;

  /** The one-line form for the header. */
  compact?: boolean;

  /** Where the compact notice leads (the first project's Overview). */
  href?: string;
}

/**
 * The words of an open notice.
 * @param notice - The notice.
 * @returns The sentence.
 */
function noticeText(notice: NonNullable<BackendPlanSummary['notice']>): string {
  const date = formatDay(notice.offlineAt);

  return notice.isOffline
    ? `Your games' online services are offline since ${date}. Renew and they are back within minutes.`
    : `Your plan has ended. Your games' online services go offline on ${date}. Renew to keep them running.`;
}

/**
 * The plan notice; nothing when the plan is active and no notice is open.
 * @param props - The plan state, and whether to draw the compact form.
 * @returns The notice, or `null`.
 */
export function PlanNotice({ plan, compact = false, href = PLANS_PATH }: PlanNoticeProps) {
  if (plan.access === 'allowed' && !plan.notice) {
    return null;
  }

  if (compact) {
    return plan.notice ? <CompactNotice text={noticeText(plan.notice)} href={href} /> : null;
  }

  const payingPlayers = plan.payingPlayerCount ?? 0;

  return (
    <aside
      aria-label="Your plan"
      className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3"
    >
      <div className="i-ph:warning-circle text-xl shrink-0 text-amber-500" aria-hidden="true" />
      <div className="min-w-0 flex-1 flex flex-col gap-2 text-sm text-bolt-elements-textPrimary">
        <p>{plan.notice ? noticeText(plan.notice) : PLAN_REQUIRED_TEXT}</p>
        {plan.notice && payingPlayers > 0 && (
          <p>
            {payingPlayers} players pay for subscriptions in your games. Xsolla keeps charging them while your services
            are offline — you can stop their subscriptions in{' '}
            <a className="underline" href={XSOLLA_PUBLISHER_URL} target="_blank" rel="noreferrer">
              Xsolla
            </a>
            .
          </p>
        )}
        {plan.access === 'unavailable' && <p>Your plan could not be checked just now; changes may be refused.</p>}
        <div>
          <a href={PLANS_PATH} className={PANEL_PRIMARY_BUTTON}>
            See plans
          </a>
        </div>
      </div>
    </aside>
  );
}

/**
 * The header's one-line notice, drawn at the bottom left so it never moves the toolbar.
 * @param props - The sentence and where it leads.
 * @returns The notice.
 */
function CompactNotice({ text, href }: { text: string; href: string }) {
  return createPortal(
    <aside
      aria-label="Your Game Backends"
      className={classNames(
        'fixed bottom-4 left-4 right-4 sm:right-auto z-50 max-w-sm rounded-lg p-3 shadow-lg',
        'border border-amber-500/40 bg-bolt-elements-background-depth-2 flex items-start gap-2',
      )}
    >
      <div className="i-ph:cloud-warning text-lg shrink-0 text-amber-500" aria-hidden="true" />
      <p className="text-sm text-bolt-elements-textPrimary">
        {text}{' '}
        <a className="underline" href={href}>
          Open the backend
        </a>
      </p>
    </aside>,
    document.body,
  );
}

/** Stands for the one local user of a server without accounts. */
const LOCAL_USER_KEY = 'local';

/**
 * The header notice: asks once which projects have a backend, and shows the compact notice when at least one
 * does and the plan has a notice open.
 * @returns The notice, or nothing.
 */
export function HeaderPlanNotice() {
  const [state, setState] = useState<{ plan: BackendPlanSummary; firstProjectId: string } | null>(null);
  const session = useStore(sessionStore);

  // Whose projects to ask about: the signed-in user, or the single local user when accounts are off (§4.5).
  const userId = session.loading ? null : (session.user?.id ?? (session.accountsEnabled ? null : LOCAL_USER_KEY));

  useEffect(() => {
    // Signed out: there are no projects to ask about, so nothing is requested.
    if (userId === null) {
      return undefined;
    }

    let isCurrent = true;

    void fetchBackendProjects().then((answer) => {
      if (!isCurrent || !answer.ok || answer.value.projects.length === 0 || !answer.value.plan.notice) {
        return;
      }

      setState({ plan: answer.value.plan, firstProjectId: answer.value.projects[0].projectId });
    });

    return () => {
      isCurrent = false;
    };
  }, [userId]);

  if (!state || userId === null) {
    return null;
  }

  const href = `/?openProject=${encodeURIComponent(state.firstProjectId)}&backend=overview`;

  return <PlanNotice plan={state.plan} compact href={href} />;
}
