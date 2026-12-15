// @vitest-environment jsdom
/**
 * The Share dialog when the game went online but the project's folder could not write down which game it is.
 *
 * It fails silently without this panel: the publish succeeded, so everything looks right, and the next one
 * makes a second game at another address.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PublishedGameCard } from '~/types/published-game';
import type { ShareOutcome } from './useShareGame';

const mocks = vi.hoisted(() => ({
  publish: vi.fn<() => Promise<ShareOutcome>>(),
  loadProjectGame: vi.fn(),
  rememberProjectGame: vi.fn<() => Promise<void>>(),
}));

vi.mock('./useShareGame', () => ({
  useShareGame: () => ({ isPublishing: false, publish: mocks.publish }),
  readProjectRemixRepository: () => undefined,
}));
vi.mock('./project-game', () => ({
  loadProjectGame: mocks.loadProjectGame,
  rememberProjectGame: mocks.rememberProjectGame,
}));

import { ShareDialog } from './ShareDialog';

const GAME: PublishedGameCard = {
  shareId: 'kart',
  title: 'Kart Racer',
  soloLaunch: false,
  galleryStatus: 'none',
  buildBytes: 10,
  publishedAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  url: 'https://kart.codewrx.games',
};

const PROBLEM = 'Your projects folder is not open.';
const PANEL_TITLE = 'Your project does not remember this game yet';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.loadProjectGame.mockResolvedValue({
    projectName: 'Kart Racer',
    link: { kind: 'none' },
    games: [],
    maxBuildMb: 100,
  });
});

afterEach(cleanup);

async function publish(outcome: ShareOutcome): Promise<void> {
  mocks.publish.mockResolvedValue(outcome);
  render(<ShareDialog projectId="project-1" isOpen onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Share' }));
  await screen.findByText('Your game is shared');
}

it('says the folder could not be written, and keeps saying it until saving again works', async () => {
  await publish({ status: 'published', game: GAME, linkProblem: PROBLEM });

  expect(screen.getByText(PANEL_TITLE)).toBeTruthy();
  expect(screen.getByText(/would make a second game with another link/).textContent).toContain(PROBLEM);

  mocks.rememberProjectGame.mockRejectedValueOnce(new Error('The disk is full.'));
  fireEvent.click(screen.getByRole('button', { name: 'Save it again' }));
  await screen.findByText(/The disk is full\./);
  expect(screen.getByText(PANEL_TITLE)).toBeTruthy();

  mocks.rememberProjectGame.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Save it again' }));
  await waitFor(() => expect(screen.queryByText(PANEL_TITLE)).toBeNull());
  expect(mocks.rememberProjectGame).toHaveBeenLastCalledWith('project-1', 'kart');

  // Still online: the panel was about the folder, never about the game.
  expect(screen.getByText('Your game is shared')).toBeTruthy();
});

it('shows no panel when the folder was written', async () => {
  await publish({ status: 'published', game: GAME });

  expect(screen.queryByText(PANEL_TITLE)).toBeNull();
});
