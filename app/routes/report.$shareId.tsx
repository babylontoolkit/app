/**
 * `/report/:shareId` — report a shared game to our moderators (SPEC §5, public content moderation).
 *
 * A shared game opens as itself, with nothing of ours drawn on it, so this page is where a report starts: every
 * public card in our Gallery links here. It says what reporting does, takes one reason, and sends it to the report
 * route that already files reports into the staff queue (`/api/play/:shareId/report`).
 *
 * **No sign-in, and no loader.** Anyone can report, and the page never looks the game up: it reads the same for a
 * game that exists and one that does not, just as the report route answers the same for both. A page that showed
 * a game's title, or a "not found", would tell a stranger which private links are real.
 */
import type { MetaFunction } from '@remix-run/cloudflare';
import { Link, useParams } from '@remix-run/react';
import { useState, type FormEvent } from 'react';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { brand } from '~/config/brand';

/** The longest reason the report route keeps. */
const MAX_REASON_LENGTH = 1000;

/** The id that labels the reason field. */
const REASON_FIELD_ID = 'report-reason';

/** Where the page stands: writing, sending, sent, or a send that failed. */
type ReportState = 'writing' | 'sending' | 'sent' | 'failed';

/** What reporting does, in the page's words. */
const REPORT_EXPLANATION =
  'Tell us what is wrong with this game. A moderator reads every report and may hide or remove the game. You do not need an account to send one.';

/** The thank-you shown once the report is sent. */
const REPORT_THANKS = 'Thank you. A moderator will look at this game.';

/** Shown when the report could not be sent. */
const REPORT_FAILED = 'Your report could not be sent. Please try again in a moment.';

export const meta: MetaFunction = () => [
  { title: 'Report a game' },
  { name: 'description', content: `Report a game shared with the ${brand.productName}.` },
  { name: 'robots', content: 'noindex' },
];

/**
 * Send one report.
 *
 * @param shareId The game's share id, as it appears in the address.
 * @param reason What the visitor wrote.
 * @returns Whether the report route accepted it.
 */
async function sendReport(shareId: string, reason: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/play/${encodeURIComponent(shareId)}/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason }),
    });

    return response.ok;
  } catch {
    return false;
  }
}

/** The thank-you, with a way back to the Gallery. */
function ReportSent() {
  return (
    <div role="status" className="mt-6 rounded-lg border border-bolt-elements-borderColor p-4">
      <p className="text-bolt-elements-textPrimary">{REPORT_THANKS}</p>
      <Link to="/gallery" className="mt-3 inline-block text-sm text-accent-500 hover:underline">
        Back to the Gallery
      </Link>
    </div>
  );
}

/** The report form: one text field and one button. */
function ReportForm({ shareId }: { shareId: string }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<ReportState>('writing');
  const isSending = state === 'sending';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState('sending');
    setState((await sendReport(shareId, reason.trim())) ? 'sent' : 'failed');
  }

  if (state === 'sent') {
    return <ReportSent />;
  }

  return (
    <form className="mt-6 flex flex-col gap-3" onSubmit={submit}>
      <label htmlFor={REASON_FIELD_ID} className="text-sm font-medium text-bolt-elements-textPrimary">
        What is wrong with it?
      </label>
      <textarea
        id={REASON_FIELD_ID}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={MAX_REASON_LENGTH}
        rows={5}
        required
        className="w-full rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3 text-sm text-bolt-elements-textPrimary focus:outline-none focus:ring-2 focus:ring-accent-500"
      />
      {state === 'failed' && (
        <p role="alert" className="text-sm text-red-500">
          {REPORT_FAILED}
        </p>
      )}
      <button
        type="submit"
        disabled={isSending || reason.trim() === ''}
        className="self-start rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
      >
        {isSending ? 'Sending…' : 'Send report'}
      </button>
    </form>
  );
}

export default function ReportGame() {
  const shareId = useParams().shareId ?? '';

  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1 overflow-auto">
      <BackgroundRays />
      <Header />
      <main className="flex-1 w-full max-w-xl mx-auto px-6 py-10">
        <h1 className="text-2xl font-semibold text-bolt-elements-textPrimary">Report a game</h1>
        <p className="mt-2 text-bolt-elements-textSecondary">{REPORT_EXPLANATION}</p>
        <ReportForm shareId={shareId} />
      </main>
    </div>
  );
}
