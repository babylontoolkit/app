/**
 * The Share entry point (SPEC §4.8) — a header button that opens the Share dialog, which posts the game to our
 * Gallery and gives it a public link. The toolbar shows it only when the server has sharing on (D1, D3).
 *
 * Kept as its own component (button + dialog state) so `HeaderActionButtons` stays a thin layout. The dialog is
 * mounted per opening, so it reads the project's game fresh each time: the answer can change in another tab.
 */
import { useState } from 'react';
import { useStore } from '@nanostores/react';
import { description as descriptionStore, projectId as projectIdStore } from '~/lib/persistence';
import { TOOLBAR_BUTTON } from '~/components/header/toolbar-button';
import { ShareDialog } from './ShareDialog';

interface ShareButtonProps {
  /**
   * Set while the preview is still booting. The button RENDERS anyway — see the toolbar note in
   * `HeaderActionButtons`: a right-aligned row whose members pop in shoves everything left, and a user
   * is better served seeing that sharing exists (and why it is not ready) than watching it appear.
   */
  disabled?: boolean;
}

export function ShareButton({ disabled }: ShareButtonProps = {}) {
  const [isOpen, setIsOpen] = useState(false);
  const activeProjectId = useStore(projectIdStore);
  const projectName = useStore(descriptionStore);

  // No project yet → nothing to share. The button simply does not render (§4.8: sharing is per-project).
  if (!activeProjectId) {
    return null;
  }

  return (
    <>
      {/*
       * The same style as every other toolbar action (`header/toolbar-button.ts`). It was accent-filled
       * as the row's "primary"; the owner's call is that a row of buttons wearing four different looks
       * reads as mess before it reads as hierarchy. The only element allowed to differ is the git chip,
       * because it carries STATE rather than an action.
       */}
      <button
        onClick={() => setIsOpen(true)}
        disabled={disabled}
        className={TOOLBAR_BUTTON}
        title={disabled ? 'Available once your game has built' : 'Post your game to our Gallery and get a link'}
      >
        <div className="i-ph:share-network" />
        <span>Share</span>
      </button>
      {isOpen && (
        <ShareDialog
          key={activeProjectId}
          projectId={activeProjectId}
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          defaultTitle={projectName ?? undefined}
        />
      )}
    </>
  );
}
