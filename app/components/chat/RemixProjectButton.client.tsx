/**
 * "Remix Project" — copy the open game into a project of its own and open it (SPEC §4.8).
 *
 * The same action as *Duplicate* on the dashboard: the project is a folder on this computer, so the copy
 * is made there. It is a hook, so whatever offers it in the builder runs one and the same action.
 */
import { useState } from 'react';
import { toast } from 'react-toastify';
import { localProjectState } from '~/lib/local-project';
import { goToBuilder, prepareToOpenProject } from '~/lib/local-project/open-project';
import { duplicateProject } from '~/lib/local-project/project-actions';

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
      const copy = await duplicateProject(openProject.dirName);

      if (copy.status !== 'done') {
        toast.error(copy.message);
        return;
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
