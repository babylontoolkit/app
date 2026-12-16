/**
 * Bring a game over from a Discord Game Server export file (supabase-game-backend T28, D18, D50).
 *
 *   POST /api/projects/:id/backend/import?gameId=<id>[&sourceGameId=<id>][&dryRun=1][&boardKinds=<json>]
 *        body: the export file, as the game server wrote it        → { report: ImportReport }
 *
 * `dryRun=1` is the preview (a view: it writes nothing); the import itself is a change (an active plan). The file
 * goes once through this request to the kit's function (`POST /admin/import`, admin key), which writes it into the
 * developer's own Supabase in one transaction. Nothing keeps a copy: not this route, not codewrx (D16). A file over
 * 50 MB is refused before it is read; a file that is not an export file, or is from a newer version, is refused
 * before the function is called.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  requireBackendRef,
  requireBackendRequest,
  withAccessCookie,
} from '~/lib/.server/game-backend/backend-request';
import { callFunctionAdmin } from '~/lib/.server/game-backend/function-admin';
import { isValidGameId } from '~/lib/game-backend/game-id';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.import-route');

/** The largest export file taken, in bytes (50 MB, as the kit's function). */
export const MAXIMUM_IMPORT_FILE_BYTES = 50 * 1024 * 1024;

/** The export file's format name and the one version read (D50). */
export const EXPORT_FORMAT = 'discord-game-server-export';
export const EXPORT_VERSION = 1;

/** What a count object of the report counts. */
export const IMPORT_KINDS = [
  'boards',
  'seasons',
  'scores',
  'players',
  'hiddenPlayers',
  'products',
  'orders',
  'ownedItems',
  'subscriptions',
  'inviteEntries',
] as const;

/** One kind of record the import counts. */
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** A count per kind (a kind with none may be missing). */
export type ImportCounts = Partial<Record<ImportKind, number>>;

/** A record the import could not bring over, and why. */
export interface ImportSkip {
  kind: string;
  id: string;
  reason: string;
}

/** A board that took both game-sent and confirmed scores: the developer picks its kind (D19). */
export interface BoardKindQuestion {
  boardId: string;
  name: string;
}

/** The import's report (`codewrx_private.import_game_data`). */
export interface ImportReport {
  dryRun: boolean;

  /** What a preview would add. */
  willAdd?: ImportCounts;

  /** What the import added. */
  added?: ImportCounts;
  existing: ImportCounts;

  /** Records brought up to date by a later file (a refund, a renewal). */
  updated: ImportCounts;
  skipped: ImportSkip[];
  skippedTotal: number;
  questions: BoardKindQuestion[];
  inFile: ImportCounts;
  inBackend: ImportCounts;

  /** What never comes over: `friends`, `sign_ins`, `unfinished_checkouts`, `admin_accounts`, `bans`. */
  notBroughtOver: string[];

  /** The game of the file that was read. */
  sourceGameId: string;
}

/** The panel's sentence for each refusal of an import. */
const IMPORT_REFUSAL_SENTENCES: Record<string, string> = {
  invalid_file: 'This file is not a game server export, or it is damaged. Nothing was written.',
  newer_file: 'This file comes from a newer game server than this panel reads. Nothing was written.',
  file_too_large: 'This file is larger than 50 MB.',
  game_not_in_file: 'This file has no game by that ID.',
  board_kind_required: 'Choose Casual or Competitive for every board that asks.',
  import_not_installed: 'Update this backend first (Overview), then bring the data over.',
  not_found: "This game is not set up in the backend yet. Finish the backend's setup first.",
};

/** Whether the kit's import is installed (kit 7 and later). */
const IMPORT_INSTALLED_SQL = `select to_regproc('codewrx_private.import_game_data') is not null as installed`;

/**
 * POST: preview or import one export file.
 * @param args - The route arguments.
 * @returns The report, or a refusal.
 */
export async function action(args: ActionFunctionArgs) {
  try {
    const address = new URL(args.request.url);
    const dryRun = ['1', 'true'].includes(address.searchParams.get('dryRun') ?? '');
    const backend = await requireBackendRequest(args, dryRun ? 'view' : 'change');
    const projectRef = requireBackendRef(backend.project);
    const gameId = address.searchParams.get('gameId') ?? '';
    const sourceGameId = address.searchParams.get('sourceGameId');
    const boardKinds = boardKindsOf(address.searchParams.get('boardKinds'));

    if (args.request.method !== 'POST' || !isValidGameId(gameId) || boardKinds === null) {
      throw new BackendRefusal(400, 'invalid_request', 'The import request is not complete.');
    }

    const file = await readExportFile(args.request);
    const [installed] = await backend.api.runSql(projectRef, IMPORT_INSTALLED_SQL);

    if (installed?.installed !== true) {
      throw importRefusal(409, 'import_not_installed');
    }

    const answer = await callFunctionAdmin<{ report: ImportReport }>(backend, '/admin/import', {
      gameId,
      sourceGameId: sourceGameId || undefined,
      boardKinds,
      dryRun,
      file,
    }).catch((error: unknown) => {
      throw error instanceof BackendRefusal && IMPORT_REFUSAL_SENTENCES[error.reason]
        ? importRefusal(error.reason === 'file_too_large' ? 413 : error.statusCode, error.reason)
        : error;
    });

    logger.info(`import ${dryRun ? 'preview' : 'written'} (project ${backend.project.id})`);

    return withAccessCookie(json({ report: answer.report }), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * The board kind answers from the address (`{ "<board id>": "casual" | "competitive" }`).
 * @param value - The parameter.
 * @returns The answers, or `null` when they cannot be read.
 */
function boardKindsOf(value: string | null): Record<string, string> | null {
  if (!value) {
    return {};
  }

  try {
    const answers: unknown = JSON.parse(value);
    const isAnswers =
      typeof answers === 'object' &&
      answers !== null &&
      !Array.isArray(answers) &&
      Object.values(answers).every((kind) => kind === 'casual' || kind === 'competitive');

    return isAnswers ? (answers as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/**
 * Reads the uploaded file, refusing one over the limit before it is read whole, and checks it is an export file
 * this panel reads. Kept only for this request.
 * @param request - The request.
 * @returns The file.
 * @throws BackendRefusal `file_too_large` (413), `invalid_file` or `newer_file` (400).
 */
async function readExportFile(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? '0') > MAXIMUM_IMPORT_FILE_BYTES) {
    throw importRefusal(413, 'file_too_large');
  }

  const text = await readTextUpTo(request, MAXIMUM_IMPORT_FILE_BYTES);
  let file: unknown;

  try {
    file = JSON.parse(text);
  } catch {
    throw importRefusal(400, 'invalid_file');
  }

  if (typeof file !== 'object' || file === null || Array.isArray(file)) {
    throw importRefusal(400, 'invalid_file');
  }

  const { format, version, games } = file as Record<string, unknown>;

  if (format !== EXPORT_FORMAT) {
    throw importRefusal(400, 'invalid_file');
  }

  if (typeof version === 'number' && version > EXPORT_VERSION) {
    throw importRefusal(400, 'newer_file');
  }

  if (version !== EXPORT_VERSION || !Array.isArray(games)) {
    throw importRefusal(400, 'invalid_file');
  }

  return file as Record<string, unknown>;
}

/**
 * A request body as text, stopping at a byte limit.
 * @param request - The request.
 * @param limit - The most bytes read.
 * @returns The text.
 * @throws BackendRefusal `file_too_large` (413) past the limit.
 */
async function readTextUpTo(request: Request, limit: number): Promise<string> {
  if (!request.body) {
    return '';
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let read = 0;
  let text = '';

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      return text + decoder.decode();
    }

    read += value.byteLength;

    if (read > limit) {
      await reader.cancel();
      throw importRefusal(413, 'file_too_large');
    }

    text += decoder.decode(value, { stream: true });
  }
}

/**
 * An import refusal with the panel's sentence.
 * @param statusCode - The HTTP status.
 * @param reason - The reason.
 * @returns The refusal.
 */
function importRefusal(statusCode: number, reason: string): BackendRefusal {
  return new BackendRefusal(statusCode, reason, IMPORT_REFUSAL_SENTENCES[reason] ?? 'The import did not work.');
}
