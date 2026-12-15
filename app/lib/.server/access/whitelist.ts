/**
 * The closed beta's rules (SPEC §4.5.3, Phase 3 "Invite-only"; `closed-beta-whitelist` plan).
 *
 * Pure: no storage, no env, no logging. `whitelist-store.ts` loads the saved list and the env settings
 * and hands this module a `WhitelistState`; everything here only answers "is this entry well formed"
 * and "may this email use the platform".
 *
 * An entry is a full email (`ada@studio.com`) or a whole domain (`@studio.com`). Case and surrounding
 * spaces are ignored and nothing else is guessed — no Gmail dot or `+` folding — so what the owner
 * types is exactly what is matched (plan decision 4).
 */

/*
 * The refusal sentences live in the client-safe `~/lib/auth/closed-beta`, so the server and the page can never
 * word them two ways (the sign-up dialog recognises the refusal by its sentence). Re-exported for server callers.
 */
export { CLOSED_BETA_MESSAGE, CLOSED_BETA_SIGNUP_MESSAGE } from '~/lib/auth/closed-beta';

/** The most entries the Admin list may hold — enough for a beta, small enough to read on every check. */
export const MAX_WHITELIST_ENTRIES = 5000;

/** What the Admin panel saves, as one object in storage. */
export interface WhitelistRecord {
  enabled: boolean;

  /** Normalized entries: lowercase emails and `@domain` entries. */
  emails: string[];

  /** ISO time of the last change. */
  updatedAt: string;

  /** The admin who made the last change. */
  updatedBy: string;
}

/** The rule in force now: the saved record combined with the env settings. */
export interface WhitelistState {
  enabled: boolean;

  /** Entries managed in the Admin panel. */
  emails: string[];

  /** Entries from WHITELIST_EMAILS: always allowed, read-only in the panel. */
  pinnedEmails: string[];
}

/** Who is asking: enough of an account to decide, without importing the auth module. */
export interface BetaAccount {
  email: string;
  isAdmin: boolean;
  isLocal: boolean;
}

/** Pasted entries split into the ones that can be saved and the ones that cannot. */
export interface ParsedEntries {
  /** Valid, normalized and without duplicates, in the order they were pasted. */
  entries: string[];

  /** Every entry that is neither an email nor an `@domain`, as it was typed (trimmed). */
  invalid: string[];
}

/** One domain label: letters, digits and inner hyphens. */
const DOMAIN_LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';

/** A domain with at least one dot, so `@localhost` or a bare `@com` is never a whole-domain entry. */
const DOMAIN = `${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})+`;

/** The part before the `@`: anything but spaces and the characters that separate or quote addresses. */
const LOCAL_PART = '[^\\s@,;<>()\\[\\]"]+';

const EMAIL_PATTERN = new RegExp(`^${LOCAL_PART}@${DOMAIN}$`);
const DOMAIN_ENTRY_PATTERN = new RegExp(`^@${DOMAIN}$`);

/** What separates entries in pasted text: commas, semicolons, spaces and new lines. */
const ENTRY_SEPARATOR = /[\s,;]+/;

/**
 * An entry as it is stored and compared: trimmed and lowercase.
 * @param raw - An email or `@domain` as typed.
 * @returns The normalized form; it may still be invalid.
 */
export function normalizeEntry(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Whether a NORMALIZED entry is a full email or a whole `@domain.tld`.
 * @param entry - An entry already passed through `normalizeEntry`.
 * @returns True when the entry can be saved.
 */
export function isValidEntry(entry: string): boolean {
  return EMAIL_PATTERN.test(entry) || DOMAIN_ENTRY_PATTERN.test(entry);
}

/**
 * Splits pasted text into entries, normalizes them, removes duplicates and names every invalid one.
 * @param text - What the admin pasted: entries separated by commas, semicolons, spaces or new lines.
 * @returns The valid entries and the invalid ones; the caller saves nothing while `invalid` is not empty.
 */
export function parseEntries(text: string): ParsedEntries {
  const pieces = text.split(ENTRY_SEPARATOR).filter((piece) => piece.length > 0);
  const entries: string[] = [];
  const invalid: string[] = [];

  for (const piece of pieces) {
    const entry = normalizeEntry(piece);

    if (!isValidEntry(entry)) {
      invalid.push(piece.trim());
      continue;
    }

    if (!entries.includes(entry)) {
      entries.push(entry);
    }
  }

  return { entries, invalid };
}

/**
 * The env switch's meaning (plan decision 3): unset or empty is off, exactly `false` (any case, trimmed)
 * is off, and anything else is on — so a typo closes the door, never opens it.
 * @param raw - The raw `WHITELIST_ENABLED` value.
 * @returns Whether the whitelist starts on.
 */
export function parseWhitelistEnabled(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase();

  return value !== '' && value !== 'false';
}

/**
 * The always-allowed entries from `WHITELIST_EMAILS`. Invalid entries are dropped, not fatal: a typo in
 * one env entry must not take the whole list down with it.
 * @param raw - The raw `WHITELIST_EMAILS` value, comma separated.
 * @returns The valid, normalized entries.
 */
export function parsePinnedEmails(raw: string | undefined): string[] {
  return parseEntries(raw ?? '').entries;
}

/**
 * Whether this email may use the platform under the given state.
 *
 * A domain entry matches the WHOLE domain after the `@` and nothing else: `@studio.com` allows
 * `a@studio.com`, never `a@evil-studio.com` or `a@studio.com.evil.com`.
 * @param email - The account's email, in any case.
 * @param state - The rule in force.
 * @returns True when the whitelist is off, or the email or its domain is listed.
 */
export function isEmailAllowed(email: string, state: WhitelistState): boolean {
  if (!state.enabled) {
    return true;
  }

  const normalized = normalizeEntry(email);

  if (!EMAIL_PATTERN.test(normalized)) {
    return false;
  }

  const domainEntry = normalized.slice(normalized.lastIndexOf('@'));
  const listed = new Set([...state.emails, ...state.pinnedEmails]);

  return listed.has(normalized) || listed.has(domainEntry);
}

/**
 * Whether an account may use the platform: admins and the local developer always may (plan decision 5).
 * @param account - The signed-in account.
 * @param state - The rule in force.
 * @returns True when the account is allowed.
 */
export function isAccountAllowed(account: BetaAccount, state: WhitelistState): boolean {
  return account.isAdmin || account.isLocal || isEmailAllowed(account.email, state);
}

/**
 * The saved list cannot be read and no earlier copy is in memory (plan decision 8). Non-admins are
 * refused until it can be: the whitelist never opens by accident.
 */
export class WhitelistUnavailableError extends Error {
  readonly statusCode = 503;
  readonly isRetryable = true;

  constructor(message = 'We could not check the invite list just now. Please try again in a moment.') {
    super(message);
    this.name = 'WhitelistUnavailableError';
  }
}

/** Some pasted entries are neither an email nor an `@domain`. Nothing was saved. */
export class WhitelistEntryError extends Error {
  readonly statusCode = 400;
  readonly isRetryable = false;

  /** Every invalid entry, as typed — shown back to the admin who typed them, never logged. */
  readonly invalidEntries: string[];

  constructor(invalidEntries: string[]) {
    super(
      invalidEntries.length > 0
        ? `Nothing was saved. These are not an email or an @domain: ${invalidEntries.join(', ')}.`
        : 'Nothing was saved. Enter at least one email or @domain.',
    );
    this.name = 'WhitelistEntryError';
    this.invalidEntries = invalidEntries;
  }
}

/** Saving would take the list past `MAX_WHITELIST_ENTRIES`. Nothing was saved. */
export class WhitelistFullError extends Error {
  readonly statusCode = 400;
  readonly isRetryable = false;

  constructor() {
    super(
      `Nothing was saved. The invite list holds at most ${MAX_WHITELIST_ENTRIES.toLocaleString('en-US')} entries; ` +
        'use an @domain entry for a whole team.',
    );
    this.name = 'WhitelistFullError';
  }
}
