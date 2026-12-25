/**
 * Settings → Game Backends opens a game's Game Services in the Settings window, without opening the project.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* A DOM, installed before anything imports React. */
await vi.hoisted(async () => {
  const { builtinEnvironments } = await import('vitest/environments');

  await builtinEnvironments.jsdom.setup(globalThis, { jsdom: { url: 'http://localhost:5173/' } });
});

const readSettings = vi.hoisted(() => vi.fn());

vi.mock('~/lib/game-backend/backend-api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readProjectBackendSettings: readSettings,
}));
vi.mock('~/lib/local-project', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshLocalFolderState: async () => undefined,
}));
vi.mock('~/lib/game-backend/game-services-projects', () => ({
  readGameServicesProjects: async () => [
    { projectId: 'prj_kart', name: 'Kart', supabaseRef: null, isPlayerServicesOnly: false },
    { projectId: 'prj_away', name: null, supabaseRef: 'ref1', isPlayerServicesOnly: false },
  ],
}));

const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { default: GameBackendsTab } = await import('./GameBackendsTab');
const { backendPanelStore, openBackendPanel } = await import('~/lib/stores/game-backend-panel');

const { localProjectState } = await import('~/lib/local-project');

const PLAN = { hasPlan: true, notice: null };
const requests: string[] = [];

beforeEach(() => {
  requests.length = 0;
  localProjectState.set({ kind: 'connected', folderName: 'Games' });
  readSettings.mockReset().mockResolvedValue({ gameId: 'kart' });
  vi.stubGlobal('fetch', async (address: string) => {
    requests.push(String(address));

    return String(address).includes('/api/game-backend/projects')
      ? Response.json({ projects: [], plan: PLAN })
      : Response.json({ message: 'Connect Supabase.', reason: 'other' }, { status: 409 });
  });
});

afterEach(() => {
  cleanup();
  backendPanelStore.set(null);
  vi.unstubAllGlobals();
});

describe('Settings → Game Backends', () => {
  it("opens a game's sections in place and goes back to the list", async () => {
    render(<GameBackendsTab />);
    fireEvent.click(await screen.findByRole('button', { name: /Kart/ }));

    expect(await screen.findByRole('heading', { name: 'Kart' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Game Services sections' })).toBeTruthy();
    await waitFor(() => expect(requests).toContain('/api/projects/prj_kart/backend?gameId=kart'));
    expect(readSettings).toHaveBeenCalledWith('prj_kart');

    // Moving to another section stays in this window.
    openBackendPanel('prj_kart', 'supabase');
    expect(backendPanelStore.get()).toEqual({ projectId: 'prj_kart', section: 'supabase', place: 'settings' });

    fireEvent.click(screen.getByRole('button', { name: 'All games' }));
    expect(await screen.findByRole('button', { name: /Kart/ })).toBeTruthy();
    expect(backendPanelStore.get()).toBeNull();
  });

  it('does not open a game whose folder is on another computer', async () => {
    render(<GameBackendsTab />);

    const row = await screen.findByRole('button', { name: /not on this computer/ });
    expect((row as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks for the projects folder before it lists any game', async () => {
    localProjectState.set({ kind: 'needs-permission', folderName: 'Games' });
    render(<GameBackendsTab />);

    expect(await screen.findByRole('button', { name: 'Reconnect Games' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/Reading your projects/)).toBeNull());
    expect(screen.queryByRole('button', { name: /Kart/ })).toBeNull();
  });

  it('says so when the settings file cannot be read, and asks the server nothing', async () => {
    readSettings.mockRejectedValue(new Error('Your projects folder is not open.'));
    render(<GameBackendsTab />);
    fireEvent.click(await screen.findByRole('button', { name: /Kart/ }));

    expect(await screen.findByText('Your projects folder is not open.')).toBeTruthy();
    expect(requests.filter((address) => address.startsWith('/api/projects/'))).toEqual([]);
  });

  it('closes its panel with the window', async () => {
    const { unmount } = render(<GameBackendsTab />);
    fireEvent.click(await screen.findByRole('button', { name: /Kart/ }));
    await screen.findByRole('heading', { name: 'Kart' });
    unmount();

    expect(backendPanelStore.get()).toBeNull();
  });
});
