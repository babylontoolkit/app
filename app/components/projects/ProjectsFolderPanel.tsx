/** The one question the dashboard may ask before it can show the projects folder: which one, or may I open it. */
import { useState } from 'react';
import { PRIMARY_BUTTON } from './control-styles';

export interface ProjectsFolderPanelProps {
  title: string;
  detail: string;
  buttonLabel: string;

  /** USER GESTURE: opens the browser's own folder or permission dialog. */
  onOpen: () => Promise<unknown>;
}

export function ProjectsFolderPanel({ title, detail, buttonLabel, onOpen }: ProjectsFolderPanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const open = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);

    try {
      await onOpen();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-8 flex flex-wrap items-center gap-4 rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-5">
      <span className="i-ph:folder-open text-3xl text-bolt-elements-textSecondary shrink-0" aria-hidden="true" />
      <div className="flex-1 min-w-60">
        <h2 className="font-medium text-bolt-elements-textPrimary">{title}</h2>
        <p className="mt-0.5 text-sm text-bolt-elements-textSecondary">{detail}</p>
        {error && (
          <p className="mt-1 text-sm text-bolt-elements-icon-error" role="alert">
            Your folder could not be opened: {error}
          </p>
        )}
      </div>
      <button type="button" disabled={busy} onClick={() => void open()} className={PRIMARY_BUTTON}>
        {buttonLabel}
      </button>
    </section>
  );
}
