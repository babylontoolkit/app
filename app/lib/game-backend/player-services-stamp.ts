/**
 * Stamps a project's settings file with its own CODEWRX game key (codewrx-player-services D14, D20, T8), behind the
 * file's gate (game-services-gate D1–D3).
 *
 * The server makes a game key per project; the browser is the only writer of `src/config/game-backend.json`. So
 * the first time a project is opened in a page, the panel's host asks for the key and writes it into the file when
 * the file names another key or another address, or does not carry the gate the way the App Builder writes it
 * (`"enabled": true` first, no `signInProvider` from an older file). A remix, duplicate or import therefore gets its
 * own key the first time it is opened, and never keeps the key of the project it came from.
 *
 * Once the key is stamped, the project's `defaultLeaderboards` list is synced (SIMPLE_LEADERBOARD.md), and synced again
 * whenever the settings file changes while the project is open: a list the developer or the agent edits becomes
 * boards without anyone opening the panel.
 *
 * Unless the file says `"enabled": true`, CODEWRX does nothing for the project: no key is asked for or stamped and no list is synced.
 * The server is told once per page load (`game-services {enabled:false}`), so Settings ▸ Game Backends leaves the
 * project out. Each settled change of the file re-reads the gate: turning it on asks for the key and syncs, with no
 * reload; turning it off tells the server again.
 */
import { useEffect } from 'react';
import type { FileMap } from '~/lib/stores/files';
import { workbenchStore } from '~/lib/stores/workbench';
import { WORK_DIR } from '~/utils/constants';
import { saveProjectBackendSettings } from './backend-api';
import { postGameServicesGate, postPlayerServicesSetting } from './player-services-api';
import { syncListedSimpleBoards } from './simple-board-sync';
import {
  hasCurrentGateField,
  isGameServicesEnabled,
  parseProjectBackendSettings,
  playerServicesFieldsOf,
  PROJECT_BACKEND_SETTINGS_PATH,
  type PlayerServicesStatus,
  type ProjectBackendSettings,
} from './project-settings';

/** The file of a starter that reads the settings file; a project with it uses the Discord Game Client. */
const GAME_CLIENT_SOURCE_PATH = 'src/config/gameClient.ts';

/** The two files that mark a project as one the stamp applies to, as the file map names them. */
const STAMPED_PROJECT_FILES: readonly string[] = [
  `${WORK_DIR}/${PROJECT_BACKEND_SETTINGS_PATH}`,
  `${WORK_DIR}/${GAME_CLIENT_SOURCE_PATH}`,
];

/** The settings file as the file map names it. */
const SETTINGS_FILE_PATH = `${WORK_DIR}/${PROJECT_BACKEND_SETTINGS_PATH}`;

/** How long the settings file must stay unchanged before its list is synced, in milliseconds. */
const SETTINGS_CHANGE_SETTLE_MS = 1000;

/**
 * The gate each project was last acted on with since this page loaded: `true` once its key was asked for, `false`
 * once the server was told the gate is off. A project missing here has not been acted on yet.
 */
const actedGates = new Map<string, boolean>();

/** Each project's latest gate work (a stamp, a sync or the off notice), so one runs only after the one before it. */
const gateWork = new Map<string, Promise<void>>();

/**
 * The settings a project's file should hold once it names the project's own Player Services.
 * @param settings - What the file holds now, parsed.
 * @param status - The project's Player Services, as the server answered them.
 * @param fileText - The file's text, when known: a file without a boolean `enabled`, or with an old
 *   `signInProvider`, is rewritten even when it already names this key and address (D2). Without it only the key
 *   and the address are compared.
 * @returns The settings to write, or `null` when the file already names this key and address and carries the gate.
 */
export function stampedSettings(
  settings: ProjectBackendSettings,
  status: PlayerServicesStatus,
  fileText?: string | null,
): ProjectBackendSettings | null {
  const stamp = playerServicesFieldsOf(status);
  const isSameKey = settings.playerServices?.gameKey === stamp.playerServices?.gameKey;
  const isSameAddress = settings.playerServices?.url === stamp.playerServices?.url;
  const isGateCurrent = fileText === undefined || hasCurrentGateField(fileText);

  if (isSameKey && isSameAddress && isGateCurrent) {
    return null;
  }

  return { ...settings, ...stamp };
}

/**
 * Writes the open project's settings file when it does not name the Player Services the server answered. A file
 * whose gate was turned off while the key was being asked for is left as it is.
 * @param projectId - The open project's id.
 * @param status - The project's Player Services.
 * @returns Whether the file was written.
 */
export async function writeStampedSettings(projectId: string, status: PlayerServicesStatus): Promise<boolean> {
  const fileText = settingsTextOf(workbenchStore.files.get());
  const current = parseProjectBackendSettings(fileText);

  if (!isGameServicesEnabled(current)) {
    return false;
  }

  const settings = stampedSettings(current, status, fileText);

  if (settings === null) {
    return false;
  }

  await saveProjectBackendSettings(projectId, settings);

  return true;
}

/**
 * Asks for the project's game key (which also turns its gate on at the server) and stamps the settings file with
 * it. A refused or failed request changes nothing: the file keeps what it holds, and the next page load asks again.
 * @param projectId - The open project's id.
 */
async function stampProject(projectId: string): Promise<void> {
  const answer = await postPlayerServicesSetting(projectId, { action: 'ensure' });

  if (!answer.ok) {
    return;
  }

  // A file that cannot be written is left as it is; the stamp is asked for again on the next page load.
  await writeStampedSettings(projectId, answer.value).catch(() => undefined);
}

/**
 * Tells the server the project's gate is off, so its lists leave the project out (D4). A failed request is not
 * retried on this page load; the next page load tells it again.
 * @param projectId - The open project's id.
 */
async function reportGameServicesOff(projectId: string): Promise<void> {
  await postGameServicesGate(projectId, false);
}

/**
 * Acts on the project's gate as the file holds it now. On: asks for the key the first time (or the first time
 * after the gate was off), then syncs the listed boards. Off: tells the server once, and nothing else.
 * @param projectId - The open project's id.
 * @param isEnabled - The gate as the settings file holds it now.
 */
async function actOnGate(projectId: string, isEnabled: boolean): Promise<void> {
  const actedGate = actedGates.get(projectId);

  if (!isEnabled) {
    if (actedGate === false) {
      return;
    }

    actedGates.set(projectId, false);
    await reportGameServicesOff(projectId);

    return;
  }

  if (actedGate !== true) {
    actedGates.set(projectId, true);
    await stampProject(projectId);
  }

  await syncListedSimpleBoards(projectId);
}

/**
 * Queues the gate work for a project behind the work already queued for it, so a stamp, a sync and an off notice
 * never overlap. Never rejects: a failure leaves the queue running for the next change.
 * @param projectId - The open project's id.
 * @param isEnabled - The gate as the settings file holds it now.
 * @returns The queued work.
 */
function followGate(projectId: string, isEnabled: boolean): Promise<void> {
  const previous = gateWork.get(projectId) ?? Promise.resolve();
  const next = previous.then(() => actOnGate(projectId, isEnabled)).catch(() => undefined);

  gateWork.set(projectId, next);

  return next;
}

/** Forgets what this page load did for every project; for tests, which open the same project more than once. */
export function resetPlayerServicesStampForTesting(): void {
  actedGates.clear();
  gateWork.clear();
}

/**
 * The settings file's text in a file map.
 * @param files - The file map.
 * @returns The text, or `null` when the file is missing.
 */
function settingsTextOf(files: FileMap): string | null {
  const file = files[SETTINGS_FILE_PATH];

  return file?.type === 'file' && !file.isBinary ? file.content : null;
}

/**
 * Whether CODEWRX game services serve the open project, read straight from the workbench's file map (D1, D3): only
 * `"enabled": true` in `src/config/game-backend.json` turns them on, and a missing file or field reads as off.
 *
 * Takes the map rather than React state, so a caller that listens to `workbenchStore.files` (the ⋯ menu's Game
 * Services row, the panel host) reads the gate without drawing itself again for every file an agent writes.
 * @param files - The workbench file map, keyed by sandbox path.
 * @returns True only when the project's settings file says `"enabled": true`.
 * @example
 * const isOn = gameServicesEnabledInFiles(workbenchStore.files.get());
 */
export function gameServicesEnabledInFiles(files: FileMap): boolean {
  return isGameServicesEnabled(parseProjectBackendSettings(settingsTextOf(files)));
}

/**
 * Whether a project's files hold one of the two files that mark it as using the Discord Game Client.
 * @param files - The file map of the open project.
 * @returns True once either file has arrived.
 */
function usesGameClient(files: FileMap): boolean {
  return STAMPED_PROJECT_FILES.some((path) => files[path]?.type === 'file');
}

/**
 * Follows the open project's gate once per page load, after the project's files have arrived: with the gate on it
 * stamps the settings file and syncs its simple leaderboards, with it off it tells the server once and does nothing
 * else. Each time the settings file settles after a change the gate is read again, so turning it on or off takes
 * effect without a reload. A project with neither the settings file nor `src/config/gameClient.ts` does not use the
 * Discord Game Client and is left alone. Opening another project is always a new page load, so the answer is
 * written to the project it was asked for.
 *
 * The file map is listened to, never read into React state: it changes with every file an agent writes, and the
 * panel's host must not draw itself again for each of them.
 * @param projectId - The open project's id, or nothing while no project is open.
 */
export function usePlayerServicesStamp(projectId: string | undefined): void {
  useEffect(() => {
    if (!projectId) {
      return undefined;
    }

    let lastSettingsText: string | null | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const onFiles = (files: FileMap) => {
      if (!usesGameClient(files)) {
        return;
      }

      const settingsText = settingsTextOf(files);

      if (settingsText !== null && !gateWork.has(projectId)) {
        void followGate(projectId, gameServicesEnabledInFiles(files));
      }

      if (lastSettingsText === undefined && settingsText !== null) {
        lastSettingsText = settingsText;
        return;
      }

      // With `gameClient.ts` here but not the settings file yet, the timer below waits for it before calling it off.
      if (settingsText === lastSettingsText) {
        return;
      }

      lastSettingsText = settingsText;
      clearTimeout(settleTimer);

      /*
       * The gate is read again once the file settles. An unchanged list is not sent again, so the stamp's own write
       * and edits elsewhere in the file cost nothing.
       */
      settleTimer = setTimeout(() => {
        void followGate(projectId, gameServicesEnabledInFiles(workbenchStore.files.get()));
      }, SETTINGS_CHANGE_SETTLE_MS);
    };

    // `subscribe` also hears the map as it is now, so a project whose files are already there is stamped at once.
    const unsubscribe = workbenchStore.files.subscribe(onFiles);

    return () => {
      clearTimeout(settleTimer);
      unsubscribe();
    };
  }, [projectId]);
}

/**
 * The game key the open project's settings file names, for a sign-in that comes back to the preview.
 * @returns The key, or `null` when no project is open, its game services are off or the file names none.
 */
export function openProjectGameKey(): string | null {
  const settings = parseProjectBackendSettings(settingsTextOf(workbenchStore.files.get()));

  return settings.enabled ? (settings.playerServices?.gameKey ?? null) : null;
}
