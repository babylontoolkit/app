/**
 * Send one email through Resend (SPEC §4.6). Plain `fetch`: one request does not need a package.
 *
 * What matters to the caller is whether trying again is safe. A refusal means nothing was sent. No answer means
 * it may have been sent, so only the same idempotency key may be used again.
 */
import { brand, DEFAULT_APP_URL } from '~/config/brand';
import { env, NotConfiguredError } from '~/lib/.server/env';
import { readStandInUrl } from '~/lib/.server/payments/settings';

/** One email, in plain text and in HTML. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * What became of an email. `refused` means it was certainly not sent: our quota is used up, Resend is busy, or
 * it does not accept this email. `unknown` means nobody can say.
 */
export type EmailResult =
  | { outcome: 'sent' }
  | { outcome: 'refused'; reason: 'daily_limit' | 'busy' | 'rejected'; detail: string }
  | { outcome: 'unknown'; detail: string };

interface ResendAccess {
  address: string;
  apiKey: string;
}

const RESEND_ADDRESS = 'https://api.resend.com/emails';
const USER_AGENT = 'codewrx-app';
const REQUEST_TIMEOUT_MS = 15_000;
const DETAIL_LENGTH = 200;

/** What the stand-in server of the tests gets instead of the real key. */
const STAND_IN_KEY = 'stand-in';

const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;

const QUOTA_USED_UP = /(daily|monthly)_quota_exceeded/;
const SAME_EMAIL_IN_PROGRESS = 'concurrent_idempotent_requests';

let testFetch: typeof fetch | undefined;

/** Test seam. Without it no test can send an email. */
export function setEmailFetch(fetcher: typeof fetch | undefined): void {
  testFetch = fetcher;
}

/** Where to send to, or `null` without a key. A run with the stand-in server never reaches Resend. */
function readAccess(context: unknown): ResendAccess | null {
  const standInUrl = readStandInUrl(context)?.replace(/\/+$/, '');

  if (standInUrl) {
    return { address: `${standInUrl}/resend/emails`, apiKey: STAND_IN_KEY };
  }

  const apiKey = env(context, 'RESEND_API_KEY');

  return apiKey ? { address: RESEND_ADDRESS, apiKey } : null;
}

/** Whether this server can send email. */
export function isEmailConfigured(context?: unknown): boolean {
  return readAccess(context) !== null;
}

function senderAddress(context: unknown): string {
  return env(context, 'EMAIL_FROM') ?? `${brand.company} <credits@${new URL(DEFAULT_APP_URL).hostname}>`;
}

/**
 * The `fetch` to use. Vitest loads the real key from `.env.local`, so a test must bring its own.
 *
 * @throws Error under Vitest without `setEmailFetch`.
 */
function emailFetch(): typeof fetch {
  if (testFetch) {
    return testFetch;
  }

  if (process.env.VITEST) {
    throw new Error('A test must never send a real email. Call setEmailFetch first.');
  }

  return fetch;
}

/** The answer's text. The status alone already says whether the email went out, so a broken body is no failure. */
async function readAnswer(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function describeRefusal(status: number, answer: string): EmailResult {
  const detail = `${status} ${answer.slice(0, DETAIL_LENGTH)}`;

  if (status === HTTP_TOO_MANY_REQUESTS && QUOTA_USED_UP.test(answer)) {
    return { outcome: 'refused', reason: 'daily_limit', detail };
  }

  if (status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR) {
    return { outcome: 'refused', reason: 'busy', detail };
  }

  if (status === HTTP_CONFLICT && answer.includes(SAME_EMAIL_IN_PROGRESS)) {
    return { outcome: 'unknown', detail };
  }

  return { outcome: 'refused', reason: 'rejected', detail };
}

/**
 * Send one email. Resend sends two requests with the same key only once.
 *
 * @param idempotencyKey - The same for a repeat of this exact email, another one for every new text.
 * @returns What became of it. A network failure is an `unknown` result and never an exception.
 * @throws Error before anything is sent: no key is set, or a test did not bring its own `fetch`.
 */
export async function sendEmail(
  message: EmailMessage,
  idempotencyKey: string,
  context?: unknown,
): Promise<EmailResult> {
  const fetcher = emailFetch();
  const access = readAccess(context);

  if (!access) {
    throw new NotConfiguredError('Email', 'Set RESEND_API_KEY in the server environment.');
  }

  const { to, subject, html, text } = message;
  const request: RequestInit = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${access.apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ from: senderAddress(context), to: [to], subject, html, text }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };

  let response: Response;

  try {
    response = await fetcher(access.address, request);
  } catch (error) {
    return { outcome: 'unknown', detail: `No answer: ${(error as Error).message}`.slice(0, DETAIL_LENGTH) };
  }

  return response.ok ? { outcome: 'sent' } : describeRefusal(response.status, await readAnswer(response));
}
