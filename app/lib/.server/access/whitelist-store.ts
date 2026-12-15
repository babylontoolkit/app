/**
 * The saved closed-beta list (`closed-beta-whitelist` plan T1, SPEC §4.5.3, §4.10).
 *
 * One JSON object at `access/whitelist.json` in the object store — local files or S3, so there is no
 * database migration — combined with two env settings:
 *
 * - `WHITELIST_ENABLED` is the switch's starting position until the Admin panel first saves it; after
 *   that the SAVED record wins (plan decision 2).
 * - `WHITELIST_EMAILS` is always allowed on top of the Admin list, so the owner can create the first
 *   account while the door is closed. It is read on every check, never cached, never saved.
 *
 * ## Absent is not unreadable
 *
 * An absent object means "never saved" and falls back to the env switch. A read ERROR or a CORRUPT
 * object means "we cannot know": the last good copy in memory answers, and with none the read throws
 * `WhitelistUnavailableError`, so callers refuse non-admins (decision 8). Confusing the two would turn a
 * storage hiccup into an open door, which is why they are separate branches below and separate tests.
 *
 * ## Changes are queued
 *
 * Every change (switch, add, remove) is a read-modify-write run one after another in this process, so
 * two quick clicks in the Admin panel cannot lose an edit. A change always reads the store FRESH and
 * refuses to write when it cannot (a list we could not read is never overwritten from a guess).
 *
 * No email address is ever written to the log here: counts and admin ids only.
 */
import { createScopedLogger } from '~/utils/logger';
import { env } from '~/lib/.server/env';
import { getObjectStore } from '~/lib/.server/storage';
import {
  MAX_WHITELIST_ENTRIES,
  WhitelistEntryError,
  WhitelistFullError,
  WhitelistUnavailableError,
  isValidEntry,
  normalizeEntry,
  parseEntries,
  parsePinnedEmails,
  parseWhitelistEnabled,
  type WhitelistRecord,
  type WhitelistState,
} from './whitelist';

const logger = createScopedLogger('whitelist-store');

/** Where the one saved object lives in the object store. */
export const WHITELIST_KEY = 'access/whitelist.json';

/** How long a loaded record is trusted before the next check re-reads the store, in milliseconds. */
const CACHE_TTL_MS = 30_000;

/** The rule in force plus who last changed it — what the Admin panel shows. */
export interface WhitelistOverview extends WhitelistState {
  /** ISO time of the last saved change, or null when the panel has never saved. */
  updatedAt: string | null;

  /** The admin who made the last change, or null when the panel has never saved. */
  updatedBy: string | null;
}

/** What a store read found: a record, or `null` for "never saved". */
type LoadedRecord = WhitelistRecord | null;

/** The last good read, kept so a storage outage does not lock everyone out. */
interface CachedRecord {
  record: LoadedRecord;
  loadedAt: number;
}

let cache: CachedRecord | undefined;

/** The tail of the change queue. Each change starts when the one before it has settled. */
let changeQueue: Promise<unknown> = Promise.resolve();

/**
 * The rule in force now. Cached for 30 seconds; a saved change is in force at once in this process.
 * @param context - The Remix load context (env and storage come from it).
 * @returns The saved record combined with the env settings.
 * @throws {WhitelistUnavailableError} When the store cannot be read and no earlier copy is in memory.
 */
export async function readWhitelistState(context?: unknown): Promise<WhitelistState> {
  return combineWithEnv(await loadRecord(context), context);
}

/**
 * The rule in force plus who last changed it, for the Admin panel.
 * @param context - The Remix load context.
 * @returns The state, `updatedAt` and `updatedBy`.
 * @throws {WhitelistUnavailableError} When the store cannot be read and no earlier copy is in memory.
 */
export async function readWhitelistOverview(context?: unknown): Promise<WhitelistOverview> {
  return toOverview(await loadRecord(context), context);
}

/**
 * Turns the closed beta on or off. Saved, so it wins over `WHITELIST_ENABLED` from now on.
 * @param enabled - The new switch position.
 * @param adminId - The admin making the change (recorded, never an email).
 * @param context - The Remix load context.
 * @returns The new overview.
 * @throws {WhitelistUnavailableError} When the current list cannot be read; nothing is saved.
 */
export function setWhitelistEnabled(enabled: boolean, adminId: string, context?: unknown): Promise<WhitelistOverview> {
  return queueChange(adminId, context, (current) => ({ ...current, enabled }));
}

/**
 * Adds pasted entries to the Admin list. Every entry must be valid or nothing is saved.
 * @param text - Emails and `@domain` entries separated by commas, semicolons, spaces or new lines.
 * @param adminId - The admin making the change.
 * @param context - The Remix load context.
 * @returns The new overview.
 * @throws {WhitelistEntryError} When any entry is invalid, or none was given; names every bad entry.
 * @throws {WhitelistFullError} When the list would pass `MAX_WHITELIST_ENTRIES`.
 * @throws {WhitelistUnavailableError} When the current list cannot be read.
 */
export function addWhitelistEntries(text: string, adminId: string, context?: unknown): Promise<WhitelistOverview> {
  const { entries, invalid } = parseEntries(text);

  // Validated before the queue: a refusal never waits behind other changes and never touches the store.
  if (invalid.length > 0 || entries.length === 0) {
    return Promise.reject(new WhitelistEntryError(invalid));
  }

  return queueChange(adminId, context, (current) => {
    const merged = [...current.emails, ...entries.filter((entry) => !current.emails.includes(entry))];

    if (merged.length > MAX_WHITELIST_ENTRIES) {
      throw new WhitelistFullError();
    }

    return { ...current, emails: merged };
  });
}

/**
 * Removes one entry from the Admin list. Removing an entry that is not there saves nothing new but
 * still answers with the current list. `WHITELIST_EMAILS` entries cannot be removed here.
 * @param entry - The email or `@domain` to remove, in any case.
 * @param adminId - The admin making the change.
 * @param context - The Remix load context.
 * @returns The new overview.
 * @throws {WhitelistUnavailableError} When the current list cannot be read.
 */
export function removeWhitelistEntry(entry: string, adminId: string, context?: unknown): Promise<WhitelistOverview> {
  const target = normalizeEntry(entry);

  return queueChange(adminId, context, (current) => ({
    ...current,
    emails: current.emails.filter((listed) => listed !== target),
  }));
}

/** Test seam: forget the in-process copy and the change queue, as a fresh process would. */
export function resetWhitelistCacheForTests(): void {
  cache = undefined;
  changeQueue = Promise.resolve();
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------------------------------------
 */

/** The saved record (or null for never saved), from the cache when fresh, else from the store. */
async function loadRecord(context: unknown): Promise<LoadedRecord> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.record;
  }

  try {
    const record = await readRecordFromStore(context);
    cache = { record, loadedAt: Date.now() };

    return record;
  } catch (error) {
    if (!cache) {
      logger.error(`The invite list could not be read and no copy is in memory: ${(error as Error).message}`);
      throw new WhitelistUnavailableError();
    }

    // Serve the last good copy and trust it for another window, so an outage is not re-probed per request.
    logger.warn(`The invite list could not be read; using the copy in memory: ${(error as Error).message}`);
    cache = { record: cache.record, loadedAt: Date.now() };

    return cache.record;
  }
}

/**
 * Reads and checks the saved object.
 * @returns The record, or null when nothing was ever saved.
 * @throws When the store fails or the bytes are not a valid record — both mean "unknown", never "absent".
 */
async function readRecordFromStore(context: unknown): Promise<LoadedRecord> {
  const bytes = await getObjectStore(context).get(WHITELIST_KEY);

  if (!bytes) {
    return null;
  }

  return parseRecord(new TextDecoder().decode(bytes));
}

/**
 * Bytes at rest are not trusted to still be a record: the shape is checked and every entry re-checked.
 * @throws When the text is not JSON or not a record.
 */
function parseRecord(text: string): WhitelistRecord {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    // Never pass the parser's message on: V8 quotes the bad text in it, and that text holds emails.
    throw new Error(`${WHITELIST_KEY} is not valid JSON`);
  }

  if (!isRecordShape(parsed)) {
    throw new Error(`${WHITELIST_KEY} is not a valid invite list record`);
  }

  const emails = parsed.emails.map(normalizeEntry).filter(isValidEntry);

  return {
    enabled: parsed.enabled,
    emails: [...new Set(emails)],
    updatedAt: parsed.updatedAt,
    updatedBy: parsed.updatedBy,
  };
}

/** Whether parsed JSON has every field of a record, with the right types. */
function isRecordShape(value: unknown): value is WhitelistRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Partial<Record<keyof WhitelistRecord, unknown>>;

  return (
    typeof candidate.enabled === 'boolean' &&
    Array.isArray(candidate.emails) &&
    candidate.emails.every((entry) => typeof entry === 'string') &&
    typeof candidate.updatedAt === 'string' &&
    typeof candidate.updatedBy === 'string'
  );
}

/** The saved record combined with the env settings into the rule in force. */
function combineWithEnv(record: LoadedRecord, context: unknown): WhitelistState {
  return {
    enabled: record ? record.enabled : parseWhitelistEnabled(env(context, 'WHITELIST_ENABLED')),
    emails: record ? [...record.emails] : [],
    pinnedEmails: parsePinnedEmails(env(context, 'WHITELIST_EMAILS')),
  };
}

/** The state plus who last changed it. */
function toOverview(record: LoadedRecord, context: unknown): WhitelistOverview {
  return {
    ...combineWithEnv(record, context),
    updatedAt: record?.updatedAt ?? null,
    updatedBy: record?.updatedBy ?? null,
  };
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * Changing
 * ------------------------------------------------------------------------------------------------
 */

/** The part of a record a change may edit. */
type EditableRecord = Pick<WhitelistRecord, 'enabled' | 'emails'>;

/**
 * Runs one read-modify-write after every change queued before it.
 * @param adminId - Recorded as `updatedBy`.
 * @param context - The Remix load context.
 * @param change - Builds the new list from the current one; may throw to refuse (nothing is saved).
 * @returns The overview after the change.
 */
function queueChange(
  adminId: string,
  context: unknown,
  change: (current: EditableRecord) => EditableRecord,
): Promise<WhitelistOverview> {
  const run = () => applyChange(adminId, context, change);
  const result = changeQueue.then(run, run);

  // The queue itself must never stay rejected, or one refused change would block every later one.
  changeQueue = result.catch(() => undefined);

  return result;
}

/** Reads the store fresh, applies the change, saves and refreshes the cache. */
async function applyChange(
  adminId: string,
  context: unknown,
  change: (current: EditableRecord) => EditableRecord,
): Promise<WhitelistOverview> {
  const current = await readCurrentForChange(context);
  const next = change(current);
  const record: WhitelistRecord = {
    enabled: next.enabled,
    emails: next.emails,
    updatedAt: new Date().toISOString(),
    updatedBy: adminId,
  };

  await getObjectStore(context).put(
    WHITELIST_KEY,
    new TextEncoder().encode(JSON.stringify(record, null, 2)),
    'application/json',
  );
  cache = { record, loadedAt: Date.now() };
  logger.info(`Invite list saved by ${adminId}: ${record.enabled ? 'on' : 'off'}, ${record.emails.length} entries`);

  return toOverview(record, context);
}

/**
 * The list a change starts from, read fresh from the store. A never-saved list starts from the env
 * switch, so adding the first entries does not flip the door open or shut by itself.
 * @throws {WhitelistUnavailableError} When the store cannot be read or holds a corrupt record.
 */
async function readCurrentForChange(context: unknown): Promise<EditableRecord> {
  let record: LoadedRecord;

  try {
    record = await readRecordFromStore(context);
  } catch (error) {
    logger.error(`The invite list could not be read, so the change was not saved: ${(error as Error).message}`);
    throw new WhitelistUnavailableError();
  }

  if (record) {
    return { enabled: record.enabled, emails: record.emails };
  }

  return { enabled: parseWhitelistEnabled(env(context, 'WHITELIST_ENABLED')), emails: [] };
}
