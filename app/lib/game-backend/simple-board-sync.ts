/**
 * Makes the open project's simple leaderboards match the `defaultLeaderboards` list of its settings file
 * (SIMPLE_LEADERBOARD.md).
 *
 * The browser reads the list and sends it to the Player Services route, which checks it again and makes, shows,
 * renames or archives boards there. It runs when the project opens (after the game key is stamped), when the list
 * in the file changes, and before the game is published. A list that has not changed since the last sync that
 * reached the server is not sent again; a sync that did not reach it is tried again on the next trigger. While the
 * file's gate is off (`"enabled": false`, game-services-gate D3) nothing is sent at all, a forced sync included.
 *
 * Never throws: the boards are a convenience on top of a game that keeps working without them.
 */
import { atom } from 'nanostores';
import type { SimpleBoardSyncAnswer } from '~/routes/api.projects.$projectId.player-services';
import { readProjectBackendSettings, saveProjectBackendSettings } from './backend-api';
import { callPlayerServicesRoute } from './player-services-api';
import { isGameServicesEnabled, type ProjectBackendSettings } from './project-settings';
import {
  MAXIMUM_SIMPLE_BOARDS,
  simpleBoardSettingOf,
  type SimpleBoard,
  type SimpleBoardSyncResult,
} from './simple-boards';

/** The last sync of the open project, for the Leaderboards section. */
export interface SimpleBoardSyncState {
  projectId: string;

  /** The board IDs the file lists, as written; empty when it lists none. */
  listedBoardIds: string[];

  /** What the sync did; empty when the file lists no boards. */
  results: SimpleBoardSyncResult[];
}

/** The open project's last sync, or `null` before the first. */
export const simpleBoardSyncStore = atom<SimpleBoardSyncState | null>(null);

/** The list last sent for each project, as JSON, so an unchanged list is not sent again. */
const lastSentLists = new Map<string, string>();

/** The syncs running now, by project, so two triggers never sync the same project at once. */
const runningSyncs = new Map<string, Promise<void>>();

/**
 * The board IDs a list names, for the section's badges. Entries without a text ID are skipped.
 * @param list - The list as written.
 * @returns The IDs.
 */
function listedBoardIdsOf(list: readonly unknown[]): string[] {
  return list.flatMap((entry) => {
    const boardId = boardIdOfEntry(entry);

    return boardId === null ? [] : [boardId];
  });
}

/**
 * The IDs of the game's custom boards, which a simple board may not take (one ID, one home). A game without a
 * Game Backend has none; a backend that cannot be read gives none, and the server's own check still stands.
 * @param projectId - The project.
 * @param settings - Its settings.
 * @returns The IDs.
 */
async function customBoardIdsOf(projectId: string, settings: ProjectBackendSettings): Promise<string[]> {
  if (settings.gameId === null || settings.supabaseRef === null) {
    return [];
  }

  const query = new URLSearchParams({ gameId: settings.gameId }).toString();

  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/backend/leaderboards?${query}`, {
      credentials: 'same-origin',
    });

    if (!response.ok) {
      return [];
    }

    const answer = (await response.json()) as { boards?: { boardId?: unknown }[] };

    return (answer.boards ?? []).flatMap((board) => (typeof board.boardId === 'string' ? [board.boardId] : []));
  } catch {
    return [];
  }
}

/**
 * Sends a list to the route and records what it answered.
 * @param projectId - The project.
 * @param settings - Its settings, whose `defaultLeaderboards` is a non-empty list.
 * @returns Whether the server answered.
 */
async function sendList(projectId: string, settings: ProjectBackendSettings): Promise<boolean> {
  const list = settings.defaultLeaderboards ?? [];
  const takenBoardIds = await customBoardIdsOf(projectId, settings);
  const answer = await callPlayerServicesRoute<SimpleBoardSyncAnswer>(projectId, {
    action: 'sync-boards',
    boards: list,
    takenBoardIds,
  });

  if (!answer.ok) {
    return false;
  }

  simpleBoardSyncStore.set({ projectId, listedBoardIds: listedBoardIdsOf(list), results: answer.value.results });

  return true;
}

/**
 * Syncs the open project's listed boards when the list changed since the last sync that reached the server.
 * @param projectId - The open project.
 * @param options - `force` to send the list even when it is unchanged, e.g. before publishing.
 */
export async function syncListedSimpleBoards(projectId: string, options: { force?: boolean } = {}): Promise<void> {
  const running = runningSyncs.get(projectId);

  if (running !== undefined) {
    await running;
  }

  const sync = runSync(projectId, options.force === true).finally(() => runningSyncs.delete(projectId));

  runningSyncs.set(projectId, sync);

  await sync;
}

/**
 * One sync. A project whose gate is off sends nothing and records nothing, so its list is sent once the gate is on.
 * @param projectId - The open project.
 * @param force - Whether to send an unchanged list.
 */
async function runSync(projectId: string, force: boolean): Promise<void> {
  try {
    const settings = await readProjectBackendSettings(projectId);

    if (!isGameServicesEnabled(settings)) {
      return;
    }

    const list = settings.defaultLeaderboards ?? [];
    const listKey = JSON.stringify(list);

    if (!force && lastSentLists.get(projectId) === listKey) {
      return;
    }

    if (list.length === 0) {
      // No list, or an empty one: the game keeps the boards it has. Nothing is sent and nothing is archived.
      lastSentLists.set(projectId, listKey);
      simpleBoardSyncStore.set({ projectId, listedBoardIds: [], results: [] });

      return;
    }

    if (await sendList(projectId, settings)) {
      lastSentLists.set(projectId, listKey);
    }
  } catch {
    // A file that cannot be read or a call that throws leaves the boards as they are; the next trigger tries again.
  }
}

/** Forgets every project's last list; for tests. */
export function resetSimpleBoardSyncForTesting(): void {
  lastSentLists.clear();
  runningSyncs.clear();
  simpleBoardSyncStore.set(null);
}

/**
 * Keeps the settings file's list in step with a board the developer made or edited in the panel, so the next sync
 * does not undo the panel. A file without a list is left without one: its game keeps the boards it has.
 * @param projectId - The open project.
 * @param board - The board as saved.
 */
export async function recordPanelBoardInFile(projectId: string, board: SimpleBoard): Promise<void> {
  await rewriteListedBoards(projectId, (list) => {
    const entry = simpleBoardSettingOf(board);
    const index = list.findIndex((listed) => boardIdOfEntry(listed) === board.boardId);

    if (index >= 0) {
      return list.map((listed, listedIndex) => (listedIndex === index ? entry : listed));
    }

    return list.length < MAXIMUM_SIMPLE_BOARDS ? [...list, entry] : null;
  });
}

/**
 * Takes a board the developer archived in the panel out of the settings file's list, so the next sync does not
 * show it again.
 * @param projectId - The open project.
 * @param boardId - The archived board.
 */
export async function removePanelBoardFromFile(projectId: string, boardId: string): Promise<void> {
  await rewriteListedBoards(projectId, (list) =>
    list.some((listed) => boardIdOfEntry(listed) === boardId)
      ? list.filter((listed) => boardIdOfEntry(listed) !== boardId)
      : null,
  );
}

/**
 * Rewrites the settings file's list, and remembers the new list as sent: the panel already made the store match it.
 * @param projectId - The open project.
 * @param change - The new list, or `null` to leave the file as it is.
 */
async function rewriteListedBoards(projectId: string, change: (list: unknown[]) => unknown[] | null): Promise<void> {
  try {
    const settings = await readProjectBackendSettings(projectId);

    if (settings.defaultLeaderboards === null) {
      return;
    }

    const list = change(settings.defaultLeaderboards);

    if (list === null) {
      return;
    }

    await saveProjectBackendSettings(projectId, { ...settings, defaultLeaderboards: list });
    lastSentLists.set(projectId, JSON.stringify(list));

    const current = simpleBoardSyncStore.get();

    simpleBoardSyncStore.set({
      projectId,
      listedBoardIds: listedBoardIdsOf(list),
      results: current?.projectId === projectId ? current.results : [],
    });
  } catch {
    // The board is saved either way; the file catches up the next time it is written.
  }
}

/**
 * The board ID of one entry of the list.
 * @param entry - The entry as written.
 * @returns The ID, or `null` when it has none.
 */
function boardIdOfEntry(entry: unknown): string | null {
  const boardId = typeof entry === 'object' && entry !== null ? (entry as { boardId?: unknown }).boardId : null;

  return typeof boardId === 'string' ? boardId : null;
}
