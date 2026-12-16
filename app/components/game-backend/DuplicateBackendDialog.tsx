/**
 * Asks which Game Backend a duplicate gets (supabase-game-backend D38, T10): *No backend yet*, or *The same
 * backend* — the same game ID, players and data, for example a test copy. Only asked for a project whose committed
 * `src/config/game-backend.json` names a Supabase project; any other project is duplicated without asking.
 *
 * `chooseDuplicateBackend` is what *Duplicate* (the dashboard) and *Remix Project* (the builder) call: it mounts the
 * dialog on its own, so a caller needs no place in its markup for it.
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Dialog, DialogButton, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { projectHasBackend, type DuplicateBackendChoice } from '~/lib/local-project/project-actions';

/** What the dialog receives. */
export interface DuplicateBackendDialogProps {
  /** The project being duplicated, named in the dialog. */
  projectName: string;

  /** Called with the chosen backend when the user presses **Duplicate**. */
  onChoose: (choice: DuplicateBackendChoice) => void;

  /** Called when the user closes the dialog without duplicating. */
  onCancel: () => void;
}

/** One choice of the dialog. */
interface BackendOption {
  choice: DuplicateBackendChoice;
  label: string;
  detail: string;
}

/** The two choices, in the order they are shown. */
const BACKEND_OPTIONS: readonly BackendOption[] = [
  {
    choice: 'none',
    label: 'No backend yet',
    detail: 'The copy starts without online services. You can set one up in it later.',
  },
  {
    choice: 'same',
    label: 'The same backend',
    detail: 'The same game ID, players and data, for example a test copy.',
  },
];

/** The radio group's name, so the two choices are one group. */
const RADIO_GROUP_NAME = 'duplicate-backend-choice';

/**
 * The dialog: *Duplicate with: ( ) No backend yet ( ) The same backend*.
 * @param props - The project's name and what to do with the answer.
 * @returns The dialog, open.
 */
export function DuplicateBackendDialog({ projectName, onChoose, onCancel }: DuplicateBackendDialogProps) {
  const [choice, setChoice] = useState<DuplicateBackendChoice>('none');

  return (
    <DialogRoot open onOpenChange={(open) => !open && onCancel()}>
      <Dialog onClose={onCancel} onBackdrop={onCancel}>
        <div className="p-6 bg-white dark:bg-gray-950 rounded-t-lg">
          <DialogTitle className="pr-8 text-gray-900 dark:text-white">Duplicate {projectName}</DialogTitle>
          <fieldset className="mt-3 space-y-2 text-sm">
            <legend className="mb-2 text-gray-600 dark:text-gray-400">
              This project has a Game Backend. Duplicate with:
            </legend>
            {BACKEND_OPTIONS.map((option) => (
              <label
                key={option.choice}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-200 px-3 py-2.5 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-900"
              >
                <input
                  type="radio"
                  name={RADIO_GROUP_NAME}
                  value={option.choice}
                  checked={choice === option.choice}
                  onChange={() => setChoice(option.choice)}
                  className="mt-1 accent-accent-500"
                />
                <span>
                  <span className="block font-medium text-gray-900 dark:text-white">{option.label}</span>
                  <span className="block text-xs text-gray-600 dark:text-gray-400">{option.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className="flex justify-end gap-3 px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-100 dark:border-gray-800 rounded-b-lg">
          <DialogButton type="secondary" onClick={onCancel}>
            Cancel
          </DialogButton>
          <DialogButton type="primary" onClick={() => onChoose(choice)}>
            Duplicate
          </DialogButton>
        </div>
      </Dialog>
    </DialogRoot>
  );
}

/**
 * Shows the dialog on its own, outside the caller's markup, and removes it when answered.
 * @param projectName - The project being duplicated.
 * @returns The chosen backend, or `null` when the user cancelled.
 */
export function askDuplicateBackend(projectName: string): Promise<DuplicateBackendChoice | null> {
  return new Promise((resolve) => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const root = createRoot(container);

    const finish = (answer: DuplicateBackendChoice | null): void => {
      root.unmount();
      container.remove();
      resolve(answer);
    };

    root.render(
      <DuplicateBackendDialog
        projectName={projectName}
        onChoose={(choice) => finish(choice)}
        onCancel={() => finish(null)}
      />,
    );
  });
}

/**
 * Which backend a duplicate of this project gets: asked only when its settings file names a Supabase project.
 * @param folderName - The project's folder.
 * @param projectName - The project's name, for the dialog.
 * @returns The choice — `none` without asking for a project with no backend — or `null` when the user cancelled.
 */
export async function chooseDuplicateBackend(
  folderName: string,
  projectName: string,
): Promise<DuplicateBackendChoice | null> {
  if (!(await projectHasBackend(folderName))) {
    return 'none';
  }

  return askDuplicateBackend(projectName);
}
