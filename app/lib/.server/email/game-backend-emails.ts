/**
 * The text of the three emails of a Game Backend notice (supabase-game-backend D37, SPEC §14): when the notice
 * starts, a few days before the backends go offline, and when they have gone offline.
 *
 * codewrx keeps no game names, so each email names the developer's Supabase projects instead. The notice also
 * covers the developer's game servers and Unity Pro Tools, which work with their developer API key
 * (codewrx-api-key D3), so an owner of keys but no backend gets the same emails without a project list.
 */
import { brand } from '~/config/brand';
import { escapeHtml } from '~/utils/escapeHtml';
import type { EmailMessage } from './resend';

/** Which email of a notice: when it starts, the reminder before the end, or the end itself. */
export type NoticeEmailKind = 'started' | 'reminder' | 'offline';

/** What every notice email says. */
export interface NoticeEmailInput {
  /** When the backends go (or went) offline, as an ISO time. */
  offlineAt: string;

  /** The refs of the developer's Supabase projects that run a Game Backend. */
  supabaseRefs: string[];

  /** The full address of the page where the developer renews their plan. */
  renewUrl: string;
}

/** What the notice stops, in the words every email uses. */
const SERVICES = "your games' online services, your game servers and the Unity Pro Tools";

/** The lines of one email, before they become text and HTML. */
interface NoticeWording {
  subject: string;
  opening: string;
  detail: string;
}

/** A day as "12 March 2027". The server does not know the reader's time zone, so it is the day in UTC. */
function formatDay(time: string): string {
  return new Date(time).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The text with its first letter in upper case, for the start of a sentence. */
function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** What each kind of email says. */
function wordingFor(kind: NoticeEmailKind, offlineDay: string): NoticeWording {
  const company = brand.company;

  if (kind === 'started') {
    return {
      subject: `Your ${company} plan has ended: your online services stop on ${offlineDay}`,
      opening: `Your ${company} monthly plan has ended. ${capitalized(SERVICES)} keep working until ${offlineDay}, then they stop until you renew.`,
      detail: 'Renew before then and nothing changes for your players.',
    };
  }

  if (kind === 'reminder') {
    return {
      subject: `Your ${company} online services stop on ${offlineDay}`,
      opening: `Your ${company} monthly plan has ended, and ${SERVICES} stop on ${offlineDay}.`,
      detail: 'Renew before then and nothing changes for your players.',
    };
  }

  return {
    subject: `Your ${company} online services have stopped`,
    opening: `${capitalized(SERVICES)} have stopped since ${offlineDay}, because your ${company} monthly plan has ended.`,
    detail: 'Renew and they are back within minutes, with no new setup.',
  };
}

/**
 * Write one email of a Game Backend notice.
 *
 * @param kind - Which email of the notice.
 * @param input - The date, the Supabase projects and the renew page.
 * @returns The subject and body; the caller adds the address.
 */
export function buildNoticeEmail(kind: NoticeEmailKind, input: NoticeEmailInput): Omit<EmailMessage, 'to'> {
  const { subject, opening, detail } = wordingFor(kind, formatDay(input.offlineAt));
  const hasProjects = input.supabaseRefs.length > 0;
  const projectsLine =
    input.supabaseRefs.length === 1
      ? 'This is about the Game Backend in your Supabase project:'
      : 'This is about the Game Backends in your Supabase projects:';
  const keptLine = hasProjects
    ? 'Nothing is deleted: your data stays in your own Supabase projects.'
    : 'Nothing is deleted: your API keys start working again when you renew.';
  const projectText = hasProjects ? [`${projectsLine}\n${input.supabaseRefs.join('\n')}`] : [];

  const text = [opening, detail, ...projectText, keptLine, `Renew your plan: ${input.renewUrl}`]
    .join('\n\n')
    .concat('\n');

  const projectList = input.supabaseRefs.map((ref) => `<li>${escapeHtml(ref)}</li>`).join('');
  const projectHtml = hasProjects ? [`<p>${escapeHtml(projectsLine)}</p>`, `<ul>${projectList}</ul>`] : [];
  const html = [
    `<p>${escapeHtml(opening)}</p>`,
    `<p>${escapeHtml(detail)}</p>`,
    ...projectHtml,
    `<p>${escapeHtml(keptLine)}</p>`,
    `<p><a href="${escapeHtml(input.renewUrl)}">Renew your plan</a></p>`,
  ].join('\n');

  return { subject, text, html };
}
