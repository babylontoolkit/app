/**
 * Bring data over from a Discord Game Server (supabase-game-backend T28, D18, D50): choose the export file, see what
 * will come in, what is already here and what cannot come over, answer the board kind questions, import, and read
 * the counts from both sides with every skipped record and its reason.
 *
 * The file goes from this browser to the App Builder route, and on to the kit's function in the developer's own
 * Supabase; nothing keeps a copy. A live shop moves in three steps, shown here in order: import, switch Xsolla's
 * payment address, import once more.
 */
import { useState, type ChangeEvent } from 'react';
import type {
  BoardKindQuestion,
  ImportCounts,
  ImportKind,
  ImportReport,
  ImportSkip,
} from '~/routes/api.projects.$projectId.backend.import';
import { classNames } from '~/utils/classNames';
import {
  PANEL_CARD,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';

/** The dialog's title. */
export const IMPORT_DIALOG_TITLE = 'Bring data over from a game server';

/** What the dialog says a damaged or foreign file is. */
export const NOT_AN_EXPORT_TEXT = 'This file is not a game server export, or it is damaged. Nothing was written.';

/** The largest file the panel takes (as the route and the kit's function). */
export const MAXIMUM_FILE_BYTES = 50 * 1024 * 1024;

/** The rows of the counts tables, in order, with their words. */
export const IMPORT_KIND_LABELS: Record<ImportKind, string> = {
  boards: 'Boards',
  seasons: 'Seasons',
  scores: 'Scores',
  players: 'Players',
  hiddenPlayers: 'Hidden players',
  products: 'Products',
  orders: 'Orders',
  ownedItems: 'Owned items',
  subscriptions: 'Subscriptions',
  inviteEntries: 'Invite list',
};

/** Why a record was skipped, in words. */
export const SKIP_REASON_TEXT: Record<string, string> = {
  not_a_discord_player: 'Not a Discord account, so it has no player here',
  player_already_has_a_score_here: 'This player already has a score on this board and season',
  board_id_not_allowed: 'The board ID cannot be used here',
  product_id_not_allowed: 'The product ID cannot be used here',
  unknown_provider: 'Not an Xsolla order or a grant by hand',
  order_of_another_game: 'This order belongs to another game of this backend',
  subscription_of_another_game: 'This subscription belongs to another game of this backend',
  username_not_allowed: 'Not a Discord username',
  account_already_on_the_list: 'That Discord account is already on the list; the name was added without its lock',
};

/** The records a game server has that never come over, in words. */
export const NOT_BROUGHT_OVER_TEXT: Record<string, string> = {
  friends: 'Friends (there is no friends list any more)',
  sign_ins: 'Current sign-ins (players sign in once more)',
  unfinished_checkouts: 'Unfinished checkouts',
  admin_accounts: 'Admin accounts',
  bans: 'Bans (they stay on the game server)',
};

/** One game of a chosen file. */
interface FileGame {
  gameId: string;
  name: string | null;
}

/** The props of `ImportDialog`. */
export interface ImportDialogProps {
  projectId: string;

  /** This project's game ID. */
  gameId: string;

  /** Xsolla's payment address for this game (`<function url>/xsolla/<gameId>`), or `null` when not known. */
  paymentAddress: string | null;
  onClose: () => void;
}

/** What the route answered. */
type RouteResult = { report: ImportReport } | { error: string };

/**
 * The games of an export file, read in this browser to pick one.
 * @param text - The file's text.
 * @returns Its games, or `null` when it is not an export file this panel reads.
 */
export function exportFileGames(text: string): FileGame[] | null {
  try {
    const file = JSON.parse(text) as Record<string, unknown>;

    if (file?.format !== 'discord-game-server-export' || !Array.isArray(file.games)) {
      return null;
    }

    return file.games
      .filter((game): game is Record<string, unknown> => typeof game?.gameId === 'string')
      .map((game) => ({ gameId: String(game.gameId), name: typeof game.name === 'string' ? game.name : null }));
  } catch {
    return null;
  }
}

/**
 * Sends the file for a preview or the import.
 * @param props - Where to.
 * @param file - The file.
 * @param options - The file's game, the board answers, and whether it is a preview.
 * @returns The report, or the refusal's sentence.
 */
async function sendImport(
  props: ImportDialogProps,
  file: File,
  options: { sourceGameId: string; boardKinds: Record<string, string>; dryRun: boolean },
): Promise<RouteResult> {
  const address = new URLSearchParams({ gameId: props.gameId, sourceGameId: options.sourceGameId });

  if (options.dryRun) {
    address.set('dryRun', '1');
  }

  if (Object.keys(options.boardKinds).length > 0) {
    address.set('boardKinds', JSON.stringify(options.boardKinds));
  }

  try {
    const response = await fetch(`/api/projects/${props.projectId}/backend/import?${address}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: file,
    });
    const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

    if (!response.ok || !answer?.report) {
      return { error: typeof answer?.message === 'string' ? answer.message : 'The import did not work.' };
    }

    return { report: answer.report as ImportReport };
  } catch {
    return { error: 'The App Builder could not be reached.' };
  }
}

/**
 * The dialog.
 * @param props - The project, its game, Xsolla's payment address, and how to close.
 * @returns The dialog.
 */
export function ImportDialog(props: ImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [games, setGames] = useState<FileGame[]>([]);
  const [sourceGameId, setSourceGameId] = useState('');
  const [preview, setPreview] = useState<ImportReport | null>(null);
  const [result, setResult] = useState<ImportReport | null>(null);
  const [boardKinds, setBoardKinds] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const runPreview = async (chosen: File, gameOfFile: string) => {
    setIsBusy(true);
    setProblem(null);
    setPreview(null);
    setResult(null);

    const answer = await sendImport(props, chosen, { sourceGameId: gameOfFile, boardKinds: {}, dryRun: true });

    setIsBusy(false);

    if ('error' in answer) {
      setProblem(answer.error);
      return;
    }

    setPreview(answer.report);
    setBoardKinds({});
  };

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0] ?? null;

    setFile(chosen);
    setGames([]);
    setPreview(null);
    setResult(null);
    setProblem(null);

    if (!chosen) {
      return;
    }

    if (chosen.size > MAXIMUM_FILE_BYTES) {
      setProblem('This file is larger than 50 MB.');
      return;
    }

    const fileGames = exportFileGames(await chosen.text());

    if (!fileGames || fileGames.length === 0) {
      setProblem(NOT_AN_EXPORT_TEXT);
      return;
    }

    const preferred = fileGames.find((game) => game.gameId === props.gameId) ?? fileGames[0];

    setGames(fileGames);
    setSourceGameId(preferred.gameId);

    if (fileGames.length === 1) {
      await runPreview(chosen, preferred.gameId);
    }
  };

  const runImport = async () => {
    if (!file || !preview) {
      return;
    }

    setIsBusy(true);
    setProblem(null);

    const answer = await sendImport(props, file, { sourceGameId, boardKinds, dryRun: false });

    setIsBusy(false);

    if ('error' in answer) {
      setProblem(answer.error);
      return;
    }

    setResult(answer.report);
  };

  const questions = preview?.questions ?? [];
  const isAnswered = questions.every((question) => boardKinds[question.boardId]);

  return (
    <div className="overlay-centered fixed inset-0 z-max flex items-start justify-center overflow-y-auto bg-black/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={IMPORT_DIALOG_TITLE}
        className={classNames(PANEL_CARD, 'my-auto flex w-full max-w-2xl flex-col gap-4 shadow-xl')}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className={PANEL_HEADING}>{IMPORT_DIALOG_TITLE}</h3>
            <p className={`${PANEL_TEXT} mt-1`}>
              Export the game from the game server ("discord-game-server admin export-games"), then choose the file. It
              goes into this game's own Supabase; codewrx keeps no copy. Nothing is written before you press Import.
            </p>
          </div>
          <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={props.onClose}>
            Close
          </button>
        </div>

        {result === null && (
          <div className="flex flex-col gap-2">
            <label htmlFor="import-file" className="text-sm text-bolt-elements-textPrimary">
              Export file
            </label>
            <input
              id="import-file"
              type="file"
              accept=".json,application/json"
              className={PANEL_INPUT}
              disabled={isBusy}
              onChange={(event) => void chooseFile(event)}
            />
            {games.length > 1 && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="import-game" className="text-sm text-bolt-elements-textPrimary">
                    Game in the file
                  </label>
                  <select
                    id="import-game"
                    className={PANEL_INPUT}
                    value={sourceGameId}
                    onChange={(event) => setSourceGameId(event.target.value)}
                  >
                    {games.map((game) => (
                      <option key={game.gameId} value={game.gameId}>
                        {game.name ? `${game.name} (${game.gameId})` : game.gameId}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className={PANEL_SECONDARY_BUTTON}
                  disabled={isBusy || !file}
                  onClick={() => file && void runPreview(file, sourceGameId)}
                >
                  Preview
                </button>
              </div>
            )}
          </div>
        )}

        {isBusy && <p className={PANEL_TEXT}>Reading the file…</p>}

        {problem && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {problem}
          </p>
        )}

        {preview && result === null && (
          <>
            <CountsTable
              caption={`What comes in from ${preview.sourceGameId}`}
              columns={[
                ['In the file', preview.inFile],
                ['Will come in', preview.willAdd ?? {}],
                ['Already here', preview.existing],
                ['Brought up to date', preview.updated],
              ]}
            />
            {questions.length > 0 && (
              <BoardKindQuestions
                questions={questions}
                answers={boardKinds}
                onAnswer={(boardId, kind) => setBoardKinds({ ...boardKinds, [boardId]: kind })}
              />
            )}
            <SkippedList skipped={preview.skipped} total={preview.skippedTotal} heading="What cannot come over" />
            <NotBroughtOver names={preview.notBroughtOver} />
            <LiveShopSteps paymentAddress={props.paymentAddress} />
            <div className="flex justify-end">
              <button
                type="button"
                className={PANEL_PRIMARY_BUTTON}
                disabled={isBusy || !isAnswered}
                onClick={() => void runImport()}
              >
                Import
              </button>
            </div>
          </>
        )}

        {result && (
          <>
            <p className={PANEL_TEXT} role="status">
              Brought over from {result.sourceGameId}. Importing the same file again adds only what is new.
            </p>
            <CountsTable
              caption="The counts on both sides"
              columns={[
                ['In the file', result.inFile],
                ['In your backend now', result.inBackend],
                ['Added', result.added ?? {}],
                ['Brought up to date', result.updated],
              ]}
            />
            <SkippedList skipped={result.skipped} total={result.skippedTotal} heading="Skipped" />
            <LiveShopSteps paymentAddress={props.paymentAddress} />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={PANEL_SECONDARY_BUTTON}
                onClick={() => {
                  setResult(null);
                  setPreview(null);
                  setFile(null);
                  setGames([]);
                }}
              >
                Import another file
              </button>
              <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={props.onClose}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A table of counts, one row per kind of record and one column per count object.
 * @param props - The caption and the columns.
 * @returns The table.
 */
function CountsTable({ caption, columns }: { caption: string; columns: [string, ImportCounts][] }) {
  return (
    <table className="w-full text-sm">
      <caption className="pb-2 text-left font-medium text-bolt-elements-textPrimary">{caption}</caption>
      <thead>
        <tr className="text-left text-bolt-elements-textTertiary">
          <th className="py-1 font-normal">Record</th>
          {columns.map(([heading]) => (
            <th key={heading} className="py-1 text-right font-normal">
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(Object.keys(IMPORT_KIND_LABELS) as ImportKind[]).map((kind) => (
          <tr key={kind} className="border-t border-bolt-elements-borderColor text-bolt-elements-textSecondary">
            <th scope="row" className="py-1 text-left font-normal text-bolt-elements-textPrimary">
              {IMPORT_KIND_LABELS[kind]}
            </th>
            {columns.map(([heading, counts]) => (
              <td key={heading} className="py-1 text-right tabular-nums">
                {counts[kind] ?? 0}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * One Casual / Competitive choice per board that took both game-sent and confirmed scores (D19).
 * @param props - The questions, the answers so far, and how to answer.
 * @returns The questions.
 */
function BoardKindQuestions(props: {
  questions: BoardKindQuestion[];
  answers: Record<string, string>;
  onAnswer: (boardId: string, kind: string) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-bolt-elements-borderColor p-3">
      <legend className="px-1 text-sm font-medium text-bolt-elements-textPrimary">Casual or Competitive?</legend>
      <p className={PANEL_TEXT}>
        These boards took scores from the game itself and confirmed scores from the game server. A Casual board takes
        scores from the game; a Competitive board takes only confirmed scores.
      </p>
      {props.questions.map((question) => (
        <div key={question.boardId} role="radiogroup" aria-label={question.name} className="flex flex-wrap gap-4">
          <span className="min-w-40 text-sm text-bolt-elements-textPrimary">{question.name}</span>
          {['casual', 'competitive'].map((kind) => (
            <label key={kind} className="flex items-center gap-1.5 text-sm text-bolt-elements-textSecondary">
              <input
                type="radio"
                name={`board-kind-${question.boardId}`}
                checked={props.answers[question.boardId] === kind}
                onChange={() => props.onAnswer(question.boardId, kind)}
              />
              {kind === 'casual' ? 'Casual' : 'Competitive'}
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  );
}

/**
 * The records that could not come over, each with its reason.
 * @param props - The list, how many there were in all, and the heading.
 * @returns The list, or nothing when none were skipped.
 */
function SkippedList(props: { skipped: ImportSkip[]; total: number; heading: string }) {
  if (props.total === 0) {
    return null;
  }

  return (
    <section aria-label={props.heading} className="flex flex-col gap-1">
      <h4 className="text-sm font-medium text-bolt-elements-textPrimary">
        {props.heading} ({props.total})
      </h4>
      <ul className="max-h-40 overflow-y-auto text-sm text-bolt-elements-textSecondary">
        {props.skipped.map((skip, index) => (
          <li key={`${skip.kind}-${skip.id}-${index}`}>
            {skip.id}: {SKIP_REASON_TEXT[skip.reason] ?? skip.reason}
          </li>
        ))}
      </ul>
      {props.total > props.skipped.length && (
        <p className={PANEL_TEXT}>…and {props.total - props.skipped.length} more.</p>
      )}
    </section>
  );
}

/**
 * What a game server has that never comes over.
 * @param props - The names the report gave.
 * @returns The list.
 */
function NotBroughtOver({ names }: { names: string[] }) {
  return (
    <section aria-label="Not brought over" className="flex flex-col gap-1">
      <h4 className="text-sm font-medium text-bolt-elements-textPrimary">Not brought over</h4>
      <p className={PANEL_TEXT}>{names.map((name) => NOT_BROUGHT_OVER_TEXT[name] ?? name).join(' · ')}</p>
    </section>
  );
}

/**
 * The order that moves a live shop without losing a payment.
 * @param props - Xsolla's new payment address for this game.
 * @returns The steps.
 */
function LiveShopSteps({ paymentAddress }: { paymentAddress: string | null }) {
  return (
    <section aria-label="Live shop" className="flex flex-col gap-1 rounded-md bg-bolt-elements-background-depth-3 p-3">
      <h4 className="text-sm font-medium text-bolt-elements-textPrimary">Moving a live shop? In this order:</h4>
      <ol className="list-decimal pl-5 text-sm text-bolt-elements-textSecondary">
        <li>Import this file.</li>
        <li>
          In Xsolla, change the payment address (webhook URL) to{' '}
          {paymentAddress ? "this game's address:" : "this game's address in the Shop section."}
          {paymentAddress && (
            <div className="mt-1 flex items-center gap-2">
              <code className="break-all rounded bg-bolt-elements-background-depth-2 px-1.5 py-0.5 text-xs text-bolt-elements-textPrimary">
                {paymentAddress}
              </code>
              <button
                type="button"
                className={PANEL_SECONDARY_BUTTON}
                onClick={() => void navigator.clipboard?.writeText(paymentAddress)}
              >
                Copy
              </button>
            </div>
          )}
        </li>
        <li>
          Export from the game server again and import once more: whatever was paid, refunded or renewed in between
          comes over.
        </li>
      </ol>
    </section>
  );
}
