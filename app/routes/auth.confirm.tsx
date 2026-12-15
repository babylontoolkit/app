/**
 * `/auth/confirm` — the page every link in an account email opens (SPEC §4.5.1).
 *
 * Opening the page uses nothing up: only its button does. That is what makes a link work on another device,
 * where the browser that started the request is not there, and what keeps a mail scanner that opens every link
 * from spending it before the person does.
 *
 * The token in the address is as good as a password until it is used. So it is never logged, the page sends no
 * referrer and is never stored, and the address bar is cleaned as soon as the page is up.
 */
import { useEffect, useState } from 'react';
import {
  json,
  redirect,
  type ActionFunctionArgs,
  type HeadersFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from '@remix-run/cloudflare';
import { Form, useActionData, useLoaderData } from '@remix-run/react';
import { ACCOUNT_BUTTON, AccountPage, NewLinkForm } from '~/components/auth/AccountPage';
import { brand } from '~/config/brand';
import { describeAuthProblem, readNextPath, toAuthProblem } from '~/lib/auth/auth-problem';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { createRequestClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('auth.confirm');

const PAGE_PATH = '/auth/confirm';

const PRIVATE_PAGE_HEADERS = { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };

/** The kinds of link we send, with what the page says before the button is pressed. */
const LINKS = {
  signup: { title: 'Confirm your email', text: 'One click and your account is ready.', button: 'Confirm your email' },
  email: { title: 'Confirm your email', text: 'One click and your account is ready.', button: 'Confirm your email' },
  recovery: {
    title: 'Reset your password',
    text: 'You choose the new password on the next page.',
    button: 'Set a new password',
  },
  email_change: {
    title: 'Confirm your new email',
    text: 'We ask at both addresses before your email changes.',
    button: 'Confirm the new address',
  },
} as const;

type LinkType = keyof typeof LINKS;

type ConfirmView =
  | { state: 'ready'; tokenHash: string; type: LinkType; next: string }
  | { state: 'other_address' }
  | { state: 'problem'; message: string; type: LinkType | null }
  | { state: 'no_accounts' };

export const meta: MetaFunction = () => [
  { title: `Confirm — ${brand.company}` },
  { name: 'robots', content: 'noindex' },
];

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

function readLinkType(value: unknown): LinkType | null {
  return typeof value === 'string' && Object.hasOwn(LINKS, value) ? (value as LinkType) : null;
}

/** Cookies from Supabase, plus the headers every answer of this page carries. */
function withPrivacy(cookies: Headers = new Headers()): Headers {
  for (const [name, value] of Object.entries(PRIVATE_PAGE_HEADERS)) {
    cookies.set(name, value);
  }

  return cookies;
}

function showView(view: ConfirmView, status = 200, cookies?: Headers) {
  return json<ConfirmView>(view, { status, headers: withPrivacy(cookies) });
}

/** Shows what the link is for. It never uses the token. */
export async function loader({ request, context }: LoaderFunctionArgs) {
  if (!isSupabaseConfigured(context)) {
    return showView({ state: 'no_accounts' });
  }

  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get('token_hash');
  const type = readLinkType(searchParams.get('type'));

  if (!tokenHash || !type) {
    return showView({ state: 'problem', message: 'Open the link in your email again, or ask for a new one.', type });
  }

  return showView({ state: 'ready', tokenHash, type, next: searchParams.get('next') ?? '' });
}

/** Uses the link. The cookies Supabase sets must ride on the answer, or the person is signed out at once. */
export async function action({ request, context }: ActionFunctionArgs) {
  if (!isSupabaseConfigured(context)) {
    return showView({ state: 'no_accounts' }, 503);
  }

  // Another site could post its own link here and sign someone into an account that is not theirs.
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return showView({ state: 'problem', message: describeAuthProblem('failed'), type: null }, 403);
  }

  const form = await request.formData();
  const tokenHash = form.get('token_hash');
  const type = readLinkType(form.get('type'));

  if (typeof tokenHash !== 'string' || !tokenHash || !type) {
    return showView({ state: 'problem', message: describeAuthProblem('link_expired'), type }, 400);
  }

  const { client, headers: cookies } = await createRequestClient(request, context);
  const { data, error } = await client.auth.verifyOtp({ token_hash: tokenHash, type });

  if (error) {
    logger.warn(`An account link of type ${type} was refused: ${error.code ?? error.status}`);

    const message = describeAuthProblem(toAuthProblem(error.code, error.message));

    return showView({ state: 'problem', message, type }, 400, cookies);
  }

  if (type === 'recovery') {
    return redirect('/auth/reset', { headers: withPrivacy(cookies) });
  }

  // Without a session this was the first of the two links, and the other address has not answered yet.
  if (type === 'email_change' && !data.session) {
    return showView({ state: 'other_address' }, 200, cookies);
  }

  const next = form.get('next');
  const nextPath = readNextPath(typeof next === 'string' ? next : null, appUrlForRequest(request, context));

  return redirect(nextPath, { headers: withPrivacy(cookies) });
}

export default function ConfirmRoute() {
  const loaderView = useLoaderData<ConfirmView>();
  const actionView = useActionData<ConfirmView>();

  useEffect(() => {
    window.history.replaceState(window.history.state, '', PAGE_PATH);
  }, []);

  return <ConfirmPage view={actionView ?? loaderView} />;
}

function ConfirmPage({ view }: { view: ConfirmView }) {
  if (view.state === 'no_accounts') {
    return <AccountPage title="This link cannot be used" text="Accounts are not configured on this server." />;
  }

  if (view.state === 'other_address') {
    return <AccountPage title="One more link" text="Thanks. Now open the link we sent to your other address." />;
  }

  if (view.state === 'problem') {
    return (
      <AccountPage title="This link cannot be used" text={view.message}>
        <NextStep type={view.type} />
      </AccountPage>
    );
  }

  return <ConfirmButton view={view} />;
}

/** How to get another link. An email change can only be asked for again by the person who is signed in. */
function NextStep({ type }: { type: LinkType | null }) {
  if (type === 'email_change') {
    return (
      <>
        <p className="text-sm text-bolt-elements-textSecondary mb-3">
          To get one, sign in, open Settings, press your picture at the top right and then Edit Profile. Enter your new
          address there again.
        </p>
        <a href="/" className={ACCOUNT_BUTTON}>
          Go to {brand.company}
        </a>
      </>
    );
  }

  return <NewLinkForm intent={type === 'recovery' ? 'reset' : 'resend'} />;
}

function ConfirmButton({ view }: { view: Extract<ConfirmView, { state: 'ready' }> }) {
  // A second press would find the link already used, and show a failure although the first one worked.
  const [isSent, setIsSent] = useState(false);
  const { title, text, button } = LINKS[view.type];

  // A real page load, not a fetch: the whole app has to read the new session.
  return (
    <AccountPage title={title} text={text}>
      <Form method="post" action={PAGE_PATH} reloadDocument onSubmit={() => setIsSent(true)}>
        <input type="hidden" name="token_hash" value={view.tokenHash} />
        <input type="hidden" name="type" value={view.type} />
        <input type="hidden" name="next" value={view.next} />
        <button type="submit" disabled={isSent} className={ACCOUNT_BUTTON}>
          {isSent ? 'Working…' : button}
        </button>
      </Form>
    </AccountPage>
  );
}
