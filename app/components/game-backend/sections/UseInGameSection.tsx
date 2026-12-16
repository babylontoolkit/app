/**
 * Use it in your game: the *Start here* example of the Discord Game Client, filled in with this project's settings
 * and limited to the services that are Ready (supabase-game-backend T6 step 7, D40).
 *
 * The settings themselves are never pasted into the code: the example imports `src/config/game-backend.json`, which
 * the panel writes, so the example holds no key of any kind.
 */
import type { BackendServiceName, BackendStatus } from '~/lib/game-backend/project-settings';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import { PANEL_CARD, PANEL_HEADING, PANEL_PRIMARY_BUTTON, PANEL_TEXT } from '~/components/game-backend/sections';

/** The Discord Game Client's *Start here* page. */
export const START_HERE_DOCS_PATH = '/docs/game-client/start-here';

/** The services whose part the example uses, in the example's order. */
const EXAMPLE_SERVICES: readonly BackendServiceName[] = ['signIn', 'access', 'profiles'];

/**
 * The services of the status that are Ready.
 * @param status - The backend status.
 * @returns The Ready services.
 */
export function readyServicesOf(status: BackendStatus): BackendServiceName[] {
  return (Object.keys(status.services) as BackendServiceName[]).filter(
    (service) => status.services[service].state === 'ready',
  );
}

/**
 * The *Start here* example for this project, using only the Ready services.
 * @param gameId - The project's game ID.
 * @param readyServices - The services that are Ready.
 * @returns The example's TypeScript source.
 */
export function startHereExample(gameId: string, readyServices: readonly BackendServiceName[]): string {
  const uses = new Set(EXAMPLE_SERVICES.filter((service) => readyServices.includes(service)));
  const lines: string[] = [
    "import { createGameClient } from '@codewrx/discord-game-client';",
    ...(uses.has('signIn') ? ["import { signIn } from '@codewrx/discord-game-client/sign-in';"] : []),
    ...(uses.has('access') ? ["import { access } from '@codewrx/discord-game-client/access';"] : []),
    ...(uses.has('profiles') ? ["import { profile } from '@codewrx/discord-game-client/profile';"] : []),
    "import settings from './config/game-backend.json';",
    '',
    `// Game ID "${gameId}". The settings file is written by the Backend panel; keep it committed.`,
    'const client = createGameClient({ ...settings, gameId: settings.gameId ?? "" });',
  ];

  if (uses.has('signIn')) {
    lines.push(
      '',
      'const signedIn = await signIn(client).withDiscord();',
      "if (signedIn.status === 'ok') {",
      '  console.log(`Hello, ${signedIn.value.displayName}`);',
      '}',
    );
  }

  if (uses.has('access')) {
    lines.push(
      '',
      'const play = await access(client).canPlay();',
      "if (play.status === 'ok' && !play.value.allowed) {",
      '  // Show the reason and stop: this player may not play yet.',
      '}',
    );
  }

  if (uses.has('profiles')) {
    lines.push(
      '',
      'const player = await profile(client).read();',
      "if (player.status === 'ok') {",
      '  // player.value holds the profile and its game data.',
      '}',
    );
  }

  return `${lines.join('\n')}\n`;
}

/**
 * The Use-it-in-your-game section.
 * @param props - The section props.
 * @returns The section.
 */
export function UseInGameSection({ projectId, status }: BackendSectionProps) {
  const gameId = status.settings.gameId;

  if (status.supabase === null || gameId === null) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>The example appears once this game has a backend.</p>
        <div>
          <button
            type="button"
            className={PANEL_PRIMARY_BUTTON}
            onClick={() => openBackendPanel(projectId, 'supabase')}
          >
            Set up a backend for this game
          </button>
        </div>
      </div>
    );
  }

  const readyServices = readyServicesOf(status);

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Start here</h3>
      <p className={PANEL_TEXT}>
        Install <code>@codewrx/discord-game-client</code> and use the services that are Ready. The settings come from{' '}
        <code>src/config/game-backend.json</code>, which this panel keeps up to date.
      </p>
      <pre className="overflow-x-auto rounded bg-bolt-elements-background-depth-3 p-3 text-xs text-bolt-elements-textPrimary">
        <code>{startHereExample(gameId, readyServices)}</code>
      </pre>
      <a
        className="text-sm underline text-bolt-elements-textPrimary"
        href={START_HERE_DOCS_PATH}
        target="_blank"
        rel="noreferrer"
      >
        Read Start here
      </a>
    </div>
  );
}
