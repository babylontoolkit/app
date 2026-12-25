/**
 * **Connect with Supabase** opens its own window and never leaves the App Builder's page (SPEC §4.15). The window's
 * last page is played by a message on the real channel, and the App Builder's server by a fake `fetch`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* A DOM, installed before anything imports React. */
await vi.hoisted(async () => {
  const { builtinEnvironments } = await import('vitest/environments');

  await builtinEnvironments.jsdom.setup(globalThis, { jsdom: { url: 'http://localhost:5173/' } });
});

const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { CONNECT_PROBLEM_TEXTS, SupabaseConnect } = await import('./SupabaseSection');
const { SUPABASE_CONNECT_CHANNEL } = await import('~/lib/game-backend/supabase-connect-window');

const DISCONNECTED = { connected: false, accountLabel: null, oauthAvailable: true };
const CONNECTED = { connected: true, accountLabel: 'Kart Studio', oauthAvailable: true, projects: [] };
const TOKEN_LABEL = 'Paste a Supabase personal access token';

/** Says on the channel what the window's last page says. */
function sayFromWindow(message: unknown): void {
  const channel = new BroadcastChannel(SUPABASE_CONNECT_CHANNEL);
  channel.postMessage(message);
  setTimeout(() => channel.close(), 50);
}

/** Presses the button and tells whether the page itself would have followed the link. */
function pressConnect(): boolean {
  return fireEvent.click(screen.getByRole('link', { name: 'Connect with Supabase' }));
}

let openWindow: ReturnType<typeof vi.fn>;

beforeEach(() => {
  openWindow = vi.fn(() => ({}));
  vi.stubGlobal('open', openWindow);
  window.open = openWindow as unknown as typeof window.open;
  vi.stubGlobal('fetch', async () => Response.json(CONNECTED));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Connect with Supabase', () => {
  it('opens its own window and keeps the page where it is', () => {
    render(<SupabaseConnect connection={DISCONNECTED} onChange={vi.fn()} />);

    expect(pressConnect()).toBe(false);
    expect(openWindow).toHaveBeenCalledOnce();

    const address = new URL(String(openWindow.mock.calls[0][0]));
    expect(address.pathname).toBe('/api/game-backend/supabase/authorize');
    expect(address.searchParams.get('returnTo')).toBe('/api/game-backend/supabase/connected');
  });

  it('falls back to a new tab, never this one, when the browser blocks the window', () => {
    openWindow.mockReturnValue(null);
    render(<SupabaseConnect connection={DISCONNECTED} onChange={vi.fn()} />);

    expect(pressConnect()).toBe(true);
    expect(screen.getByRole('link', { name: 'Connect with Supabase' }).getAttribute('target')).toBe('_blank');
  });

  it('asks the server for the connection when the window says it is done', async () => {
    const onChange = vi.fn();
    render(<SupabaseConnect connection={DISCONNECTED} onChange={onChange} />);

    sayFromWindow('connected');

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(CONNECTED));
  });

  it.each(['denied', 'failed'] as const)('says so when the window reports %s', async (outcome) => {
    const onChange = vi.fn();
    render(<SupabaseConnect connection={DISCONNECTED} onChange={onChange} />);

    sayFromWindow(outcome);

    expect((await screen.findByRole('alert')).textContent).toBe(CONNECT_PROBLEM_TEXTS[outcome]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the button or the token box, never both', () => {
    const { rerender } = render(<SupabaseConnect connection={DISCONNECTED} onChange={vi.fn()} />);
    expect(screen.queryByLabelText(TOKEN_LABEL)).toBeNull();

    rerender(<SupabaseConnect connection={{ ...DISCONNECTED, oauthAvailable: false }} onChange={vi.fn()} />);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Connect with Supabase' })).toBeNull();
  });
});
