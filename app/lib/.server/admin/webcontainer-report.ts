/**
 * WebContainer sessions for the Admin usage report (webcontainers-all-templates T3, decision D5).
 *
 * StackBlitz licenses WebContainers per session, and the licence is reckoned per day and per month,
 * so the report buckets the `webcontainer_sessions` rows by calendar day (the last 31) and calendar
 * month (the last 12), in UTC, plus the accounts with the most sessions.
 *
 * **Pure, and no clock.** `now` is an argument, like `buildVmReport`'s: the window ends where the
 * caller says, so every bucket boundary is testable.
 */
import type { WebContainerSession } from '~/lib/.server/sandbox/webcontainer-session-store';
import { UNATTRIBUTED } from './vm-report';

/** WebContainer sessions for the Admin usage report, bucketed for the StackBlitz licence. */
export interface WebContainerSessionReport {
  /** Sessions per calendar day (UTC), the last 31 days, oldest first. */
  daily: Array<{ day: string; sessions: number }>;

  /** Sessions per calendar month (UTC), the last 12 months, oldest first. */
  monthly: Array<{ month: string; sessions: number }>;

  /** Users with the most sessions in the window, most first. */
  topUsers: Array<{ userId: string; sessions: number }>;

  /** Sessions in the whole window. */
  total: number;
}

/** Options for {@link buildWebContainerReport}. */
export interface WebContainerReportOptions {
  /** How many per-user rows to return. Default 10. */
  topN?: number;
}

/** Days in the daily table, today included. */
export const REPORT_DAYS = 31;

/** Months in the monthly table, this month included. The whole report's window. */
export const REPORT_MONTHS = 12;

/** Per-user rows returned when the caller does not say. */
const DEFAULT_TOP_USERS = 10;

/** Milliseconds in one day. */
const DAY_MS = 86_400_000;

/**
 * The UTC calendar day of an instant, as `YYYY-MM-DD`.
 *
 * @param epochMs - The instant, epoch-ms.
 * @returns The day key.
 */
function dayKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/**
 * The UTC calendar month of an instant, as `YYYY-MM`.
 *
 * @param epochMs - The instant, epoch-ms.
 * @returns The month key.
 */
function monthKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 7);
}

/**
 * The day keys of the daily table, oldest first, ending on `now`'s day.
 *
 * @param now - The end of the window, epoch-ms.
 * @returns {@link REPORT_DAYS} day keys.
 */
function windowDays(now: number): string[] {
  const days: string[] = [];

  for (let i = REPORT_DAYS - 1; i >= 0; i--) {
    days.push(dayKey(now - i * DAY_MS));
  }

  return days;
}

/**
 * The month keys of the monthly table, oldest first, ending on `now`'s month.
 *
 * @param now - The end of the window, epoch-ms.
 * @returns {@link REPORT_MONTHS} month keys.
 */
function windowMonths(now: number): string[] {
  const current = new Date(now);
  const months: string[] = [];

  for (let i = REPORT_MONTHS - 1; i >= 0; i--) {
    // `Date.UTC` rolls a negative or overflowing month into the right year.
    months.push(monthKey(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - i, 1)));
  }

  return months;
}

/**
 * Buckets session rows into the licence report.
 *
 * A row counts when it falls inside the last {@link REPORT_MONTHS} calendar months up to `now`; the
 * daily table is the last {@link REPORT_DAYS} days of that window. Every bucket in the window is
 * listed, zero or not, so a quiet day reads as a zero rather than a gap. A malformed row is skipped
 * rather than failing the dashboard; a row with no user counts under `unattributed`.
 *
 * @param sessions - Session rows, in any order.
 * @param now - The end of the window, epoch-ms.
 * @param options - How many per-user rows to return.
 * @returns The bucketed report.
 */
export function buildWebContainerReport(
  sessions: readonly WebContainerSession[],
  now: number,
  options: WebContainerReportOptions = {},
): WebContainerSessionReport {
  const topN =
    Number.isFinite(options.topN) && (options.topN as number) > 0
      ? Math.floor(options.topN as number)
      : DEFAULT_TOP_USERS;

  const dailyCounts = new Map<string, number>(windowDays(now).map((day) => [day, 0]));
  const monthlyCounts = new Map<string, number>(windowMonths(now).map((month) => [month, 0]));
  const perUser = new Map<string, number>();
  let total = 0;

  for (const session of sessions) {
    if (!session || !Number.isFinite(session.bootedAt) || session.bootedAt > now) {
      continue;
    }

    const month = monthKey(session.bootedAt);

    if (!monthlyCounts.has(month)) {
      continue;
    }

    monthlyCounts.set(month, (monthlyCounts.get(month) ?? 0) + 1);
    total += 1;

    const day = dayKey(session.bootedAt);

    if (dailyCounts.has(day)) {
      dailyCounts.set(day, (dailyCounts.get(day) ?? 0) + 1);
    }

    const userId = session.userId || UNATTRIBUTED;
    perUser.set(userId, (perUser.get(userId) ?? 0) + 1);
  }

  const topUsers = [...perUser.entries()]
    .map(([userId, sessionCount]) => ({ userId, sessions: sessionCount }))
    .sort((first, second) => second.sessions - first.sessions || first.userId.localeCompare(second.userId))
    .slice(0, topN);

  return {
    daily: [...dailyCounts.entries()].map(([day, sessionCount]) => ({ day, sessions: sessionCount })),
    monthly: [...monthlyCounts.entries()].map(([month, sessionCount]) => ({ month, sessions: sessionCount })),
    topUsers,
    total,
  };
}
