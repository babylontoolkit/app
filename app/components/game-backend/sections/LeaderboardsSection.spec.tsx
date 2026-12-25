/**
 * What the Leaderboards section says and does about the top 10 of a simple board (SPEC §4.15): archiving one deletes
 * its scores, so it asks first, and its form offers no running total. The two board homes are played by a fake `fetch`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/* A DOM, installed before anything imports React. */
await vi.hoisted(async () => {
  const { builtinEnvironments } = await import('vitest/environments');

  await builtinEnvironments.jsdom.setup(globalThis, { jsdom: { url: 'http://localhost:5173/' } });
});

vi.mock('~/lib/game-backend/simple-board-sync', async () => {
  const { atom } = await import('nanostores');

  return {
    simpleBoardSyncStore: atom(null),
    recordPanelBoardInFile: vi.fn(async () => undefined),
    removePanelBoardFromFile: vi.fn(async () => undefined),
  };
});

const { cleanup, fireEvent, render, screen, waitFor, within } = await import('@testing-library/react');
const { CUSTOM_BOARDS_NEED_BACKEND_TEXT, LeaderboardsSection, SIMPLE_BOARD_LIMIT_TEXT } = await import(
  './LeaderboardsSection'
);
const { EMPTY_BACKEND_SETTINGS } = await import('~/lib/game-backend/project-settings');

type SectionProps = Parameters<typeof LeaderboardsSection>[0];

/** Every body the panel posted. */
let sentBodies: Record<string, unknown>[] = [];

/** Shows the section of a project whose homes both hold one board, `arcade` (simple) and `ranked` (custom). */
async function showSection(simpleKeep = 'best') {
  const boardOf = (boardId: string, keep: string) => ({
    boardId,
    name: boardId,
    sortOrder: 'high',
    scoreFormat: 'number',
    keep,
    minimumScore: null,
    maximumScore: null,
    reset: 'never',
    kind: 'casual',
    visibility: 'shown',
    season: 1,
    entries: 0,
  });

  sentBodies = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const isSimple = String(input).includes('player-services');
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const board = isSimple ? boardOf('arcade', simpleKeep) : boardOf('ranked', 'total');
    sentBodies.push(body);

    if (body.action === 'import') {
      const sent = body.boards as { boardId: string }[];

      return Response.json({ created: sent.map((sentBoard) => sentBoard.boardId), skipped: [] });
    }

    return Response.json(body.action === 'visibility' ? board : { boards: [board], scoreKeyCreatedAt: null });
  });

  const status = {
    projectId: 'p1',
    settings: { ...EMPTY_BACKEND_SETTINGS, gameId: 'kart' },
    supabase: { ref: 'ref', name: 'Kart', url: 'https://ref.supabase.co' },
    playerServices: { isConfigured: true, access: 'open' },
  } as unknown as SectionProps['status'];

  render(<LeaderboardsSection {...({ projectId: 'p1', status } as SectionProps)} />);
  await screen.findByRole('button', { name: 'Archive arcade' });
  await screen.findByRole('button', { name: 'Archive ranked' });
}

/** The boards an archive was sent for. */
const archivedBoards = () =>
  sentBodies.filter((body) => body.visibility === 'archived').map((body) => String(body.boardId));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the top 10 of a simple board', () => {
  it('is said beside the list, with what needs a Game Backend', async () => {
    await showSection();

    expect(SIMPLE_BOARD_LIMIT_TEXT).toBe('5 at most, top 10 each');
    expect(screen.getByText(SIMPLE_BOARD_LIMIT_TEXT)).toBeTruthy();
    expect(CUSTOM_BOARDS_NEED_BACKEND_TEXT).toContain('more than the top 10 scores need a Game Backend');
  });

  it('asks before archiving, because that deletes the scores; a custom board is archived at once', async () => {
    await showSection();

    fireEvent.click(screen.getByRole('button', { name: 'Archive arcade' }));
    expect(archivedBoards()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive arcade' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive arcade and delete its scores' }));
    await waitFor(() => expect(archivedBoards()).toEqual(['arcade']));

    fireEvent.click(await screen.findByRole('button', { name: 'Archive ranked' }));
    await waitFor(() => expect(archivedBoards()).toEqual(['arcade', 'ranked']));
  });

  it('offers no running total on a simple board, even on an older one that has it', async () => {
    await showSection('total');

    fireEvent.click(screen.getByRole('button', { name: 'Edit arcade' }));

    const simpleForm = within(screen.getByRole('form', { name: 'Edit arcade' }));
    const simpleKeep = simpleForm.getByLabelText('Each player keeps') as unknown as HTMLSelectElement;
    expect([...simpleKeep.options].map((option) => option.value)).toEqual(['best', 'latest']);
    expect(simpleKeep.value).toBe('best');

    fireEvent.click(screen.getByRole('button', { name: 'Edit ranked' }));

    const customForm = within(screen.getByRole('form', { name: 'Edit ranked' }));
    const customKeep = customForm.getByLabelText('Each player keeps') as unknown as HTMLSelectElement;
    expect(customKeep.value).toBe('total');
  });
});

describe('importing custom boards from a file', () => {
  /** Chooses a file with the one Import boards input there is: simple boards have none. */
  const chooseFile = (text: string) => {
    // jsdom's File has no text() of its own.
    const file = Object.assign(new File([text], 'boards.json'), { text: async () => text });

    fireEvent.change(screen.getByLabelText('Boards file'), { target: { files: [file] } });
  };

  /** The imports sent. */
  const imports = () => sentBodies.filter((body) => body.action === 'import');

  it('shows what the file holds first, then creates only the new boards', async () => {
    await showSection();
    chooseFile(
      JSON.stringify([
        { boardId: 'lap', name: 'Fastest lap', sortOrder: 'low', scoreFormat: 'time', minimumScore: 10000 },
        { boardId: 'ranked', name: 'Ranked' },
        { boardId: 'arcade', name: 'Arcade' },
        { boardId: 'typo', name: 'Typo', sortorder: 'low' },
      ]),
    );

    const card = within(await screen.findByRole('region', { name: 'Import boards.json' }));
    expect(card.getByText('Already in this game: 1 board. Nothing about them or their scores changes.')).toBeTruthy();
    expect(card.getByRole('alert').textContent).toContain('2 boards cannot be created');
    expect(card.getByText('from 0:10.000')).toBeTruthy();
    expect(imports()).toEqual([]);

    fireEvent.click(card.getByRole('button', { name: 'Create 1 board' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Import boards.json' })).toBeNull());

    expect(imports()).toHaveLength(1);
    expect(imports()[0].boards).toEqual([expect.objectContaining({ boardId: 'lap', keep: 'best', kind: 'casual' })]);
  });

  it('says when a file is no boards file, and creates nothing', async () => {
    await showSection();
    chooseFile('# Game Backend boards');

    const card = within(await screen.findByRole('region', { name: 'Import boards.json' }));
    expect(card.getByRole('alert').textContent).toContain('This is not a boards file');
    expect(card.queryByRole('button', { name: /Create/ })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'Import boards.json' })).toBeNull();
    expect(imports()).toEqual([]);
  });
});
