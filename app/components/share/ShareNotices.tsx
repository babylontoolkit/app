/** The messages of the Share dialog: what went wrong, what to check, what to know first (SPEC §4.8). */
import type { ReactNode } from 'react';
import { classNames } from '~/utils/classNames';
import type { ChecklistFinding } from '~/types/share';

interface NoticeProps {
  tone: 'error' | 'warning';
  title: string;
  children?: ReactNode;
}

/** One boxed message. Announced when it appears. */
export function Notice({ tone, title, children }: NoticeProps) {
  const isError = tone === 'error';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={classNames(
        'rounded-lg border p-3 flex flex-col items-start gap-1 text-xs text-bolt-elements-textSecondary break-words',
        isError ? 'border-red-500/40 bg-red-500/5' : 'border-yellow-500/40 bg-yellow-500/5',
      )}
    >
      <span
        className={classNames(
          'text-sm font-medium',
          isError ? 'text-red-600 dark:text-red-400' : 'text-yellow-700 dark:text-yellow-400',
        )}
      >
        {title}
      </span>
      {children}
    </div>
  );
}

export interface ShareFailure {
  title: string;
  message: string;

  /** The build log, when the build is what failed. */
  detail?: string;
}

/**
 * Why the publish failed, with the build log when there is one. It stays in the dialog until the next attempt:
 * a toast is one line and then gone, and a compiler message has to be read while fixing the code.
 */
export function FailureNotice({ title, message, detail }: ShareFailure) {
  return (
    <Notice tone="error" title={title}>
      <span>{message}</span>
      {detail && (
        <>
          {/* `whitespace-pre`: a compiler message is column-aligned, and wrapping it destroys what it points at. */}
          <pre className="w-full max-h-48 overflow-auto whitespace-pre rounded bg-bolt-elements-background-depth-3 p-2 font-mono text-[11px] leading-relaxed">
            {detail}
          </pre>
          <span>Fix it in the editor, or ask in the chat, then try again.</span>
        </>
      )}
    </Notice>
  );
}

/** What the publishing checklist found: a refusal, or warnings the user may accept. */
export function FindingsNotice({ findings }: { findings: ChecklistFinding[] }) {
  if (findings.length === 0) {
    return null;
  }

  const isBlocked = findings.some((finding) => finding.level === 'blocking');

  return (
    <Notice
      tone={isBlocked ? 'error' : 'warning'}
      title={isBlocked ? "This game can't be shared yet" : 'Before you share'}
    >
      {findings
        .filter((finding) => !isBlocked || finding.level === 'blocking')
        .map((finding) => (
          <span key={`${finding.code}:${finding.path ?? ''}`}>{finding.message}</span>
        ))}
    </Notice>
  );
}
