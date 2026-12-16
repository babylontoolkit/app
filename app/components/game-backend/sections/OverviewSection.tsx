/**
 * Overview: whether this game has a backend, each service's state in words, and the next step
 * (supabase-game-backend T6, D56, *Screen text*).
 *
 * Every state is said in words beside its icon; colour only repeats what the words say. **Bring data over** opens
 * the import of a Discord Game Server export (T28, D18).
 */
import { useState } from 'react';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import { BACKEND_SERVICE_NAMES, type BackendServiceName, type ServiceState } from '~/lib/game-backend/project-settings';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import { ImportDialog } from '~/components/game-backend/ImportDialog';
import { PlanNotice } from '~/components/game-backend/PlanNotice';
import {
  PANEL_CARD,
  PANEL_HEADING,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';

/** Each service's name on screen. */
const SERVICE_LABELS: Readonly<Record<BackendServiceName, string>> = {
  signIn: 'Discord sign-in',
  access: 'Who can play',
  profiles: 'Player profiles',
  saves: 'Saves',
  leaderboards: 'Leaderboards',
  shop: 'Shop',
  multiplayer: 'Multiplayer',
};

/** Each state's words, icon and colour. */
const STATE_LOOKS: Readonly<Record<ServiceState['state'], { words: string; icon: string; colour: string }>> = {
  ready: { words: 'Ready', icon: 'i-ph:check-circle', colour: 'text-green-600 dark:text-green-400' },
  not_set_up: { words: 'Not set up', icon: 'i-ph:circle-dashed', colour: 'text-bolt-elements-textTertiary' },
  needs_attention: { words: 'Needs attention', icon: 'i-ph:warning', colour: 'text-amber-600 dark:text-amber-400' },
  update_available: {
    words: 'Update available',
    icon: 'i-ph:arrow-circle-up',
    colour: 'text-sky-600 dark:text-sky-400',
  },
  unreachable: { words: 'Unreachable', icon: 'i-ph:plugs', colour: 'text-red-600 dark:text-red-400' },
};

/** Why Supabase could not be reached, in words. */
const UNREACHABLE_WORDS: Readonly<Record<Extract<ServiceState, { state: 'unreachable' }>['reason'], string>> = {
  paused: 'The Supabase project is paused. Restore it in Supabase.',
  no_access: 'The connected Supabase account cannot see this project. Connect the account that owns it.',
  deleted: 'The Supabase project no longer exists.',
  failed: 'Supabase did not answer. Try again in a moment.',
};

/**
 * The detail line under a state, when it has one.
 * @param state - The service's state.
 * @returns The sentence, or `null`.
 */
function stateDetail(state: ServiceState): string | null {
  switch (state.state) {
    case 'needs_attention':
      return state.action;
    case 'update_available':
      return `Version ${state.installed} is installed; ${state.latest} is available.`;
    case 'unreachable':
      return UNREACHABLE_WORDS[state.reason];
    default:
      return null;
  }
}

/**
 * Overview of a project with no backend: what a backend is, and the one button that starts setup.
 * @param props - The project id.
 * @returns The section.
 */
function NoBackendYet({ projectId }: { projectId: string }) {
  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>This game has no backend yet</h3>
      <p className={PANEL_TEXT}>
        A backend gives this game Discord sign-in, saves, leaderboards and a shop. Everything is kept in your own
        Supabase project; codewrx keeps none of your players' data.
      </p>
      <div>
        <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={() => openBackendPanel(projectId, 'supabase')}>
          <span className="i-ph:plus-circle" aria-hidden="true" />
          Set up a backend for this game
        </button>
      </div>
    </div>
  );
}

/**
 * One service's row: name, state in words with its icon, and the detail.
 * @param props - The service and its state.
 * @returns The row.
 */
function ServiceRow({ service, state }: { service: BackendServiceName; state: ServiceState }) {
  const look = STATE_LOOKS[state.state];
  const detail = stateDetail(state);

  return (
    <li className="flex items-start justify-between gap-4 py-2.5" data-service={service}>
      <span className="text-sm text-bolt-elements-textPrimary">{SERVICE_LABELS[service]}</span>
      <span className="flex flex-col items-end text-right">
        <span className={classNames('inline-flex items-center gap-1.5 text-sm font-medium', look.colour)}>
          <span className={look.icon} aria-hidden="true" />
          {look.words}
        </span>
        {detail && <span className="text-xs text-bolt-elements-textSecondary max-w-xs">{detail}</span>}
      </span>
    </li>
  );
}

/**
 * The Overview section.
 * @param props - The section props.
 * @returns The section.
 */
export function OverviewSection({ projectId, status }: BackendSectionProps) {
  const { nextStep } = status;
  const [isImporting, setIsImporting] = useState(false);
  const { gameId, supabaseUrl } = status.settings;

  return (
    <div className="flex flex-col gap-4">
      <PlanNotice plan={status.plan} />

      {status.supabase === null ? (
        <NoBackendYet projectId={projectId} />
      ) : (
        <>
          <div className={PANEL_CARD}>
            <h3 className={PANEL_HEADING}>Services</h3>
            <p className={`${PANEL_TEXT} mt-1`}>
              Supabase project {status.supabase.name || status.supabase.ref}
              {status.settings.gameId && <> · game ID {status.settings.gameId}</>}
            </p>
            <ul className="mt-2 divide-y divide-bolt-elements-borderColor">
              {BACKEND_SERVICE_NAMES.map((service) => (
                <ServiceRow key={service} service={service} state={status.services[service]} />
              ))}
            </ul>
          </div>

          {nextStep ? (
            <div className={classNames(PANEL_CARD, 'flex items-center justify-between gap-3 flex-wrap')}>
              <p className={PANEL_TEXT}>Next step</p>
              <button
                type="button"
                className={PANEL_PRIMARY_BUTTON}
                onClick={() => openBackendPanel(projectId, nextStep.section)}
              >
                {nextStep.text}
                <span className="i-ph:arrow-right" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <p className={PANEL_TEXT}>Every service is ready.</p>
          )}

          {gameId && (
            <div className={classNames(PANEL_CARD, 'flex items-center justify-between gap-3 flex-wrap')}>
              <p className={PANEL_TEXT}>
                Coming from a Discord Game Server? Bring its boards, scores, shop and invite list over.
              </p>
              <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => setIsImporting(true)}>
                <span className="i-ph:upload-simple" aria-hidden="true" />
                Bring data over
              </button>
            </div>
          )}

          {isImporting && gameId && (
            <ImportDialog
              projectId={projectId}
              gameId={gameId}
              paymentAddress={supabaseUrl ? `${supabaseUrl}/functions/v1/codewrx/xsolla/${gameId}` : null}
              onClose={() => setIsImporting(false)}
            />
          )}
        </>
      )}
    </div>
  );
}
