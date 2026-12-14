import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Button } from '~/components/ui/Button';

type CopyResult = 'none' | 'copied' | 'failed';

interface SecretFieldProps {
  label: string;
  value: string;
  copyLabel: string;
  valueRef?: RefObject<HTMLElement>;
}

/** One value to copy. A click on the value selects all of it, for browsers that block the copy button. */
function SecretField({ label, value, copyLabel, valueRef }: SecretFieldProps) {
  const labelId = useId();
  const [copyResult, setCopyResult] = useState<CopyResult>('none');

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyResult('copied');
    } catch {
      setCopyResult('failed');
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs text-bolt-elements-textSecondary">
        {label}
      </span>
      <div className="flex flex-wrap items-start gap-2">
        <code
          ref={valueRef}
          role="textbox"
          aria-readonly="true"
          aria-labelledby={labelId}
          tabIndex={0}
          className="min-w-48 flex-1 select-all break-all rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-2 text-xs leading-relaxed text-bolt-elements-textPrimary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        >
          {value}
        </code>
        <Button type="button" variant="outline" aria-label={copyLabel} onClick={() => void copy()}>
          {copyResult === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <span role="status" className="sr-only">
        {copyResult === 'copied' && `${label} copied`}
      </span>
      {copyResult === 'failed' && (
        <p role="alert" className="text-xs text-bolt-elements-button-danger-text">
          Your browser blocked the copy. Click the text to select it, then copy it yourself.
        </p>
      )}
    </div>
  );
}

interface NewTokenCardProps {
  /** The full token. Only the component's own memory holds it. */
  token: string;
  name: string;
}

/** Shows a new token, the one time it can be seen, and moves the keyboard to it. */
export function NewTokenCard({ token, name }: NewTokenCardProps) {
  const headingId = useId();
  const tokenRef = useRef<HTMLElement>(null);

  useEffect(() => tokenRef.current?.focus(), []);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-green-500/40 bg-green-500/5 p-4"
    >
      <div>
        <h3 id={headingId} className="break-words text-sm font-medium text-bolt-elements-textPrimary">
          “{name}” is ready
        </h3>
        <p className="mt-1 text-sm text-bolt-elements-textSecondary">
          Copy the token now. It cannot be shown again once you leave this page.
        </p>
      </div>
      <SecretField label="Token" value={token} copyLabel="Copy the token" valueRef={tokenRef} />
      <SecretField
        label="Line for your server's environment"
        value={`GAME_SERVER_TOKEN=${token}`}
        copyLabel="Copy the environment line"
      />
    </section>
  );
}
