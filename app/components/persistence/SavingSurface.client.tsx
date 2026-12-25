/**
 * What interrupts about saving, in one place (SPEC §4.5.4b, §4.5.4d).
 *
 * The header carries the quiet state: the mark beside the project's name for the folder, the repository
 * chip for GitHub or GitLab. This carries the loud ones: the "not saved" bar, the browser's own unload
 * warning, and the two dialogs that ask which copy to keep.
 *
 * Choosing a projects folder is not here. It is a gate before the workspace opens
 * (`ProjectsFolderGate.client.tsx`), so an open project always has a folder, or a reason it lost it.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { GIT_SYNC_ENABLED } from '~/lib/git/git-sync';
import { describeFolderSave, shouldWarnBeforeUnload } from '~/lib/persistence/save-status';
import { saveToFolderAgain, useFolderSaveFacts } from '~/lib/persistence/useFolderSave';
import { SaveDivergenceDialog } from './SaveDivergenceDialog.client';
import { UnappliedTurnDialog } from './UnappliedTurnDialog.client';

/** Every saving surface that is not in the header. Mounted once, above the chat. */
export function SavingSurface() {
  return (
    <>
      {GIT_SYNC_ENABLED && <SaveDivergenceDialog />}
      <UnappliedTurnDialog />
      <NotSavedBar />
      <UnloadWarning />
    </>
  );
}

/** Read by the workbench panel, which is fixed on the page and would otherwise lie over the bar. */
const BAR_HEIGHT_VARIABLE = '--not-saved-bar-height';

/** Tell the workbench panel how much room the bar takes, for as long as the bar is on screen. */
function useReservedHeight(barRef: RefObject<HTMLElement>, isShown: boolean): void {
  useLayoutEffect(() => {
    const bar = barRef.current;
    const root = document.documentElement;

    if (!isShown || !bar) {
      return undefined;
    }

    const reserve = () => root.style.setProperty(BAR_HEIGHT_VARIABLE, `${bar.offsetHeight}px`);
    const observer = new ResizeObserver(reserve);

    reserve();
    observer.observe(bar);

    return () => {
      observer.disconnect();
      root.style.removeProperty(BAR_HEIGHT_VARIABLE);
    };
  }, [barRef, isShown]);
}

/**
 * Shown while something is not on the user's disk. It stays until the write succeeds and cannot be
 * dismissed: the folder is the only copy of the project.
 */
export function NotSavedBar() {
  const view = describeFolderSave(useFolderSaveFacts());
  const [isTryingAgain, setIsTryingAgain] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  useReservedHeight(barRef, view.status === 'failed');

  if (view.status !== 'failed') {
    return null;
  }

  const tryAgain = async () => {
    setIsTryingAgain(true);

    try {
      await saveToFolderAgain();
    } finally {
      setIsTryingAgain(false);
    }
  };

  return (
    <div ref={barRef} className="px-4 pt-3">
      <div
        role="alert"
        className="flex items-center gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-bolt-elements-textPrimary"
      >
        <div className="i-ph:warning-circle shrink-0 text-lg text-red-400" />
        <div className="flex-1 min-w-0 break-words">
          <strong>{view.label}.</strong> {view.detail}
        </div>
        {view.canRetry && (
          <button
            onClick={() => void tryAgain()}
            disabled={isTryingAgain}
            className="px-3 py-1.5 text-xs rounded-md bg-accent-500 text-white shrink-0 disabled:opacity-60"
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

/** The browser's own "you have unsaved changes" prompt, only when closing the tab would lose something. */
function UnloadWarning() {
  const isAtRisk = shouldWarnBeforeUnload(useFolderSaveFacts());

  useEffect(() => {
    if (!isAtRisk) {
      return undefined;
    }

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();

      // Older browsers read the return value; newer ones show their own wording either way.
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', onBeforeUnload);

    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isAtRisk]);

  return null;
}
