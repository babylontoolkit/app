/** The text of the one email a person gets before unused credits expire (SPEC §4.6). */
import { brand } from '~/config/brand';
import { escapeHtml } from '~/utils/escapeHtml';
import type { EmailMessage } from './resend';

/** Credits that expire at one moment. */
interface ExpiringCredits {
  credits: number;
  expiresAt: string;
}

/** Credits that expire on one day. */
interface ExpiryDay {
  day: string;
  credits: number;
}

const formatCount = (count: number): string => count.toLocaleString('en-US');

const creditWord = (count: number): string => (count === 1 ? 'credit' : 'credits');

/** A day as "12 March 2027". The server does not know the reader's time zone, so it is the day in UTC. */
function formatDay(time: string): string {
  return new Date(time).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The credits per day, the first day first. */
function groupByDay(items: ExpiringCredits[]): ExpiryDay[] {
  const creditsByDay = new Map<string, number>();
  const soonestFirst = [...items].sort((first, second) => Date.parse(first.expiresAt) - Date.parse(second.expiresAt));

  for (const { credits, expiresAt } of soonestFirst) {
    const day = formatDay(expiresAt);
    creditsByDay.set(day, (creditsByDay.get(day) ?? 0) + credits);
  }

  return [...creditsByDay].map(([day, credits]) => ({ day, credits }));
}

/**
 * Write the warning for credits that expire soon.
 *
 * @param input.items - At least one batch of credits. Batches that end on the same day share a line.
 * @param input.creditsPageUrl - The full address of the page with the credits.
 */
export function buildExpiryEmail(input: {
  items: ExpiringCredits[];
  creditsPageUrl: string;
}): Omit<EmailMessage, 'to'> {
  const days = groupByDay(input.items);
  const total = days.reduce((sum, { credits }) => sum + credits, 0);
  const isOneDay = days.length === 1;
  const when = isOneDay ? `on ${days[0].day}` : `soon, the first on ${days[0].day}`;
  const verb = total === 1 ? 'expires' : 'expire';

  const subject = `${formatCount(total)} ${creditWord(total)} ${verb} ${when}`;
  const opening = `You have ${formatCount(total)} unused ${brand.company} ${creditWord(total)} that ${verb} ${when}.`;
  const closing = 'You get this email once for these credits.';
  const dayLines = isOneDay
    ? []
    : days.map(({ day, credits }) => `${formatCount(credits)} ${creditWord(credits)} on ${day}`);

  const text = [
    opening,
    ...(isOneDay ? [] : [dayLines.join('\n')]),
    `See your credits: ${input.creditsPageUrl}`,
    closing,
  ]
    .join('\n\n')
    .concat('\n');

  const dayList = dayLines.map((line) => `<li>${escapeHtml(line)}</li>`).join('');
  const html = [
    `<p>${escapeHtml(opening)}</p>`,
    ...(isOneDay ? [] : [`<ul>${dayList}</ul>`]),
    `<p><a href="${escapeHtml(input.creditsPageUrl)}">See your credits</a></p>`,
    `<p>${escapeHtml(closing)}</p>`,
  ].join('\n');

  return { subject, text, html };
}
