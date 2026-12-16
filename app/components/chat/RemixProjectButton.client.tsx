/**
 * "Remix Project" — copy the open game into a project of its own and open it (SPEC §4.8).
 *
 * The same action as *Duplicate* on the dashboard: the project is a folder on this computer, so the copy
 * is made there. It is a hook, so whatever offers it in the builder runs one and the same action. A project with a
 * Game Backend first asks which backend the copy gets (`chooseDuplicateBackend`, supabase-game-backend T10).
 */
import { useState } from 'react';
import { toast } from 'react-toastify';
import { localProjectState } from '~/lib/local-project';
import { goToBuilder, prepareToOpenProject } from '~/lib/local-project/open-project';
import { BACKEND_LINK_FAILED_MESSAGE, duplicateProject } from '~/lib/local-project/project-actions';
import { chooseDuplicateBackend } from '~/components/game-backend/DuplicateBackendDialog';

/**
 * Copy the open project.
 * @returns `remix`, which does nothing while a copy is being made, and `busy`.
 */
export function useRemixProject(): { remix: () => Promise<void>; busy: boolean } {
  const [busy, setBusy] = useState(false);

  const remix = async (): Promise<void> => {
    const folder = localProjectState.get();
    const openProject = folder.kind === 'connected' ? folder.project : undefined;

    if (busy) {
      return;
    }

    if (!openProject) {
      toast.error('This project is not open in your projects folder, so it cannot be copied.');
      return;
    }

    setBusy(true);

    try {
      const backendChoice = await chooseDuplicateBackend(openProject.dirName, openProject.dirName);

      if (!backendChoice) {
        return;
      }

      const copy = await duplicateProject(openProject.dirName, backendChoice);

      if (copy.status !== 'done') {
        toast.error(copy.message);
        return;
      }

      if (copy.backendLinkFailed) {
        toast.warning(BACKEND_LINK_FAILED_MESSAGE);
      }

      const opened = await prepareToOpenProject(copy.folderName, 'latest');

      if (opened.status === 'done') {
        goToBuilder(opened.path);
      } else {
        toast.error(`The copy "${copy.name}" was made, but it could not be opened: ${opened.message}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return { remix, busy };
}
