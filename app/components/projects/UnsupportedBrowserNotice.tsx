/**
 * The one screen a browser gets that cannot write to a folder (Safari, Firefox, phones, VS Code's built-in browser):
 * why it cannot build, what to use instead, and what still works here (SPEC §4.5.4d). Shown by the dashboard and by the gate in
 * front of every project, so a user reads the same explanation wherever they meet it.
 */
import { unsupportedBrowserCopy } from '~/lib/local-project/folder-gate';
import { ACCOUNT_PATH } from '~/components/sidebar/account-link';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './control-styles';

export interface UnsupportedBrowserNoticeProps {
  /** What the user wanted to do, as the end of "Open … to …". */
  goal: string;

  /** Adds *Go back*, for a notice that covers the page. */
  onBack?: () => void;
}

export function UnsupportedBrowserNotice({ goal, onBack }: UnsupportedBrowserNoticeProps) {
  const copy = unsupportedBrowserCopy(goal);

  return (
    <section
      className="mx-auto flex max-w-lg flex-col items-center gap-5 text-center"
      data-testid="unsupported-browser"
    >
      <div className="i-ph:browser text-4xl text-bolt-elements-textSecondary" aria-hidden="true" />
      <div>
        <h2 className="text-lg font-medium text-bolt-elements-textPrimary">{copy.title}</h2>
        <p className="mt-2 text-sm leading-relaxed text-bolt-elements-textSecondary">{copy.detail}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <a href="/gallery" className={PRIMARY_BUTTON}>
          Browse the gallery
        </a>
        <a href={ACCOUNT_PATH} onClick={onBack} className={SECONDARY_BUTTON}>
          Manage your account
        </a>
        {onBack && (
          <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
            Go back
          </button>
        )}
      </div>
    </section>
  );
}
