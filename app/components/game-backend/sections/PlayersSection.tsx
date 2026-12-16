/**
 * Players: this game's players read live from the developer's Supabase, the game's save limits, and removing one
 * player's data (supabase-game-backend T18, D16, D45, *Screen text*).
 *
 * Nothing here is kept: every page of the list is asked for again, and the App Builder holds no copy (D16). A
 * removal deletes the player's saves, game data and scores in this game only, and must be confirmed by typing the
 * player's Discord name; the route checks that name against Supabase again.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'react-toastify';
import type { BackendCallRefusal, BackendCallResult } from '~/lib/game-backend/backend-api';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import type {
  PlayerRemoval,
  PlayersPage,
  PlayerView,
  SaveLimits,
} from '~/routes/api.projects.$projectId.backend.players';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import {
  PANEL_CARD,
  PANEL_DANGER_BUTTON,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import { RefusalMessage } from './SupabaseSection';

/** The section's promise about the list (*Screen text*). */
export const PLAYERS_LIVE_TEXT = 'Players are read live from your Supabase project; codewrx keeps no copy.';

/** What a cell shows for a value that does not exist yet, e.g. purchases before the shop is installed. */
export const NOTHING_YET_MARK = '—';

/** Why a slot count is refused. */
export const SLOTS_INVALID_TEXT = 'Save slots must be a whole number from 1 to 100.';

/** Why a save size is refused. */
export const SIZE_INVALID_TEXT = 'The largest save must be a whole number of KB from 1 to 1024 (1 MB).';

/** The fewest and most save slots per player the kit accepts. */
const FEWEST_SAVE_SLOTS = 1;
const MOST_SAVE_SLOTS = 100;

/** The smallest and largest size of one save the kit accepts, in KB (1 KB–1 MB). */
const SMALLEST_SAVE_KILOBYTES = 1;
const LARGEST_SAVE_KILOBYTES = 1024;

/** Bytes in one KB, as the kit counts them. */
const BYTES_PER_KILOBYTE = 1024;

/** The longest search text the route accepts, in characters. */
const MAXIMUM_SEARCH_LENGTH = 100;

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** A change the players route makes. */
type PlayersChange =
  | { action: 'limits'; maxSaveSlots: number; maxSaveBytes: number }
  | { action: 'remove-player'; discordId: string; confirmName: string };

/** The result of checking the limits form. */
export type SaveLimitsCheck = { ok: true; limits: SaveLimits } | { ok: false; message: string };

/**
 * Checks the limits form before anything is sent: slots 1–100, the largest save 1–1024 KB.
 * @param slotsText - What the slots field holds.
 * @param kilobytesText - What the size field holds, in KB.
 * @returns The limits in the kit's units, or why they are refused.
 */
export function checkSaveLimits(slotsText: string, kilobytesText: string): SaveLimitsCheck {
  const slots = wholeNumberOf(slotsText);
  const kilobytes = wholeNumberOf(kilobytesText);

  if (slots === null || slots < FEWEST_SAVE_SLOTS || slots > MOST_SAVE_SLOTS) {
    return { ok: false, message: SLOTS_INVALID_TEXT };
  }

  if (kilobytes === null || kilobytes < SMALLEST_SAVE_KILOBYTES || kilobytes > LARGEST_SAVE_KILOBYTES) {
    return { ok: false, message: SIZE_INVALID_TEXT };
  }

  return { ok: true, limits: { maxSaveSlots: slots, maxSaveBytes: kilobytes * BYTES_PER_KILOBYTE } };
}

/**
 * The name the developer types to remove a player's data: the Discord username, or the display name of an account
 * with none on record. The route decides the same way.
 * @param player - The player.
 * @returns The name.
 */
export function confirmationNameOf(player: Pick<PlayerView, 'username' | 'displayName'>): string {
  return player.username.trim().length > 0 ? player.username.trim() : player.displayName.trim();
}

/**
 * Whether the typed text names the player: the same name, ignoring case and surrounding spaces.
 * @param typed - What the developer typed.
 * @param expectedName - The player's confirmation name.
 * @returns `true` when it matches.
 */
export function isConfirmedName(typed: string, expectedName: string): boolean {
  return expectedName.length > 0 && typed.trim().toLowerCase() === expectedName.toLowerCase();
}

/**
 * A whole number typed into a field.
 * @param text - The field's text.
 * @returns The number, or `null` when it is not a whole number.
 */
function wholeNumberOf(text: string): number | null {
  const trimmed = text.trim();

  return /^[0-9]+$/.test(trimmed) ? Number(trimmed) : null;
}

/**
 * Calls the project's players route and reads its JSON answer; never throws.
 * @param projectId - The open project's id.
 * @param gameId - The game ID of the project's settings.
 * @param request - The page to read (`search`, `page`), or a change to make.
 * @returns The answer, or the refusal.
 */
async function callPlayersRoute<Value>(
  projectId: string,
  gameId: string,
  request: { search: string; page: number } | PlayersChange,
): Promise<BackendCallResult<Value>> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/backend/players`;
  let response: Response;

  try {
    if ('action' in request) {
      response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, gameId }),
        credentials: 'same-origin',
      });
    } else {
      const query = new URLSearchParams({ gameId, search: request.search, page: String(request.page) });

      response = await fetch(`${path}?${query.toString()}`, { credentials: 'same-origin' });
    }
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: answer as unknown as Value };
  }

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof answer?.reason === 'string' ? answer.reason : null,
    message: typeof answer?.message === 'string' ? answer.message : 'Something went wrong. Please try again.',
    details: {},
  };
}

/**
 * Formats a date of the list.
 * @param isoTime - The ISO time, or `null`.
 * @returns The date in the browser's language, or the dash for none.
 */
function formatDay(isoTime: string | null): string {
  if (isoTime === null) {
    return NOTHING_YET_MARK;
  }

  const date = new Date(isoTime);

  return Number.isNaN(date.getTime()) ? isoTime : date.toLocaleDateString();
}

/**
 * Says how much one removal deleted.
 * @param name - The player's name.
 * @param removal - The route's answer.
 * @returns The sentence.
 */
function removalSummaryOf(name: string, removal: PlayerRemoval): string {
  const { saves, gameData, scores } = removal.removed;
  const parts = [`${saves} ${saves === 1 ? 'save' : 'saves'}`, `${gameData} game data`];

  if (scores !== null) {
    parts.push(`${scores} ${scores === 1 ? 'score' : 'scores'}`);
  }

  return `Removed ${name}'s data: ${parts.join(', ')}.`;
}

/** The props of `PlayerRow`. */
interface PlayerRowProps {
  player: PlayerView;
  isBusy: boolean;
  onRemove: (player: PlayerView) => void;
}

/**
 * One player of the list: their names, first and last time seen, their counts and **Remove data**.
 * @param props - The player and what Remove does.
 * @returns The row.
 */
function PlayerRow({ player, isBusy, onRemove }: PlayerRowProps) {
  const name = confirmationNameOf(player);

  return (
    <tr className="border-t border-bolt-elements-borderColor">
      <td className="py-2 pr-3">
        <div className="flex flex-col">
          <span className="font-medium text-bolt-elements-textPrimary">{player.displayName || name}</span>
          {player.username && <span className="text-xs text-bolt-elements-textTertiary">@{player.username}</span>}
        </div>
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">{formatDay(player.firstSeen)}</td>
      <td className="py-2 pr-3 whitespace-nowrap">{formatDay(player.lastSeen)}</td>
      <td className="py-2 pr-3 text-right tabular-nums">{player.saves}</td>
      <td className="py-2 pr-3 text-right tabular-nums">{player.scores}</td>
      <td className="py-2 pr-3 text-right tabular-nums">{player.purchases ?? NOTHING_YET_MARK}</td>
      <td className="py-2 text-right">
        <button
          type="button"
          className={PANEL_DANGER_BUTTON}
          disabled={isBusy}
          aria-label={`Remove ${name}'s data`}
          onClick={() => onRemove(player)}
        >
          Remove data
        </button>
      </td>
    </tr>
  );
}

/** The props of `RemovePlayerConfirmation`. */
interface RemovePlayerConfirmationProps {
  player: PlayerView;
  isBusy: boolean;
  onConfirm: (player: PlayerView, confirmName: string) => void;
  onCancel: () => void;
}

/**
 * Asks for the player's Discord name before their data goes; the button stays disabled until it matches.
 * @param props - The player and what to do.
 * @returns The confirmation.
 */
function RemovePlayerConfirmation({ player, isBusy, onConfirm, onCancel }: RemovePlayerConfirmationProps) {
  const fieldId = useId();
  const [typedName, setTypedName] = useState('');
  const fieldRef = useRef<HTMLInputElement>(null);
  const name = confirmationNameOf(player);
  const isConfirmed = isConfirmedName(typedName, name);

  // The list can be 50 rows long: focusing the field brings the confirmation into view wherever Remove was pressed.
  useEffect(() => {
    fieldRef.current?.focus();
  }, []);

  const confirm = (event: FormEvent) => {
    event.preventDefault();

    if (isConfirmed && !isBusy) {
      onConfirm(player, typedName);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 rounded-md border border-red-500/40 bg-red-500/5 p-3"
      aria-label="Remove this player's data"
      onSubmit={confirm}
    >
      <h4 className="text-sm font-semibold text-bolt-elements-textPrimary">Remove this player's data</h4>
      <p className={PANEL_TEXT}>
        Type <span className="font-mono text-bolt-elements-textPrimary">{name}</span> to delete{' '}
        {player.displayName || name}'s saves, game data and scores in this game from your Supabase project. Their
        account, their place on the Discord Invite Only list and their payment records are kept. This cannot be undone.
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={fieldId} className="text-sm text-bolt-elements-textPrimary">
          Discord name
        </label>
        <input
          id={fieldId}
          ref={fieldRef}
          className={PANEL_INPUT}
          autoComplete="off"
          placeholder={name}
          value={typedName}
          onChange={(event) => setTypedName(event.target.value)}
        />
      </div>
      <div className="flex gap-2">
        <button type="submit" className={PANEL_DANGER_BUTTON} disabled={isBusy || !isConfirmed}>
          <span className="i-ph:trash" aria-hidden="true" />
          Remove this player's data
        </button>
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The props of `PlayerListCard`. */
interface PlayerListCardProps {
  playersPage: PlayersPage | null;
  isBusy: boolean;
  removingPlayer: PlayerView | null;
  onSearch: (search: string) => void;
  onPage: (page: number) => void;
  onRefresh: () => void;
  onRemove: (player: PlayerView | null) => void;
  onConfirmRemove: (player: PlayerView, confirmName: string) => void;
}

/**
 * The live list: search, the players of one page, the pages, and the removal confirmation.
 * @param props - The page and what the controls do.
 * @returns The card.
 */
function PlayerListCard({
  playersPage,
  isBusy,
  removingPlayer,
  onSearch,
  onPage,
  onRefresh,
  onRemove,
  onConfirmRemove,
}: PlayerListCardProps) {
  const searchFieldId = useId();
  const [searchText, setSearchText] = useState('');
  const pageCount = playersPage === null ? 1 : Math.max(1, Math.ceil(playersPage.total / playersPage.pageSize));
  const page = playersPage?.page ?? 1;

  const search = (event: FormEvent) => {
    event.preventDefault();
    onSearch(searchText.trim());
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className={PANEL_HEADING}>This game's players</h3>
        <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onRefresh}>
          <span className="i-ph:arrow-clockwise" aria-hidden="true" />
          Read again
        </button>
      </div>
      <p className={classNames(PANEL_TEXT, 'flex items-center gap-1.5')}>
        <span className="i-ph:database shrink-0" aria-hidden="true" />
        {PLAYERS_LIVE_TEXT}
      </p>

      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" role="search" onSubmit={search}>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={searchFieldId} className="text-sm text-bolt-elements-textPrimary">
            Search players
          </label>
          <input
            id={searchFieldId}
            className={PANEL_INPUT}
            autoComplete="off"
            maxLength={MAXIMUM_SEARCH_LENGTH}
            placeholder="Discord name or account id"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
        </div>
        <button type="submit" className={PANEL_SECONDARY_BUTTON} disabled={isBusy}>
          <span className="i-ph:magnifying-glass" aria-hidden="true" />
          Search
        </button>
      </form>

      {removingPlayer !== null && (
        <RemovePlayerConfirmation
          key={removingPlayer.discordId}
          player={removingPlayer}
          isBusy={isBusy}
          onConfirm={onConfirmRemove}
          onCancel={() => onRemove(null)}
        />
      )}

      {playersPage === null && <p className={PANEL_TEXT}>Reading this game's players…</p>}
      {playersPage !== null && playersPage.players.length === 0 && (
        <p className={PANEL_TEXT}>
          No players yet. A player appears here once they save, post a score or keep game data in this game.
        </p>
      )}
      {playersPage !== null && playersPage.players.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-bolt-elements-textSecondary" aria-label="Players">
            <thead className="text-xs uppercase tracking-wide text-bolt-elements-textTertiary">
              <tr>
                <th className="pb-2 pr-3 font-medium">Player</th>
                <th className="pb-2 pr-3 font-medium">First seen</th>
                <th className="pb-2 pr-3 font-medium">Last seen</th>
                <th className="pb-2 pr-3 text-right font-medium">Saves</th>
                <th className="pb-2 pr-3 text-right font-medium">Scores</th>
                <th className="pb-2 pr-3 text-right font-medium">Purchases</th>
                <th className="pb-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {playersPage.players.map((player) => (
                <PlayerRow key={player.discordId} player={player} isBusy={isBusy} onRemove={onRemove} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {playersPage !== null && (
        <nav className="flex flex-wrap items-center justify-between gap-2" aria-label="Pages of players">
          <span className="text-xs text-bolt-elements-textTertiary">
            Page {page} of {pageCount} · {playersPage.total} {playersPage.total === 1 ? 'player' : 'players'}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              disabled={isBusy || page <= 1}
              onClick={() => onPage(page - 1)}
            >
              <span className="i-ph:caret-left" aria-hidden="true" />
              Previous
            </button>
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              disabled={isBusy || page >= pageCount}
              onClick={() => onPage(page + 1)}
            >
              Next
              <span className="i-ph:caret-right" aria-hidden="true" />
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}

/** The props of `SaveLimitsCard`. */
interface SaveLimitsCardProps {
  limits: SaveLimits;
  isBusy: boolean;
  onSave: (limits: SaveLimits) => Promise<boolean>;
}

/**
 * The game's save limits: slots per player and the largest save, checked before anything is sent.
 * @param props - The limits in force and how to save new ones.
 * @returns The card.
 */
function SaveLimitsCard({ limits, isBusy, onSave }: SaveLimitsCardProps) {
  const fieldIds = { slots: useId(), size: useId(), problem: useId() };
  const [slotsText, setSlotsText] = useState(String(limits.maxSaveSlots));
  const [kilobytesText, setKilobytesText] = useState(String(Math.round(limits.maxSaveBytes / BYTES_PER_KILOBYTE)));
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setSlotsText(String(limits.maxSaveSlots));
    setKilobytesText(String(Math.round(limits.maxSaveBytes / BYTES_PER_KILOBYTE)));
  }, [limits.maxSaveSlots, limits.maxSaveBytes]);

  const save = async (event: FormEvent) => {
    event.preventDefault();

    const check = checkSaveLimits(slotsText, kilobytesText);

    if (!check.ok) {
      setProblem(check.message);
      return;
    }

    setProblem(null);

    if (await onSave(check.limits)) {
      toast.success('Save limits saved.');
    }
  };

  return (
    <form className={classNames(PANEL_CARD, 'flex flex-col gap-3')} noValidate onSubmit={(event) => void save(event)}>
      <h3 className={PANEL_HEADING}>Save limits</h3>
      <p className={PANEL_TEXT}>
        Each player can keep this many save slots in this game, each no larger than this. Saves already kept stay; a
        save over a lowered size is refused at its next write.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.slots} className="text-sm text-bolt-elements-textPrimary">
            Save slots per player
          </label>
          <input
            id={fieldIds.slots}
            className={PANEL_INPUT}
            type="number"
            inputMode="numeric"
            min={FEWEST_SAVE_SLOTS}
            max={MOST_SAVE_SLOTS}
            aria-describedby={problem ? fieldIds.problem : undefined}
            value={slotsText}
            onChange={(event) => setSlotsText(event.target.value)}
          />
          <span className="text-xs text-bolt-elements-textTertiary">From 1 to 100.</span>
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.size} className="text-sm text-bolt-elements-textPrimary">
            Largest save (KB)
          </label>
          <input
            id={fieldIds.size}
            className={PANEL_INPUT}
            type="number"
            inputMode="numeric"
            min={SMALLEST_SAVE_KILOBYTES}
            max={LARGEST_SAVE_KILOBYTES}
            aria-describedby={problem ? fieldIds.problem : undefined}
            value={kilobytesText}
            onChange={(event) => setKilobytesText(event.target.value)}
          />
          <span className="text-xs text-bolt-elements-textTertiary">From 1 KB to 1024 KB (1 MB).</span>
        </div>
      </div>
      {problem && (
        <p id={fieldIds.problem} role="alert" className="text-sm text-red-600 dark:text-red-400">
          {problem}
        </p>
      )}
      <div>
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy}>
          <span className="i-ph:floppy-disk" aria-hidden="true" />
          Save limits
        </button>
      </div>
    </form>
  );
}

/**
 * The Players section.
 * @param props - The section props.
 * @returns The section.
 */
export function PlayersSection({ projectId, status }: BackendSectionProps) {
  const gameId = status.settings.gameId;
  const hasBackend = status.supabase !== null && gameId !== null;
  const [query, setQuery] = useState({ search: '', page: 1 });
  const [playersPage, setPlayersPage] = useState<PlayersPage | null>(null);
  const [removingPlayer, setRemovingPlayer] = useState<PlayerView | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const load = useCallback(async () => {
    if (!hasBackend || gameId === null) {
      return;
    }

    const answer = await callPlayersRoute<PlayersPage>(projectId, gameId, query);

    if (answer.ok) {
      setPlayersPage(answer.value);
      setRefusal(null);
    } else {
      setRefusal(answer);
    }
  }, [projectId, gameId, hasBackend, query]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!hasBackend || gameId === null) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>
          Players, their saves and save limits live in this game's backend. Set one up first.
        </p>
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

  const saveLimits = async (limits: SaveLimits): Promise<boolean> => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await callPlayersRoute<SaveLimits>(projectId, gameId, { action: 'limits', ...limits });

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return false;
    }

    setPlayersPage((current) => (current === null ? current : { ...current, limits: answer.value }));

    return true;
  };

  const removePlayer = async (player: PlayerView, confirmName: string) => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await callPlayersRoute<PlayerRemoval>(projectId, gameId, {
      action: 'remove-player',
      discordId: player.discordId,
      confirmName,
    });

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    toast.success(removalSummaryOf(confirmationNameOf(player), answer.value));
    setRemovingPlayer(null);
    await load();
  };

  return (
    <div className="flex flex-col gap-4">
      {refusal && <RefusalMessage refusal={refusal} />}
      <PlayerListCard
        playersPage={playersPage}
        isBusy={isBusy}
        removingPlayer={removingPlayer}
        onSearch={(search) => setQuery({ search, page: 1 })}
        onPage={(page) => setQuery((current) => ({ ...current, page }))}
        onRefresh={() => void load()}
        onRemove={setRemovingPlayer}
        onConfirmRemove={(player, confirmName) => void removePlayer(player, confirmName)}
      />
      {playersPage !== null && <SaveLimitsCard limits={playersPage.limits} isBusy={isBusy} onSave={saveLimits} />}
    </div>
  );
}
