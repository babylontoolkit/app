/**
 * What a person can change about their account: name, email, password and where they are signed in (SPEC §4.5.1).
 *
 * Everything here goes through `/api/auth`, and the server decides what is allowed. Its sentence is shown next to
 * the field it is about.
 */
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { postAuth } from '~/components/auth/auth-request';
import { MIN_PASSWORD_LENGTH } from '~/lib/auth/safe-redirect';
import { refreshSession } from '~/lib/stores/session';
import { classNames } from '~/utils/classNames';

/** How someone signs in. Supabase calls a password `email`; the server has already translated that. */
type SignInMethod = 'password' | 'google' | 'github';

/** The answer of `GET /api/account`. */
interface AccountDetails {
  email: string;
  displayName: string;
  methods: SignInMethod[];
}

const METHODS: Record<SignInMethod, { name: string; icon: string }> = {
  password: { name: 'Email and password', icon: 'i-ph:password-duotone' },
  google: { name: 'Google', icon: 'i-ph:google-logo' },
  github: { name: 'GitHub', icon: 'i-ph:github-logo' },
};

const INPUT = classNames(
  'w-full min-w-0 px-3 py-2 rounded-lg text-sm',
  'bg-white dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700/50',
  'text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500',
  'focus:outline-none focus:ring-2 focus:ring-purple-500/50 focus:border-purple-500/50',
);

const BUTTON = classNames(
  'shrink-0 px-4 py-2 rounded-lg text-sm font-medium transition-colors',
  'bg-bolt-elements-button-primary-background hover:bg-bolt-elements-button-primary-backgroundHover',
  'text-bolt-elements-item-contentAccent disabled:opacity-50 disabled:cursor-not-allowed',
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500/50',
);

interface RequestNote {
  isProblem: boolean;
  text: string;
}

/** One request at a time, with the sentence it ended in. */
function useAccountRequest() {
  const [isBusy, setIsBusy] = useState(false);
  const [note, setNote] = useState<RequestNote | null>(null);

  /** @returns Whether the server did it. */
  const send = async (body: Record<string, unknown>, successText: string): Promise<boolean> => {
    setIsBusy(true);
    setNote(null);

    try {
      const { message } = await postAuth(body);
      setNote({ isProblem: false, text: message ?? successText });

      return true;
    } catch (error) {
      setNote({ isProblem: true, text: (error as Error).message });

      return false;
    } finally {
      setIsBusy(false);
    }
  };

  return { isBusy, note, setNote, send };
}

function NoteLine({ note }: { note: RequestNote | null }) {
  if (!note) {
    return null;
  }

  return (
    <p
      role={note.isProblem ? 'alert' : 'status'}
      className={classNames(
        'mt-2 text-sm',
        note.isProblem ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400',
      )}
    >
      {note.text}
    </p>
  );
}

function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block text-sm font-medium text-gray-900 dark:text-gray-100 mb-2">
      {children}
    </label>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">{children}</p>;
}

function DisplayNameForm({ displayName }: { displayName: string }) {
  const fieldId = useId();
  const [value, setValue] = useState(displayName);
  const { isBusy, note, send } = useAccountRequest();

  const save = async (event: FormEvent) => {
    event.preventDefault();

    if (await send({ intent: 'update-profile', displayName: value }, 'Your display name was saved.')) {
      await refreshSession();
    }
  };

  return (
    <form onSubmit={save}>
      <FieldLabel htmlFor={fieldId}>Display name</FieldLabel>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id={fieldId}
          type="text"
          required
          autoComplete="nickname"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className={INPUT}
        />
        <button type="submit" disabled={isBusy} className={BUTTON}>
          Save name
        </button>
      </div>
      <NoteLine note={note} />
    </form>
  );
}

function EmailForm({ email }: { email: string }) {
  const fieldId = useId();
  const [value, setValue] = useState(email);
  const { isBusy, note, send } = useAccountRequest();

  const change = (event: FormEvent) => {
    event.preventDefault();
    void send({ intent: 'change-email', email: value }, 'Check both inboxes.');
  };

  return (
    <form onSubmit={change}>
      <FieldLabel htmlFor={fieldId}>Email</FieldLabel>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id={fieldId}
          type="email"
          required
          autoComplete="email"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className={INPUT}
        />
        <button type="submit" disabled={isBusy} className={BUTTON}>
          Change email
        </button>
      </div>
      <NoteLine note={note} />
      <Hint>
        You keep your present address until the new one is confirmed. If no link arrives, try another address.
      </Hint>
    </form>
  );
}

interface PasswordFormProps {
  hasPassword: boolean;
  onPasswordSet: () => void;
}

function PasswordForm({ hasPassword, onPasswordSet }: PasswordFormProps) {
  const passwordId = useId();
  const repeatId = useId();
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const { isBusy, note, setNote, send } = useAccountRequest();

  const save = async (event: FormEvent) => {
    event.preventDefault();

    if (password !== repeated) {
      setNote({ isProblem: true, text: 'Those passwords do not match.' });
      return;
    }

    if (await send({ intent: 'update-password', password }, 'Your password has been changed.')) {
      setPassword('');
      setRepeated('');
      onPasswordSet();
    }
  };

  return (
    <form onSubmit={save}>
      <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
        <div className="flex-1 min-w-0">
          <FieldLabel htmlFor={passwordId}>New password</FieldLabel>
          <input
            id={passwordId}
            type="password"
            required
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={INPUT}
          />
        </div>
        <div className="flex-1 min-w-0">
          <FieldLabel htmlFor={repeatId}>Repeat the password</FieldLabel>
          <input
            id={repeatId}
            type="password"
            required
            autoComplete="new-password"
            value={repeated}
            onChange={(event) => setRepeated(event.target.value)}
            className={INPUT}
          />
        </div>
        <button type="submit" disabled={isBusy} className={BUTTON}>
          {hasPassword ? 'Change password' : 'Set a password'}
        </button>
      </div>
      <NoteLine note={note} />
      <Hint>
        At least {MIN_PASSWORD_LENGTH} characters.
        {!hasPassword && ' You can then also sign in with your email and this password.'}
      </Hint>
    </form>
  );
}

function SignInMethods({ methods }: { methods: SignInMethod[] }) {
  return (
    <div>
      <h4 className="text-sm font-medium text-gray-900 dark:text-gray-100 mb-2">How you sign in</h4>
      <ul className="flex flex-wrap gap-2">
        {methods.map((method) => (
          <li
            key={method}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200"
          >
            <span className={METHODS[method].icon} aria-hidden="true" />
            {METHODS[method].name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SignOutEverywhere() {
  const { isBusy, note, send } = useAccountRequest();

  const signOut = async () => {
    // A page load, so nothing of this account stays on the screen.
    if (await send({ intent: 'signout-everywhere' }, 'You are signed out.')) {
      window.location.href = '/';
    }
  };

  return (
    <div>
      <button type="button" disabled={isBusy} onClick={signOut} className={BUTTON}>
        Sign out of every device
      </button>
      <NoteLine note={note} />
      <Hint>This signs you out here too.</Hint>
    </div>
  );
}

/** Reads `/api/account`, or throws the sentence that says why it could not. */
async function readAccount(): Promise<AccountDetails> {
  const response = await fetch('/api/account').catch(() => undefined);
  const answer = (await response?.json().catch(() => undefined)) as (AccountDetails & { message?: string }) | undefined;

  if (!response?.ok || !answer) {
    throw new Error(answer?.message ?? 'The server did not answer. Please try again.');
  }

  return answer;
}

/** The account settings of the person who is signed in. */
export function AccountSettingsForm() {
  const [account, setAccount] = useState<AccountDetails | null>(null);
  const [problem, setProblem] = useState('');

  const load = useCallback(async () => {
    setProblem('');

    try {
      setAccount(await readAccount());
    } catch (error) {
      setProblem((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addPasswordMethod = () => {
    setAccount((current) => {
      if (!current || current.methods.includes('password')) {
        return current;
      }

      return { ...current, methods: [...current.methods, 'password'] };
    });
  };

  if (problem) {
    return (
      <div className="mt-4 rounded-xl border border-gray-200 dark:border-gray-700/50 p-4">
        <NoteLine note={{ isProblem: true, text: problem }} />
        <button type="button" onClick={() => void load()} className={classNames(BUTTON, 'mt-3')}>
          Try again
        </button>
      </div>
    );
  }

  if (!account) {
    return (
      <p role="status" className="mt-4 text-sm text-gray-500 dark:text-gray-400">
        Loading your account settings…
      </p>
    );
  }

  return (
    <section
      aria-label="Account settings"
      className="mt-4 rounded-xl border border-gray-200 dark:border-gray-700/50 p-4 flex flex-col gap-6"
    >
      <DisplayNameForm displayName={account.displayName} />
      <EmailForm email={account.email} />
      <PasswordForm hasPassword={account.methods.includes('password')} onPasswordSet={addPasswordMethod} />
      <SignInMethods methods={account.methods} />
      <SignOutEverywhere />
    </section>
  );
}
