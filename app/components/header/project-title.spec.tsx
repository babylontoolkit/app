// @vitest-environment jsdom
/**
 * The header names the project from its FOLDER, and never goes blank without saying why (SPEC §4.5.4d).
 *
 * The title once vanished on every failure, because "not loaded yet" and "could not be loaded" both rendered
 * nothing (owner report 2026-08-09: *"What happened to the Project Title name on the top header bar?"*). The
 * states are asserted separately here because the bug was precisely that two of them were one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { atom } from 'nanostores';

const seams = vi.hoisted(() => ({
  renameProject: vi.fn(),
  refreshProjectLibrary: vi.fn(async () => undefined),
  toastError: vi.fn(),
}));

/*
 * `~/lib/persistence` starts the sandbox on import, so it is stubbed. The atoms are created INSIDE the
 * factories: `vi.mock` is hoisted above every import.
 */
vi.mock('~/lib/persistence', () => ({ projectId: atom<string | undefined>('prj_test') }));
vi.mock('~/lib/local-project', () => ({
  localProjectState: atom<unknown>({ kind: 'unknown' }),
  projectFacts: atom<unknown>(undefined),
  refreshProjectFacts: async () => undefined,
  writeProjectAgain: async () => undefined,
}));
vi.mock('~/lib/local-project/project-library', () => ({ refreshProjectLibrary: seams.refreshProjectLibrary }));
vi.mock('~/lib/persistence/projects', () => ({ renameProject: seams.renameProject, MAX_PROJECT_NAME_LENGTH: 120 }));
vi.mock('~/lib/persistence/chat-folder', () => ({
  chatSaveState: atom<unknown>({ status: 'idle' }),
  flushChatSaves: async () => undefined,
}));
vi.mock('react-toastify', () => ({ toast: { error: seams.toastError } }));

import { ProjectTitle } from './ProjectTitle.client';
import { localProjectState, projectFacts } from '~/lib/local-project';
import { chatSaveState } from '~/lib/persistence/chat-folder';

const FACTS = {
  version: 1 as const,
  projectId: 'prj_test',
  name: 'Mario Kart Racer Clone',
  templateId: 'gm_racing_v1',
  createdAt: '2026-12-12T10:00:00.000Z',
};

const OPEN_FOLDER = {
  kind: 'connected' as const,
  folderName: 'My Projects',
  project: { dirName: 'mario-kart', pending: 0 },
};

beforeEach(() => {
  vi.clearAllMocks();
  seams.renameProject.mockResolvedValue(FACTS);
  projectFacts.set(FACTS);
  localProjectState.set(OPEN_FOLDER);
  chatSaveState.set({ status: 'saved' });
});

afterEach(cleanup);

const renameButton = () => screen.queryByRole('button', { name: 'Rename project' });

describe('the name comes from the folder', () => {
  it('shows the name and the rename control', () => {
    render(<ProjectTitle />);

    expect(screen.getByText('Mario Kart Racer Clone')).toBeTruthy();
    expect(screen.queryByText(/unavailable|not open/i)).toBeNull();
    expect(renameButton()).not.toBeNull();
  });

  /* A label flashed on every open would be worse than a brief gap, and this state always resolves. */
  it.each([
    ['the folder is still being looked for', { kind: 'unknown' as const }],
    ['the folder is open and the project is still loading', { kind: 'connected' as const, folderName: 'My Projects' }],
  ])('shows nothing while %s', (_case, folder) => {
    projectFacts.set(undefined);
    localProjectState.set(folder);

    const { container } = render(<ProjectTitle />);

    expect(container.textContent).toBe('');
  });

  it('never shows the name of another project', () => {
    projectFacts.set({ ...FACTS, projectId: 'prj_before' });

    render(<ProjectTitle />);

    expect(screen.queryByText('Mario Kart Racer Clone')).toBeNull();
  });
});

describe('a project with no readable name says why', () => {
  it.each([
    ['the details could not be read', OPEN_FOLDER, /project unavailable/i],
    ['the folder is not open', { kind: 'needs-permission' as const, folderName: 'My Projects' }, /folder not open/i],
  ])('when %s', (_case, folder, label) => {
    projectFacts.set(undefined);
    localProjectState.set(folder);

    render(<ProjectTitle />);

    expect(screen.getByText(label)).toBeTruthy();

    // Renaming writes to the folder that could not be read, so the control could only ever fail.
    expect(renameButton()).toBeNull();
  });
});

describe('renaming', () => {
  async function renameTo(name: string) {
    render(<ProjectTitle />);
    fireEvent.click(renameButton()!);
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(screen.queryByLabelText('Project name')).toBeNull());
  }

  it('writes the new name to the folder and refreshes the list of projects', async () => {
    await renameTo('  Cart Racer  ');

    expect(seams.renameProject).toHaveBeenCalledTimes(1);
    expect(seams.renameProject).toHaveBeenCalledWith('prj_test', 'Cart Racer');
    await waitFor(() => expect(seams.refreshProjectLibrary).toHaveBeenCalled());
  });

  it.each([
    ['an empty name', '   '],
    ['the same name', 'Mario Kart Racer Clone'],
  ])('writes nothing for %s', async (_case, name) => {
    await renameTo(name);

    expect(seams.renameProject).not.toHaveBeenCalled();
  });

  it('puts the old name back and says why when the folder refuses', async () => {
    seams.renameProject.mockRejectedValue(new Error('Your projects folder is not open.'));

    await renameTo('Cart Racer');

    await waitFor(() => expect(seams.toastError).toHaveBeenCalledWith('Your projects folder is not open.'));
    expect(screen.getByText('Mario Kart Racer Clone')).toBeTruthy();
  });
});

describe('the saved mark', () => {
  it('says the project is on the disk', () => {
    render(<ProjectTitle />);

    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Saved');
  });

  it('says so when a conversation could not be written', () => {
    chatSaveState.set({ status: 'failed', message: 'The disk is full.', retrying: true });

    render(<ProjectTitle />);

    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Not saved');
  });
});
