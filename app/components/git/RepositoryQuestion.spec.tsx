/**
 * @vitest-environment jsdom
 *
 * "Saved to …" (SPEC §4.8, §4.13): the question in front of a repository import and a remix.
 *
 * The projects folder is the user's own, so the project's name may already be theirs there. The answer must never read
 * as if their folder would be written to.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshLocalFolderState } from '~/lib/local-project';
import { createProjectFolder } from '~/lib/local-project/fsa-store';
import { MemoryDirectory } from '~/lib/local-project/memory-directory';
import { setLocalViewer } from '~/lib/persistence/local-owner';
import { RepositoryQuestion } from './RepositoryQuestion';

const browser = vi.hoisted(() => ({ folder: undefined as unknown, permission: 'granted' }));

vi.mock('~/lib/local-project/handles', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLocalFolderSupported: () => true,
  loadParentHandle: async () => browser.folder,
  queryFolderPermission: async () => browser.permission,
}));

let projectsFolder: MemoryDirectory;

async function showQuestion(): Promise<void> {
  await refreshLocalFolderState();
  render(
    <RepositoryQuestion
      intent="import"
      heading="Import this repository"
      projectName="Hello World"
      repositoryUrl="https://github.com/octocat/hello-world"
      note="It is free."
      confirmLabel="Import it"
      onConfirm={() => undefined}
      cancel={{ href: '/', label: 'Cancel' }}
    />,
  );
}

beforeEach(() => {
  projectsFolder = new MemoryDirectory('My Projects');
  Object.assign(browser, { folder: projectsFolder, permission: 'granted' });
  setLocalViewer({ status: 'user', id: 'owner' });
});

afterEach(cleanup);

describe('where the project will be saved', () => {
  it('a free name: that folder, and looking makes nothing', async () => {
    await showQuestion();

    expect(await screen.findByText('My Projects/hello-world')).toBeTruthy();
    expect(projectsFolder.children.size).toBe(0);
  });

  it.each([
    ['a folder', ['hello-world/notes.txt'], 'hello-world-2'],
    ['a folder in other letters', ['Hello-World/notes.txt'], 'hello-world-2'],
    ['a file', ['hello-world'], 'hello-world-2'],
    ['two folders', ['hello-world/a.txt', 'hello-world-2/b.txt'], 'hello-world-3'],
  ])('the name is taken by %s: shows the folder that is really made', async (_what, paths, expected) => {
    for (const path of paths) {
      await projectsFolder.put(path, 'my own work');
    }

    await showQuestion();
    expect(await screen.findByText(`My Projects/${expected}`)).toBeTruthy();

    const made = await createProjectFolder(projectsFolder, 'p1', 'Hello World', { isExcludedDir: () => false });
    expect(made.name).toBe(expected);
  });

  it('a folder that cannot be read yet: says a number is added when the name is taken', async () => {
    browser.permission = 'prompt';
    await projectsFolder.put('hello-world/notes.txt', 'my own work');
    await showQuestion();

    expect(screen.getByText('My Projects/hello-world. If that name is taken, a number is added.')).toBeTruthy();
  });

  it('no folder chosen yet: says the same', async () => {
    browser.folder = undefined;
    await showQuestion();

    expect(screen.getByText(/^hello-world in your projects folder.*a number is added\.$/)).toBeTruthy();
  });
});
