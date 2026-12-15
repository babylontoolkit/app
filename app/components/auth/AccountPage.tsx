/** The frame and the parts shared by the pages an account email opens (SPEC §4.5.1). */
import { useState, type FormEvent, type ReactNode } from 'react';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { classNames } from '~/utils/classNames';
import { postAuth } from './auth-request';

export const ACCOUNT_INPUT = classNames(
  'w-full px-3 py-2 rounded-md text-sm bg-bolt-elements-background-depth-1',
  'border border-bolt-elements-borderColor text-bolt-elements-textPrimary',
  'focus:outline-none focus:border-bolt-elements-focus',
);

export const ACCOUNT_BUTTON = classNames(
  'block w-full py-2 rounded-md text-sm font-medium mt-1 text-center',
  'bg-bolt-elements-button-primary-background hover:bg-bolt-elements-button-primary-backgroundHover',
  'text-bolt-elements-item-contentAccent disabled:opacity-50',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500',
);

interface AccountPageProps {
  title: string;

  /** One sentence under the title: what happened, or what the button does. */
  text: string;
  children?: ReactNode;
}

/** One card in the middle of the page, under the app's own header. */
export function AccountPage({ title, text, children }: AccountPageProps) {
  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <main className="flex-1 flex items-center justify-center px-4">
        <div
          className="w-full max-w-sm rounded-xl p-6 bg-bolt-elements-background-depth-2
            border border-bolt-elements-borderColor shadow-xl"
        >
          <h1 className="text-lg font-semibold text-bolt-elements-textPrimary mb-1">{title}</h1>
          <p className="text-sm text-bolt-elements-textSecondary mb-4">{text}</p>
          {children}
        </div>
      </main>
    </div>
  );
}

interface NewLinkFormProps {
  /** `resend` sends the link that confirms an address, `reset` the one that sets a new password. */
  intent: 'resend' | 'reset';
}

/** Asks for another email when a link cannot be used. The answer is the same for an address we do not know. */
export function NewLinkForm({ intent }: NewLinkFormProps) {
  const [email, setEmail] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [problem, setProblem] = useState('');

  const askForLink = async (event: FormEvent) => {
    event.preventDefault();
    setIsBusy(true);
    setAnswer('');
    setProblem('');

    try {
      const { message } = await postAuth({ intent, email });
      setAnswer(message ?? 'Check your inbox.');
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <form onSubmit={askForLink} className="flex flex-col gap-2">
      <input
        type="email"
        required
        autoComplete="email"
        aria-label="Your email address"
        placeholder="you@example.com"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        className={ACCOUNT_INPUT}
      />
      <button type="submit" disabled={isBusy} className={ACCOUNT_BUTTON}>
        {isBusy ? 'Working…' : 'Send a new link'}
      </button>

      {answer && (
        <p role="status" className="text-sm text-bolt-elements-textPrimary">
          {answer}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-bolt-elements-icon-error">
          {problem}
        </p>
      )}
    </form>
  );
}
