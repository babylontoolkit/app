/**
 * What staff do with published games (SPEC §4.8, §4.10): review gallery submissions, answer reports, and find any
 * game by its link to take it out of the gallery or down for good.
 *
 * The three lists live together because one removal changes all of them.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { ConfirmGameDialog } from '~/components/projects/ConfirmGameDialog';
import type { GalleryDecision, StaffGame } from '~/types/gallery';
import { classNames } from '~/utils/classNames';

const GALLERY_URL = '/api/admin/gallery';
const REPORTS_URL = '/api/admin/reports';

/** An open report. It names a game by its share id only. */
interface GameReport {
  id: string;
  shareId: string;
  reason?: string;
  createdAt: string;
}

/**
 * Ask an admin route.
 * @throws A sentence for the person at the screen.
 */
async function ask<Answer>(url: string, body?: unknown): Promise<Answer> {
  const init: RequestInit | undefined = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined;

  const response = await fetch(url, init).catch(() => undefined);
  const answer = (await response?.json().catch(() => undefined)) as (Answer & { message?: string }) | undefined;

  if (!response?.ok || !answer) {
    throw new Error(answer?.message ?? 'The server did not answer. Please try again.');
  }

  return answer;
}

/** One published game by its link or share id. */
async function findGame(text: string): Promise<StaffGame> {
  return (await ask<{ game: StaffGame }>(`${GALLERY_URL}?find=${encodeURIComponent(text)}`)).game;
}

async function decide(shareId: string, decision: GalleryDecision): Promise<StaffGame> {
  return (await ask<{ game: StaffGame }>(GALLERY_URL, { shareId, decision })).game;
}

function showError(error: unknown): void {
  toast.error(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
}

export function PublishedGamesSection() {
  const [submissions, setSubmissions] = useState<StaffGame[]>([]);
  const [reports, setReports] = useState<GameReport[]>([]);
  const [foundGame, setFoundGame] = useState<StaffGame>();

  /** The game the open question is about. */
  const [gameToRemove, setGameToRemove] = useState<StaffGame>();

  const refresh = useCallback(async (): Promise<void> => {
    const [gallery, queue] = await Promise.allSettled([
      ask<{ submissions: StaffGame[] }>(GALLERY_URL),
      ask<{ reports: GameReport[] }>(REPORTS_URL),
    ]);

    // A list that could not be read keeps what it shows.
    if (gallery.status === 'fulfilled') {
      setSubmissions(gallery.value.submissions);
    }

    if (queue.status === 'fulfilled') {
      setReports(queue.value.reports);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);

  /** Show the game as it is now wherever it is on screen. */
  const showDecided = async (decided: StaffGame): Promise<void> => {
    setFoundGame((current) => (current?.shareId === decided.shareId ? decided : current));
    await refresh();
  };

  const decideListing = async (game: StaffGame, decision: 'approve' | 'reject', doneMessage: string) => {
    try {
      await showDecided(await decide(game.shareId, decision));
      toast.success(doneMessage);
    } catch (error) {
      showError(error);

      // The refusal usually means this list is out of date.
      await refresh();
    }
  };

  const remove = async (game: StaffGame): Promise<void> => {
    const removed = await decide(game.shareId, 'remove');

    setGameToRemove(undefined);
    toast.success(`${game.title} was removed.`);
    await showDecided(removed);
  };

  /** A report names no title, and the question must. */
  const askToRemoveReported = async (report: GameReport): Promise<void> => {
    try {
      setGameToRemove(await findGame(report.shareId));
    } catch (error) {
      showError(error);
    }
  };

  const dismiss = async (report: GameReport): Promise<void> => {
    try {
      await ask(REPORTS_URL, { id: report.id, action: 'dismiss' });
      toast.success('Report dismissed.');
      await refresh();
    } catch (error) {
      showError(error);
    }
  };

  return (
    <>
      <section>
        <SectionTitle>Gallery submissions</SectionTitle>
        {submissions.length === 0 ? (
          <EmptyNote>Nothing awaiting review.</EmptyNote>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {submissions.map((game) => (
              <GameRow key={game.shareId} game={game}>
                <RowButton
                  tone="good"
                  label={`Approve ${game.title}`}
                  onClick={() => decideListing(game, 'approve', 'Featured in the gallery.')}
                >
                  Approve
                </RowButton>
                <RowButton label={`Reject ${game.title}`} onClick={() => decideListing(game, 'reject', 'Rejected.')}>
                  Reject
                </RowButton>
                <RowButton tone="danger" label={`Remove game: ${game.title}`} onClick={() => setGameToRemove(game)}>
                  Remove game
                </RowButton>
              </GameRow>
            ))}
          </ul>
        )}
      </section>

      <section>
        <SectionTitle>Find a published game</SectionTitle>
        <FindGameForm onFound={setFoundGame} />
        {foundGame && (
          <ul className="mt-2">
            <GameRow game={foundGame} showsState>
              {foundGame.galleryStatus === 'approved' && (
                <RowButton
                  label={`Take out of the gallery: ${foundGame.title}`}
                  onClick={() => decideListing(foundGame, 'reject', 'Taken out of the gallery. Its link still works.')}
                >
                  Take out of the gallery
                </RowButton>
              )}
              {!foundGame.removedAt && (
                <RowButton
                  tone="danger"
                  label={`Remove game: ${foundGame.title}`}
                  onClick={() => setGameToRemove(foundGame)}
                >
                  Remove game
                </RowButton>
              )}
            </GameRow>
          </ul>
        )}
      </section>

      <section>
        <SectionTitle>Reported games</SectionTitle>
        {reports.length === 0 ? (
          <EmptyNote>No open reports.</EmptyNote>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {reports.map((report) => (
              <ReportRow
                key={report.id}
                report={report}
                onRemove={() => askToRemoveReported(report)}
                onDismiss={() => dismiss(report)}
              />
            ))}
          </ul>
        )}
      </section>

      {gameToRemove && (
        <ConfirmGameDialog
          title={`Remove “${gameToRemove.title}”?`}
          confirmLabel="Remove game"
          busyLabel="Removing…"
          failureTitle="The game was not completely removed"
          onConfirm={() => remove(gameToRemove)}
          onClose={() => setGameToRemove(undefined)}
        >
          Its files are deleted, its link stops working for everyone, and its owner cannot publish it again.
          {describeOpenReports(gameToRemove.openReports)} This cannot be undone.
        </ConfirmGameDialog>
      )}
    </>
  );
}

function describeOpenReports(count: number): string {
  if (count === 0) {
    return '';
  }

  return count === 1 ? ' Its open report is closed.' : ` Its ${count} open reports are closed.`;
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold text-bolt-elements-textPrimary">{children}</h3>;
}

function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm text-bolt-elements-textSecondary">{children}</p>;
}

const FIND_FIELD_ID = 'find-published-game';

/** Reaches every published game, also those nobody submitted or reported. */
function FindGameForm({ onFound }: { onFound: (game: StaffGame | undefined) => void }) {
  const [text, setText] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [problem, setProblem] = useState<string>();

  const search = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    onFound(undefined);
    setProblem(undefined);
    setIsSearching(true);

    try {
      onFound(await findGame(text));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The game could not be looked up.');
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <form className="mt-2 flex flex-col gap-1" onSubmit={(event) => void search(event)}>
      <label htmlFor={FIND_FIELD_ID} className="text-xs text-bolt-elements-textSecondary">
        Paste a game&apos;s link or its ID
      </label>
      <div className="flex gap-2">
        <input
          id={FIND_FIELD_ID}
          value={text}
          onChange={(event) => setText(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-1.5 text-sm text-bolt-elements-textPrimary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        />
        <button
          type="submit"
          disabled={isSearching || text.trim() === ''}
          className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.plain)}
        >
          {isSearching ? 'Looking…' : 'Find'}
        </button>
      </div>
      {problem && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {problem}
        </p>
      )}
    </form>
  );
}

const ROW =
  'flex flex-wrap items-center gap-2 px-3 py-2 rounded-md border border-bolt-elements-borderColor text-bolt-elements-textSecondary';

const ROW_BUTTON =
  'text-xs px-2 py-1 rounded disabled:opacity-50 aria-disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500';

const ROW_BUTTON_TONES = {
  plain: 'bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
  good: 'bg-green-500/10 text-green-700 dark:text-green-400 hover:bg-green-500/20',
  danger: 'bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20',
};

interface RowButtonProps {
  children: ReactNode;

  /** The accessible name: the visible words are the same in every row. */
  label: string;
  tone?: keyof typeof ROW_BUTTON_TONES;
  onClick: () => void | Promise<void>;
}

/** One action of a row. Off while it runs, so a double click decides once; it keeps the keyboard focus. */
function RowButton({ children, label, tone = 'plain', onClick }: RowButtonProps) {
  const [isBusy, setIsBusy] = useState(false);

  const run = async (): Promise<void> => {
    if (isBusy) {
      return;
    }

    setIsBusy(true);
    await onClick();
    setIsBusy(false);
  };

  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={isBusy}
      onClick={() => void run()}
      className={classNames(ROW_BUTTON, ROW_BUTTON_TONES[tone])}
    >
      {children}
    </button>
  );
}

function PlayLink({ url, label }: { url: string; label: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={label}
      aria-label={label}
      className="flex rounded p-1 hover:text-bolt-elements-textPrimary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
    >
      <span className="i-ph:play" aria-hidden="true" />
    </a>
  );
}

/** Where a game stands, for one that was looked up rather than listed. */
function describeState({ removedAt, galleryStatus, openReports }: StaffGame): string {
  if (removedAt) {
    return `Removed on ${new Date(removedAt).toLocaleDateString()}`;
  }

  const listing = {
    none: 'Online, not in the gallery',
    pending: 'Online, waiting for a gallery review',
    approved: 'In the gallery',
    rejected: 'Online, not accepted into the gallery',
  }[galleryStatus];

  return openReports > 0 ? `${listing} · ${openReports} open ${openReports === 1 ? 'report' : 'reports'}` : listing;
}

interface GameRowProps {
  game: StaffGame;

  /** Say where the game stands. A submission is in a list that says it. */
  showsState?: boolean;
  children: ReactNode;
}

function GameRow({ game, showsState, children }: GameRowProps) {
  return (
    <li className={ROW}>
      <div className="flex-1 min-w-40">
        <div className="text-sm text-bolt-elements-textPrimary truncate">{game.title}</div>
        {game.description && <div className="text-xs truncate">{game.description}</div>}
        {game.repositoryUrl && (
          <a
            href={game.repositoryUrl}
            target="_blank"
            rel="noreferrer"
            className="block truncate text-xs underline hover:text-bolt-elements-textPrimary"
          >
            {game.repositoryUrl.replace('https://', '')}
          </a>
        )}
        {showsState && <div className="text-xs">{describeState(game)}</div>}
      </div>
      {!game.removedAt && <PlayLink url={game.url} label={`Play ${game.title}`} />}
      {children}
    </li>
  );
}

interface ReportRowProps {
  report: GameReport;
  onRemove: () => Promise<void>;
  onDismiss: () => Promise<void>;
}

function ReportRow({ report, onRemove, onDismiss }: ReportRowProps) {
  return (
    <li className={ROW}>
      <div className="flex-1 min-w-40">
        <div className="text-sm text-bolt-elements-textPrimary break-words">{report.reason || '(no reason given)'}</div>
        <div className="text-xs text-bolt-elements-textTertiary">{report.shareId}</div>
      </div>
      {/* The platform route: a report carries no address. In production it redirects to the game's own. */}
      <PlayLink url={`/app/${report.shareId}`} label={`Play the reported game ${report.shareId}`} />
      <RowButton tone="danger" label={`Remove game: ${report.shareId}`} onClick={onRemove}>
        Remove game
      </RowButton>
      <RowButton label={`Dismiss the report: ${report.shareId}`} onClick={onDismiss}>
        Dismiss
      </RowButton>
    </li>
  );
}
