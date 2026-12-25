/** The page the **Connect with Supabase** window ends on, and the callback that sends the window there (SPEC §4.15). */
import { describe, expect, it, vi } from 'vitest';

vi.mock('~/lib/.server/supabase/auth', () => ({ requireVerifiedUser: vi.fn(async () => ({ id: 'developer' })) }));

const { loader: connectedLoader } = await import('~/routes/api.game-backend.supabase.connected');
const { loader: callbackLoader } = await import('~/routes/api.game-backend.supabase.callback');
const { writeOAuthPending } = await import('./supabase-access');
const { SUPABASE_CONNECTED_PATH } = await import('~/lib/game-backend/supabase-connect-window');

const ORIGIN = 'http://localhost:7773';
const CONTEXT = {
  cloudflare: { env: { GAME_BACKEND_ACCESS_COOKIE_KEY: Buffer.alloc(32, 7).toString('base64') } },
};

/** Runs a loader for an address. */
function argumentsFor(path: string, cookie = ''): Parameters<typeof callbackLoader>[0] {
  const request = new Request(`${ORIGIN}${path}`, { headers: { Cookie: cookie } });

  return { request, context: CONTEXT, params: {} } as unknown as Parameters<typeof callbackLoader>[0];
}

/** The message the page's script sends. */
async function messageOf(path: string): Promise<string | undefined> {
  const response = await connectedLoader(argumentsFor(path));
  const html = await response.text();

  return html.match(/postMessage\("([^"]*)"\)/)?.[1];
}

describe('the page the window ends on', () => {
  it.each([
    ['', 'connected'],
    ['?supabaseAccess=denied', 'denied'],
    ['?supabaseAccess=failed', 'failed'],
    ['?supabaseAccess=%3Cscript%3E', 'failed'],
  ])('reports %s as %s', async (query, outcome) => {
    expect(await messageOf(`${SUPABASE_CONNECTED_PATH}${query}`)).toBe(outcome);
  });

  it('allows its own script by nonce and closes the window', async () => {
    const response = await connectedLoader(argumentsFor(SUPABASE_CONNECTED_PATH));
    const html = await response.text();
    const nonce = html.match(/<script nonce="([^"]+)">/)?.[1];

    expect(nonce).toBeTruthy();
    expect(response.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}'`);
    expect(html).toContain('window.close()');
  });
});

describe('the callback', () => {
  it('ends the window on that page when the developer cancels', async () => {
    const pending = await writeOAuthPending(
      { verifier: 'verifier', state: 'state', returnTo: SUPABASE_CONNECTED_PATH },
      CONTEXT,
    );
    const response = (await callbackLoader(
      argumentsFor('/api/game-backend/supabase/callback?error=access_denied&state=state', pending.split(';')[0]),
    )) as Response;

    expect(response.headers.get('Location')).toBe(`${SUPABASE_CONNECTED_PATH}?supabaseAccess=denied`);
  });

  it('never opens the App Builder in the window when the state is lost', async () => {
    const response = (await callbackLoader(
      argumentsFor('/api/game-backend/supabase/callback?code=code&state=state'),
    )) as Response;

    expect(response.headers.get('Location')).toBe(`${SUPABASE_CONNECTED_PATH}?supabaseAccess=failed`);
  });
});
