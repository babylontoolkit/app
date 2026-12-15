/**
 * "Shared games" on the dashboard (SPEC §4.8).
 *
 * These live on the server, not in the projects folder, so the section asks the server and nothing else. It
 * shows while the folder is closed and in browsers that cannot build (Safari, phones), and it is the only place
 * to manage a game whose project is gone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { localViewerStore } from '~/lib/persistence/local-owner';
import {
  listPublishedGames,
  offlineGamesCount,
  PublishedGameError,
  takePublishedGameOffline,
} from '~/lib/share/published-games-client';
import type { PublishedGameCard as PublishedGame } from '~/types/published-game';
import { ConfirmGameDialog } from './ConfirmGameDialog';
import { EditGameDialog } from './EditGameDialog';
import { PublishedGameCard } from './PublishedGameCard';

/** Nobody is signed in, or the account cannot publish yet: there are no games to show and nothing went wrong. */
const NO_ACCESS_STATUSES: readonly number[] = [401, 403];

const HEADING_ID = 'published-games';

interface PublishedGamesState {
  /** `undefined` until the server has answered once. */
  games?: PublishedGame[];

  /** Set only while there is nothing to show instead. */
  error?: string;
}

async function readGames(): Promise<PublishedGamesState> {
  try {
    return { games: (await listPublishedGames()).games };
  } catch (error) {
    const hasNoAccess = error instanceof PublishedGameError && NO_ACCESS_STATUSES.includes(error.statusCode);

    return hasNoAccess
      ? { games: [] }
      : { error: error instanceof Error ? error.message : 'Your shared games could not be loaded.' };
  }
}

/**
 * The signed-in account's games, read when the section opens, when the account changes, when the window gets
 * focus (a game may have been published in another tab) and when a project is deleted together with its game.
 */
function usePublishedGames() {
  const viewer = useStore(localViewerStore);
  const viewerId = viewer.status === 'user' ? viewer.id : undefined;
  const [state, setState] = useState<PublishedGamesState>({});

  /** Only the newest answer counts: an older one may be another account's. */
  const latestRequest = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++latestRequest.current;
    const next = await readGames();

    if (request === latestRequest.current) {
      // A failed re-read keeps the games already on screen.
      setState((current) => (next.games || !current.games ? next : current));
    }
  }, []);

  useEffect(() => {
    const onFocus = (): void => void refresh();

    latestRequest.current++;
    setState({});

    if (!viewerId) {
      return undefined;
    }

    onFocus();
    window.addEventListener('focus', onFocus);

    const stopListening = offlineGamesCount.listen(onFocus);

    return () => {
      window.removeEventListener('focus', onFocus);
      stopListening();
    };
  }, [viewerId, refresh]);

  /** Show a change the server has confirmed, without waiting for the next reading. */
  const changeGames = useCallback((change: (games: PublishedGame[]) => PublishedGame[]): void => {
    setState((current) => (current.games ? { games: change(current.games) } : current));
  }, []);

  return { ...state, refresh, changeGames };
}

function copyLink(game: PublishedGame): void {
  // Relative in local development; resolved here, never concatenated.
  const link = new URL(game.url, window.location.origin).toString();

  navigator.clipboard.writeText(link).then(
    () => toast.success('Link copied.'),
    () => toast.error(`The link could not be copied. It is ${link}`),
  );
}

/** The question on screen, if any. */
type OpenDialog = { kind: 'edit' | 'take-offline'; game: PublishedGame };

export function PublishedGames() {
  const { games, error, refresh, changeGames } = usePublishedGames();
  const [dialog, setDialog] = useState<OpenDialog>();

  /** Read again as well: after a refusal the game on screen may be out of date. */
  const closeDialog = (): void => {
    setDialog(undefined);
    void refresh();
  };

  const finishEdit = (saved: PublishedGame): void => {
    changeGames((current) => current.map((game) => (game.shareId === saved.shareId ? saved : game)));
    closeDialog();
    toast.success('Saved.');
  };

  const takeOffline = async (game: PublishedGame): Promise<void> => {
    await takePublishedGameOffline(game.shareId);
    changeGames((current) => current.filter((candidate) => candidate.shareId !== game.shareId));
    closeDialog();
    toast.success(`${game.title} is offline.`);
  };

  if (!error && !games?.length) {
    return null;
  }

  return (
    <section className="w-full max-w-6xl mx-auto px-6 pb-10" aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} tabIndex={-1} className="text-xl font-semibold text-bolt-elements-textPrimary outline-none">
        Shared games
      </h2>
      {error && (
        <p className="mt-2 text-sm text-bolt-elements-textSecondary" role="alert">
          {error}{' '}
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded bg-transparent text-bolt-elements-textPrimary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
          >
            Try again
          </button>
        </p>
      )}
      {games && (
        <>
          <p className="mt-1 text-bolt-elements-textSecondary">
            Playable by anyone with the link, whether or not the project is on this computer. Each one is in our
            Gallery, as Public or Private.
          </p>
          <ul className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {games.map((game) => (
              <li key={game.shareId} className="grid min-w-0">
                <PublishedGameCard
                  game={game}
                  onCopyLink={() => copyLink(game)}
                  onEdit={() => setDialog({ kind: 'edit', game })}
                  onTakeOffline={() => setDialog({ kind: 'take-offline', game })}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {dialog?.kind === 'edit' && <EditGameDialog game={dialog.game} onSaved={finishEdit} onClose={closeDialog} />}
      {dialog?.kind === 'take-offline' && (
        <ConfirmGameDialog
          title={`Take “${dialog.game.title}” offline?`}
          confirmLabel="Take it offline"
          busyLabel="Taking it offline…"
          failureTitle="Your game is still online"
          listHeadingId={HEADING_ID}
          onConfirm={() => takeOffline(dialog.game)}
          onClose={closeDialog}
        >
          Nobody can play it any more, and its link will never work again. If you share the project later, it gets a new
          link. This cannot be undone.
        </ConfirmGameDialog>
      )}
    </section>
  );
}
