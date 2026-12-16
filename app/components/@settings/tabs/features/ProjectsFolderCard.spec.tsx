// @vitest-environment jsdom
/**
 * Settings → Features → Projects folder: a pick always ends in something the user can see.
 *
 * Reported 2026-12-15: "After you select a Project folder... it does not show that the folder is chosen." When the
 * picker hands back a folder the card shows its name at once (checked live). When it ends WITHOUT one — a cancel, a
 * folder Chrome refuses (a home or system folder itself), a declined edit-files prompt, which a page cannot tell
 * apart — the card used to stay exactly as it was, which reads as "it ignored my folder". These pin both outcomes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const chooseProjectsFolder = vi.fn<() => Promise<boolean>>();

vi.mock('~/lib/local-project', async () => {
  const status = await vi.importActual<typeof import('~/lib/local-project/status')>('~/lib/local-project/status');

  return {
    chooseProjectsFolder: () => chooseProjectsFolder(),
    reconnectProjectsFolder: vi.fn(),
    disconnectProjectsFolder: vi.fn(),
    describeLocalProject: status.describeLocalProject,
    localProjectState: status.localProjectState,
  };
});
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { localProjectState } = await import('~/lib/local-project/status');
const { NOT_CHOSEN_TEXT, ProjectsFolderCard } = await import('./ProjectsFolderCard');
const { pickParentFolder } = await import('~/lib/local-project/handles');

afterEach(() => {
  cleanup();
  chooseProjectsFolder.mockReset();
  localProjectState.set({ kind: 'unknown' });
  vi.unstubAllGlobals();
});

/** Renders the card with no folder chosen and presses its one button. */
async function pressChoose(): Promise<void> {
  localProjectState.set({ kind: 'unset' });
  render(<ProjectsFolderCard />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose a folder…' }));
  await vi.waitFor(() => expect(chooseProjectsFolder).toHaveBeenCalledTimes(1));
}

describe('the Projects folder card', () => {
  it('CONTROL — before any pick it says nothing about a pick', () => {
    localProjectState.set({ kind: 'unset' });
    render(<ProjectsFolderCard />);

    expect(screen.queryByText(NOT_CHOSEN_TEXT)).toBeNull();
  });

  it('a pick that ends without a folder says so', async () => {
    chooseProjectsFolder.mockResolvedValue(false);
    await pressChoose();

    expect(await screen.findByText(NOT_CHOSEN_TEXT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose a folder…' })).toBeTruthy();
  });

  it('a chosen folder is shown by name, with no notice', async () => {
    chooseProjectsFolder.mockImplementation(async () => {
      localProjectState.set({ kind: 'connected', folderName: 'Games' });
      return true;
    });
    await pressChoose();

    expect(await screen.findByText('Games')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change folder…' })).toBeTruthy();
    expect(screen.queryByText(NOT_CHOSEN_TEXT)).toBeNull();
  });

  it('the notice goes once a later pick chooses a folder', async () => {
    chooseProjectsFolder.mockResolvedValueOnce(false);
    await pressChoose();
    await screen.findByText(NOT_CHOSEN_TEXT);

    chooseProjectsFolder.mockImplementationOnce(async () => {
      localProjectState.set({ kind: 'connected', folderName: 'Games' });
      return true;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a folder…' }));

    expect(await screen.findByText('Games')).toBeTruthy();
    expect(screen.queryByText(NOT_CHOSEN_TEXT)).toBeNull();
  });
});

describe('the folder picker', () => {
  it('asks to edit files and opens in Documents', async () => {
    const picker = vi.fn().mockResolvedValue({ name: 'Games' });
    vi.stubGlobal('showDirectoryPicker', picker);

    expect(await pickParentFolder()).toEqual({ name: 'Games' });
    expect(picker).toHaveBeenCalledWith({ mode: 'readwrite', id: 'btk-projects', startIn: 'documents' });
  });

  it('a picker that ends without a folder gives nothing back; any other failure is thrown', async () => {
    const abort = Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' });
    vi.stubGlobal('showDirectoryPicker', vi.fn().mockRejectedValue(abort));

    expect(await pickParentFolder()).toBeUndefined();

    vi.stubGlobal('showDirectoryPicker', vi.fn().mockRejectedValue(new Error('broken')));

    await expect(pickParentFolder()).rejects.toThrow('broken');
  });
});
