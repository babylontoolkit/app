/**
 * The notice period of an ended plan (supabase-game-backend D37, SPEC §14).
 *
 * When the plan of a developer who owns a Game Backend or a developer API key ends, a notice opens: their backends,
 * game servers and Unity Pro Tools keep working for `NOTICE_DAYS` while the App Builder warns them, then stop
 * until they renew (codewrx-api-key D3). The developer gets three
 * emails at most — when the notice starts, `REMINDER_DAYS_BEFORE` days before the end, and at the end — each
 * once, and renewing clears the notice so the rest are never sent.
 *
 * Both the pass endpoint and the billing sweep (step f) open a notice; the database allows one open notice per
 * user (`game_backend_notices_one_open`), so they always meet the same row. Only the sweep sends email: many
 * backends asking for passes must never mean many emails.
 *
 * 🔴 A plan that cannot be read (`unavailable`) changes nothing. A database or Stripe outage is never an ended
 * plan, and the dates of an open notice never move — not even when an email cannot be sent.
 */
import path from 'node:path';
import { DEFAULT_APP_URL } from '~/config/brand';
import { buildNoticeEmail, type NoticeEmailKind } from '~/lib/.server/email/game-backend-emails';
import { isEmailConfigured, sendEmail, type EmailResult } from '~/lib/.server/email/resend';
import { configuredAppUrl } from '~/lib/.server/platform-urls';
import { FsJsonTable } from '~/lib/.server/projects/store';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { createScopedLogger } from '~/utils/logger';
import { getGameBackendStore } from './backends';
import { getDeveloperApiKeyStore } from '~/lib/.server/api-keys/api-keys';
import { getPlayerServicesGameStore } from '~/lib/.server/player-services/games';
import { ManagementApi } from './management-api';
import { checkPlanAccess, type PlanAccess } from './plan-access';
import { readSupabaseAccess } from './supabase-access';

const logger = createScopedLogger('game-backend.notices');

/** How long the backends keep running after a plan ends. */
export const NOTICE_DAYS = 14;

/** How many days before the end the reminder goes out. */
export const REMINDER_DAYS_BEFORE = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Where a developer renews their plan, under the App Builder's address. */
const RENEW_PATH = '/settings/credits';

/** The error code Postgres answers when a unique index refuses a row. */
const UNIQUE_VIOLATION = '23505';

const TABLE = 'game_backend_notices';

/** The folder of the local notice files, beside the local `projects` folder. */
const LOCAL_FOLDER = 'game-backend-notices';

/** One open or closed notice (D37). */
export interface GameBackendNotice {
  id: string;
  userId: string;
  startedAt: string;
  offlineAt: string;
  clearedAt: string | null;
  startedEmailAt: string | null;
  reminderEmailAt: string | null;
  offlineEmailAt: string | null;
}

/** The field of a notice that records when one email went out. */
type EmailField = 'startedEmailAt' | 'reminderEmailAt' | 'offlineEmailAt';

/** The email field of each kind, and its column in `public.game_backend_notices`. */
const EMAIL_FIELDS: Readonly<Record<NoticeEmailKind, { field: EmailField; column: string }>> = {
  started: { field: 'startedEmailAt', column: 'started_email_at' },
  reminder: { field: 'reminderEmailAt', column: 'reminder_email_at' },
  offline: { field: 'offlineEmailAt', column: 'offline_email_at' },
};

/** The emails of a notice, in the order they are sent. */
const EMAIL_KINDS: readonly NoticeEmailKind[] = ['started', 'reminder', 'offline'];

/** Store of notices: Supabase in hosted mode, JSON files in local mode. */
export interface GameBackendNoticeStore {
  /** The one open notice of this user, or `null`. */
  findOpen(userId: string): Promise<GameBackendNotice | null>;

  /** Opens a notice; when one is already open (a race with another caller) that one is returned instead. */
  open(userId: string, startedAt: string, offlineAt: string): Promise<GameBackendNotice>;

  /** Closes a notice, because the plan is active again. */
  clear(noticeId: string, clearedAt: string): Promise<void>;

  /** Records that one email of a notice is done with. A column already written is left as it is. */
  markEmailed(noticeId: string, kind: NoticeEmailKind, emailedAt: string): Promise<void>;
}

/** What one run of sweep step (f) did. */
export interface GameBackendNoticeReport {
  opened: number;
  cleared: number;
  emailed: number;
  failed: number;
}

/** What the App Builder shows a developer about their plan and backends (for the banner and the panel). */
export interface BackendPlanState {
  access: PlanAccess;
  notice: { offlineAt: string; isOffline: boolean } | null;

  /** Games of this developer that have paying subscribers, for the warning (counted live; `null` when not readable). */
  payingPlayerCount: number | null;
}

/** A row as `public.game_backend_notices` holds it. */
interface GameBackendNoticeRow {
  id: string;
  user_id: string;
  started_at: string;
  offline_at: string;
  cleared_at: string | null;
  started_email_at: string | null;
  reminder_email_at: string | null;
  offline_email_at: string | null;
}

/** A database time as an ISO time in UTC, so a pass and the App Builder always show the same text for it. */
function toIsoTime(time: string): string {
  return new Date(time).toISOString();
}

/** Like `toIsoTime`, for a time that may be missing. */
function toOptionalIsoTime(time: string | null): string | null {
  return time === null ? null : toIsoTime(time);
}

/** Maps a database row to a notice. */
function fromRow(row: GameBackendNoticeRow): GameBackendNotice {
  return {
    id: row.id,
    userId: row.user_id,
    startedAt: toIsoTime(row.started_at),
    offlineAt: toIsoTime(row.offline_at),
    clearedAt: toOptionalIsoTime(row.cleared_at),
    startedEmailAt: toOptionalIsoTime(row.started_email_at),
    reminderEmailAt: toOptionalIsoTime(row.reminder_email_at),
    offlineEmailAt: toOptionalIsoTime(row.offline_email_at),
  };
}

/** Notices in `public.game_backend_notices`, through the service-role client. */
export class SupabaseGameBackendNoticeStore implements GameBackendNoticeStore {
  /** @param _context - The Remix load context that carries the platform database settings. */
  constructor(private readonly _context?: unknown) {}

  /** @throws When the table cannot be read. */
  async findOpen(userId: string): Promise<GameBackendNotice | null> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database
      .from(TABLE)
      .select()
      .eq('user_id', userId)
      .is('cleared_at', null)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return data ? fromRow(data as GameBackendNoticeRow) : null;
  }

  /** @throws When the row cannot be written and no open notice exists. */
  async open(userId: string, startedAt: string, offlineAt: string): Promise<GameBackendNotice> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database
      .from(TABLE)
      .insert({ user_id: userId, started_at: startedAt, offline_at: offlineAt })
      .select()
      .single();

    if (!error) {
      return fromRow(data as GameBackendNoticeRow);
    }

    const openedByAnotherCaller = error.code === UNIQUE_VIOLATION ? await this.findOpen(userId) : null;

    if (!openedByAnotherCaller) {
      throw new Error(`Failed to open a notice in ${TABLE}: ${error.message}`);
    }

    return openedByAnotherCaller;
  }

  /** @throws When the row cannot be updated. */
  async clear(noticeId: string, clearedAt: string): Promise<void> {
    const database = await createAdminClient(this._context);
    const { error } = await database
      .from(TABLE)
      .update({ cleared_at: clearedAt })
      .eq('id', noticeId)
      .is('cleared_at', null);

    if (error) {
      throw new Error(`Failed to clear a notice in ${TABLE}: ${error.message}`);
    }
  }

  /** @throws When the row cannot be updated. */
  async markEmailed(noticeId: string, kind: NoticeEmailKind, emailedAt: string): Promise<void> {
    const { column } = EMAIL_FIELDS[kind];
    const database = await createAdminClient(this._context);
    const { error } = await database
      .from(TABLE)
      .update({ [column]: emailedAt })
      .eq('id', noticeId)
      .is(column, null);

    if (error) {
      throw new Error(`Failed to record an email in ${TABLE}: ${error.message}`);
    }
  }
}

/**
 * Notices as JSON files, for local mode and the tests. The one-open-notice rule of the database is kept by
 * opening notices one at a time in this process.
 */
export class FsGameBackendNoticeStore implements GameBackendNoticeStore {
  private readonly _table: FsJsonTable<GameBackendNotice>;

  /** The open call that runs now; the next one waits for it. */
  private _opening: Promise<unknown> = Promise.resolve();

  /** @param root - The folder of the files. Absent = `game-backend-notices` in the platform's data folder. */
  constructor(root?: string) {
    this._table = new FsJsonTable<GameBackendNotice>(root ?? path.join(platformDataDir(), LOCAL_FOLDER));
  }

  async findOpen(userId: string): Promise<GameBackendNotice | null> {
    const notices = await this._table.all();

    return notices.find((notice) => notice.userId === userId && notice.clearedAt === null) ?? null;
  }

  open(userId: string, startedAt: string, offlineAt: string): Promise<GameBackendNotice> {
    const opening = this._opening.then(() => this._openNow(userId, startedAt, offlineAt));

    this._opening = opening.catch(() => undefined);

    return opening;
  }

  async clear(noticeId: string, clearedAt: string): Promise<void> {
    const notice = await this._table.get(noticeId);

    if (notice && notice.clearedAt === null) {
      await this._table.put({ ...notice, clearedAt });
    }
  }

  async markEmailed(noticeId: string, kind: NoticeEmailKind, emailedAt: string): Promise<void> {
    const { field } = EMAIL_FIELDS[kind];
    const notice = await this._table.get(noticeId);

    if (notice && notice[field] === null) {
      await this._table.put({ ...notice, [field]: emailedAt });
    }
  }

  /** Opens a notice unless one is open already. Runs only inside the `open` queue. */
  private async _openNow(userId: string, startedAt: string, offlineAt: string): Promise<GameBackendNotice> {
    const alreadyOpen = await this.findOpen(userId);

    if (alreadyOpen) {
      return alreadyOpen;
    }

    const notice: GameBackendNotice = {
      id: crypto.randomUUID(),
      userId,
      startedAt,
      offlineAt,
      clearedAt: null,
      startedEmailAt: null,
      reminderEmailAt: null,
      offlineEmailAt: null,
    };

    await this._table.put(notice);

    return notice;
  }
}

let testNoticeStore: GameBackendNoticeStore | undefined;
let localNoticeStore: FsGameBackendNoticeStore | undefined;

/**
 * The notice store of this server: Supabase when the platform database is configured, local files otherwise.
 *
 * @param context - The Remix load context.
 */
export function getGameBackendNoticeStore(context?: unknown): GameBackendNoticeStore {
  if (testNoticeStore) {
    return testNoticeStore;
  }

  if (isSupabaseConfigured(context)) {
    return new SupabaseGameBackendNoticeStore(context);
  }

  localNoticeStore ??= new FsGameBackendNoticeStore();

  return localNoticeStore;
}

/** Test seam: every caller gets this store until it is reset with `undefined`. */
export function setGameBackendNoticeStore(store: GameBackendNoticeStore | undefined): void {
  testNoticeStore = store;
}

/**
 * The open notice of a user, opening one if `openIfMissing` and none is open.
 *
 * @param options.openIfMissing - Open a notice that ends `NOTICE_DAYS` after `now` when none is open.
 * @param options.now - The current time, in milliseconds since the epoch.
 * @returns The open notice, or `null` when none is open and none was asked for.
 * @throws When the notice store cannot be read or written.
 */
export async function readOpenNotice(
  userId: string,
  context: unknown,
  options: { openIfMissing: boolean; now: number },
): Promise<GameBackendNotice | null> {
  const store = getGameBackendNoticeStore(context);
  const openNotice = await store.findOpen(userId);

  if (openNotice || !options.openIfMissing) {
    return openNotice;
  }

  const startedAt = new Date(options.now).toISOString();
  const offlineAt = new Date(options.now + NOTICE_DAYS * DAY_MS).toISOString();

  return store.open(userId, startedAt, offlineAt);
}

/**
 * Closes the open notice of a user, because their plan is active again. Renewing stops the emails.
 *
 * @returns Whether a notice was open.
 * @throws When the notice store cannot be read or written.
 */
export async function clearOpenNotice(userId: string, context: unknown, now: number): Promise<boolean> {
  const store = getGameBackendNoticeStore(context);
  const openNotice = await store.findOpen(userId);

  if (!openNotice) {
    return false;
  }

  await store.clear(openNotice.id, new Date(now).toISOString());

  return true;
}

/** Whether an email of a notice is due now. The started email is due as soon as the notice is open. */
function isEmailDue(kind: NoticeEmailKind, notice: GameBackendNotice, now: number): boolean {
  const offlineAt = Date.parse(notice.offlineAt);

  if (kind === 'reminder') {
    return now >= offlineAt - REMINDER_DAYS_BEFORE * DAY_MS;
  }

  if (kind === 'offline') {
    return now >= offlineAt;
  }

  return true;
}

/** The emails of a notice that are due and not yet done with, in sending order. */
function dueEmails(notice: GameBackendNotice, now: number): NoticeEmailKind[] {
  return EMAIL_KINDS.filter((kind) => notice[EMAIL_FIELDS[kind].field] === null && isEmailDue(kind, notice, now));
}

/**
 * The address of an account, or `null` when there is none. Local mode has no admin client, so it sends no email.
 *
 * @throws When the account cannot be read.
 */
async function readEmailAddress(userId: string, context: unknown): Promise<string | null> {
  if (!isSupabaseConfigured(context)) {
    return null;
  }

  const { data, error } = await (await createAdminClient(context)).auth.admin.getUserById(userId);

  if (error) {
    throw new Error(`Could not read the account of ${userId}: ${error.message}`);
  }

  return data.user?.email || null;
}

/** What to do with the column of an email after Resend answered. */
function shouldRecordEmail(result: EmailResult): boolean {
  return result.outcome === 'sent' || (result.outcome === 'refused' && result.reason === 'rejected');
}

/** One run of step (f): its report, and whether Resend has stopped taking email for today. */
interface NoticeRun {
  report: GameBackendNoticeReport;
  isDailyLimitReached: boolean;
}

/**
 * Sends the emails of a notice that are due. `sent` and `rejected` write the column; `daily_limit`, `busy` and
 * `unknown` leave it empty, so the next sweep tries again with the same idempotency key. Never moves a date.
 *
 * @throws When the account or the notice store cannot be read or written.
 */
async function sendDueEmails(notice: GameBackendNotice, context: unknown, now: number, run: NoticeRun): Promise<void> {
  const due = dueEmails(notice, now);

  if (due.length === 0 || run.isDailyLimitReached || !isEmailConfigured(context)) {
    return;
  }

  const address = await readEmailAddress(notice.userId, context);

  if (!address) {
    return;
  }

  const store = getGameBackendNoticeStore(context);
  const backends = await getGameBackendStore(context).listByUser(notice.userId);
  const emailInput = {
    offlineAt: notice.offlineAt,
    supabaseRefs: backends.map((backend) => backend.projectRef),
    renewUrl: `${configuredAppUrl(context) ?? DEFAULT_APP_URL}${RENEW_PATH}`,
  };

  for (const kind of due) {
    const message = { ...buildNoticeEmail(kind, emailInput), to: address };
    const result = await sendEmail(message, `game-backend:${notice.id}:${kind}`, context);

    if (shouldRecordEmail(result)) {
      await store.markEmailed(notice.id, kind, new Date(now).toISOString());
    }

    if (result.outcome === 'sent') {
      run.report.emailed += 1;
      continue;
    }

    if (result.outcome === 'refused' && result.reason === 'rejected') {
      // The detail can repeat the address, so only the notice is named.
      logger.warn(`Resend rejected the ${kind} email of notice ${notice.id}; it is not tried again`);
      continue;
    }

    run.isDailyLimitReached = result.outcome === 'refused' && result.reason === 'daily_limit';

    // Not sent: the later emails of this notice wait too, so they never arrive out of order.
    return;
  }
}

/**
 * Brings the notice of one owner in line with their plan, and sends what is due.
 *
 * @throws When the plan, the account or a store cannot be read or written.
 */
async function handleOwner(userId: string, context: unknown, now: number, run: NoticeRun): Promise<void> {
  const access = await checkPlanAccess(userId, context);

  if (access === 'unavailable') {
    return;
  }

  if (access === 'allowed') {
    run.report.cleared += (await clearOpenNotice(userId, context, now)) ? 1 : 0;
    return;
  }

  const alreadyOpen = await readOpenNotice(userId, context, { openIfMissing: false, now });
  const notice = alreadyOpen ?? (await readOpenNotice(userId, context, { openIfMissing: true, now }));

  run.report.opened += alreadyOpen ? 0 : 1;

  if (notice) {
    await sendDueEmails(notice, context, now, run);
  }
}

/**
 * Every account whose paid services a notice covers: owners of a Game Backend, owners of an active developer
 * API key or a game players signed in to with CODEWRX sign-in, each once. A list that cannot be read counts one
 * failure; the other lists are still visited.
 *
 * @returns The owners of every list that could be read.
 */
async function listNoticeOwners(context: unknown, run: NoticeRun): Promise<string[]> {
  const sources = [
    { name: 'Game Backends', list: () => getGameBackendStore(context).listOwners() },
    { name: 'developer API keys', list: () => getDeveloperApiKeyStore(context).listActiveOwners() },
    { name: 'CODEWRX Player Services', list: () => getPlayerServicesGameStore(context).listActiveOwners() },
  ];
  const owners = new Set<string>();

  for (const source of sources) {
    try {
      for (const userId of await source.list()) {
        owners.add(userId);
      }
    } catch (error) {
      logger.error(`Could not list the owners of ${source.name}: ${(error as Error).message}`);
      run.report.failed += 1;
    }
  }

  return [...owners];
}

/**
 * Sweep step (f): opens and clears the notices of every account that owns a Game Backend, an active developer
 * API key or a game players signed in to with CODEWRX sign-in, and sends the emails that are due. One notice per
 * account, however many of each it owns. Never throws.
 *
 * @param now - The current time, in milliseconds since the epoch.
 */
export async function runGameBackendNotices(
  context?: unknown,
  now: number = Date.now(),
): Promise<GameBackendNoticeReport> {
  const run: NoticeRun = { report: { opened: 0, cleared: 0, emailed: 0, failed: 0 }, isDailyLimitReached: false };
  const owners = await listNoticeOwners(context, run);

  for (const userId of owners) {
    try {
      await handleOwner(userId, context, now, run);
    } catch (error) {
      run.report.failed += 1;
      logger.error(`Could not handle the Game Backend notice of ${userId}: ${(error as Error).message}`);
    }
  }

  return run.report;
}

/**
 * Runs SQL in one of the developer's Supabase projects: the Management API client of a request that carries the
 * developer's Supabase access (`BackendRequest.api`).
 */
export interface PayingPlayerReader {
  runSql(projectRef: string, query: string): Promise<Record<string, unknown>[]>;
}

/** A reader that finds the developer's Supabase access in the request's cookie, only when it is first used. */
export interface CookiePayingPlayerReader extends PayingPlayerReader {
  /** The renewed access cookie the answer must carry, when a read renewed it; `null` otherwise. */
  setCookie(): string | null;
}

/**
 * The paying-player reader of a route that has no `BackendRequest` (a project without a backend, the project
 * list). Nothing is read until `runSql` is called, which `readBackendPlanState` does only while a notice is open, so
 * routes that load often do no extra work otherwise. Without access in this browser every read fails, and the count
 * is `null`.
 * @param request - The incoming request (its `cwx_sb_access` cookie).
 * @param context - The Remix load context.
 * @returns The reader.
 */
export function payingPlayerReaderOf(request: Request, context: unknown): CookiePayingPlayerReader {
  let found: Promise<ManagementApi> | null = null;
  let renewedCookie: string | null = null;

  const api = (): Promise<ManagementApi> => {
    found ??= readSupabaseAccess(request, context).then((answer) => {
      if (!answer) {
        throw new Error('this browser has no Supabase access');
      }

      renewedCookie = answer.setCookie;

      return new ManagementApi(answer.access, context);
    });

    return found;
  };

  return {
    runSql: async (projectRef, query) => (await api()).runSql(projectRef, query),
    setCookie: () => renewedCookie,
  };
}

/** Whether a Supabase project has the shop's subscriptions table (a project set up before the shop has none). */
const HAS_SUBSCRIPTIONS_SQL = `select to_regclass('codewrx_private.subscriptions') is not null as has_subscriptions`;

/**
 * The players with an active, real (not test) subscription in one Supabase project, every game of it together.
 * Xsolla keeps charging them while the backends are offline, which is what the notice warns about (D21: test
 * subscriptions are not paying players). A player is counted once, by account, else by Discord id.
 */
const PAYING_PLAYERS_SQL = `select count(distinct coalesce(subscription.user_id::text, subscription.discord_id)) as paying
   from codewrx_private.subscriptions as subscription
  where subscription.status = 'active' and not subscription.is_test
    and (subscription.active_until is null or subscription.active_until > now())`;

/**
 * Counts the paying players of every Game Backend the developer owns, read live from their own Supabase projects.
 * Reads the kit's subscriptions table directly (one query per backend covers every game in it), never a key.
 *
 * @param userId - The developer.
 * @param context - The Remix load context.
 * @param reader - Runs SQL with the developer's Supabase access.
 * @returns The sum, or `null` when any backend cannot be read (never a guessed zero).
 */
export async function countPayingPlayers(
  userId: string,
  context: unknown,
  reader: PayingPlayerReader,
): Promise<number | null> {
  try {
    const backends = await getGameBackendStore(context).listByUser(userId);
    let payingPlayers = 0;

    for (const backend of backends) {
      payingPlayers += await countPayingPlayersIn(backend.projectRef, reader);
    }

    return payingPlayers;
  } catch (error) {
    logger.warn(`Could not count the paying players of ${userId}: ${(error as Error).message}`);
    return null;
  }
}

/**
 * The paying players of one Supabase project; 0 before the shop is installed there.
 *
 * @throws When the project cannot be read.
 */
async function countPayingPlayersIn(projectRef: string, reader: PayingPlayerReader): Promise<number> {
  const [installed] = await reader.runSql(projectRef, HAS_SUBSCRIPTIONS_SQL);

  if (installed?.has_subscriptions !== true) {
    return 0;
  }

  const [row] = await reader.runSql(projectRef, PAYING_PLAYERS_SQL);
  const paying = Number(row?.paying);

  if (!Number.isInteger(paying) || paying < 0) {
    throw new Error(`Supabase project ${projectRef} answered no count`);
  }

  return paying;
}

/**
 * What the App Builder shows a developer about their plan and backends. Reads only: the sweep and the pass
 * endpoint open and clear notices.
 *
 * `payingPlayerCount` is counted only while a notice is open (it is shown only then) and only when the caller
 * passes a `reader` with the developer's Supabase access; otherwise it is `null`.
 *
 * @param now - The current time, in milliseconds since the epoch.
 * @param reader - Runs SQL in the developer's Supabase projects, e.g. `BackendRequest.api`.
 * @throws When the notice store cannot be read.
 */
export async function readBackendPlanState(
  userId: string,
  context: unknown,
  now: number = Date.now(),
  reader?: PayingPlayerReader,
): Promise<BackendPlanState> {
  const access = await checkPlanAccess(userId, context);
  const openNotice = access === 'allowed' ? null : await readOpenNotice(userId, context, { openIfMissing: false, now });
  const notice = openNotice
    ? { offlineAt: openNotice.offlineAt, isOffline: now >= Date.parse(openNotice.offlineAt) }
    : null;
  const payingPlayerCount = notice && reader ? await countPayingPlayers(userId, context, reader) : null;

  return { access, notice, payingPlayerCount };
}
