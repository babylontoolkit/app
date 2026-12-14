import { useStore } from '@nanostores/react';
import { Button } from '~/components/ui/Button';
import { sessionStore, type SessionState } from '~/lib/stores/session';
import { PRIMARY_BUTTON_COLORS } from './button-colors';

/** Why the header's panel has no plans to show this account, or undefined when it has. */
function explainMissingPlans(session: SessionState): string | undefined {
  if (session.loadFailed) {
    return 'The plans could not be loaded. Reload the page to see them.';
  }

  if (session.pro.byokUnlocked) {
    return 'This account builds with its own AI key, so the plans are not offered here.';
  }

  if (!session.credits.purchasable || session.credits.plans.length === 0) {
    return 'Plans cannot be bought on this site yet.';
  }

  return undefined;
}

interface PlansLinkProps {
  /** Closes Settings and opens the plans panel in the header. */
  onViewPlans: () => void;
}

/** The way to the plans, or a sentence when a button would lead nowhere. */
export function PlansLink({ onViewPlans }: PlansLinkProps) {
  const session = useStore(sessionStore);
  const reason = explainMissingPlans(session);

  if (reason) {
    return <p className="text-sm text-bolt-elements-textSecondary">{reason}</p>;
  }

  return (
    <Button type="button" variant={null} className={PRIMARY_BUTTON_COLORS} onClick={onViewPlans}>
      View plans
    </Button>
  );
}
