/**
 * A sign-in for a game in the App Builder's preview: what the server answers on the way out and on the way back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loader as returnLoader } from '~/routes/players.sign-in.preview';
import { setPlayerServicesGameStore, type PlayerServicesGameStore } from './games';
import { clearGameAccessCache, setOwnerAccessDeciderForTests } from './owner-gate';
import { finishDiscordReturn, setSignedInDeveloperReaderForTests, startSignIn } from './sign-in';

const kit = vi.hoisted(() => ({ beginSignIn: vi.fn(), readSignInAtDiscord: vi.fn() }));

vi.mock('./store', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...kit }));

const APP = 'https://app.example.test';
const GAME_KEY = 'cwx-previewsignintest001';
const OWNER = '11111111-1111-4111-8111-111111111111';
const CHALLENGE = 'c'.repeat(43);
const STATE = 's'.repeat(22);
const NOW = 1_800_000_000_000;
const RETURN_PAGE = `${APP}/players/sign-in/preview?game=${GAME_KEY}&page=%2Fmenu%2Fmode%3Ftab%3D2`;
const context = {
  cloudflare: {
    env: {
      APP_URL: APP,
      SUPABASE_URL: 'https://store.example.test',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
      PLAYER_SERVICES_DISCORD_CLIENT_ID: '100000000000000001',
      PLAYER_SERVICES_DISCORD_CLIENT_SECRET: 'secret',
    },
  },
};

/** Opens the sign-in page as a game does. */
function open(returnTo: string, more: Record<string, string> = {}): Promise<Response> {
  const query = new URLSearchParams({ game: GAME_KEY, return: returnTo, challenge: CHALLENGE, state: STATE, ...more });

  return startSignIn(new Request(`${APP}/players/sign-in?${query}`), context, NOW);
}

/** The address the opening page goes on to. */
async function nextAddressOf(response: Response): Promise<string> {
  const target = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(await response.text())?.[1] ?? '';

  return new URL(target.replace(/&amp;/g, '&'), APP).toString();
}

let getByKey: ReturnType<typeof vi.fn>;

beforeEach(() => {
  getByKey = vi.fn(async () => ({
    gameKey: GAME_KEY,
    ownerId: OWNER,
    returnAddresses: ['https://play.example.com'],
    storeReadyAt: '2026-12-23T00:00:00Z',
  }));
  setPlayerServicesGameStore({ getByKey, update: vi.fn() } as unknown as PlayerServicesGameStore);
  setSignedInDeveloperReaderForTests(async () => OWNER);
  setOwnerAccessDeciderForTests((async () => 'open') as never);
  kit.beginSignIn.mockReset().mockResolvedValue({ ok: true, data: null });
  kit.readSignInAtDiscord.mockReset();
});

afterEach(() => {
  setPlayerServicesGameStore(undefined);
  setSignedInDeveloperReaderForTests(undefined);
  setOwnerAccessDeciderForTests(undefined);
  clearGameAccessCache();
});

describe('starting a sign-in in the preview', () => {
  it('answers the opening page at once, before anything is looked up, and that page goes on by itself', async () => {
    const first = await open(`${APP}/menu/mode?tab=2`);

    expect(first.status).toBe(200);
    expect(first.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(first.headers.get('content-security-policy')).not.toContain('script-src');
    expect(getByKey).not.toHaveBeenCalled();

    const second = await startSignIn(new Request(await nextAddressOf(first)), context, NOW);

    expect(second.status).toBe(302);
    expect(new URL(second.headers.get('location') ?? '').pathname).toBe('/oauth2/authorize');
  });

  it('comes back to the return page, never to the page of ours the game took for its own', async () => {
    await open(`${APP}/menu/mode?tab=2`, { opened: '1' });

    expect(kit.beginSignIn).toHaveBeenCalledTimes(1);
    expect(kit.beginSignIn.mock.calls[0][1]).toMatchObject({ returnTo: RETURN_PAGE, clientState: STATE });
  });

  it("is still only for the game's own developer", async () => {
    setSignedInDeveloperReaderForTests(async () => null);

    const refused = await open(`${APP}/menu`, { opened: '1' });

    expect(refused.status).toBe(400);
    expect(kit.beginSignIn).not.toHaveBeenCalled();
  });

  it('writes nothing from the address into the opening page unescaped', async () => {
    const page = await (await open(`${APP}/"><script>alert(1)</script>`, { extra: '"><b>' })).text();

    expect(page).not.toContain('<script');
    expect(page).not.toContain('<b>');
  });

  it('CONTROL: a published game goes straight to Discord and back to its own page', async () => {
    const response = await open('https://play.example.com/kart?level=2');

    expect(response.status).toBe(302);
    expect(kit.beginSignIn.mock.calls[0][1]).toMatchObject({ returnTo: 'https://play.example.com/kart?level=2' });
  });
});

describe('coming back', () => {
  it('a player who cancelled at Discord lands on the return page with the reason', async () => {
    kit.readSignInAtDiscord.mockResolvedValue({ ok: true, data: { returnTo: RETURN_PAGE, clientState: STATE } });

    const request = new Request(`${APP}/players/sign-in/callback?error=access_denied&state=${'i'.repeat(43)}`);
    const response = await finishDiscordReturn(request, context, NOW);

    expect(response.headers.get('location')).toBe(`${RETURN_PAGE}&cwx_error=cancelled&cwx_state=${STATE}`);
  });

  it('the return page runs only its own script, is never framed or cached, and is not isolated', async () => {
    const first = returnLoader();
    const second = returnLoader();
    const policy = first.headers.get('content-security-policy') ?? '';
    const nonce = /script-src 'nonce-([^']+)'/.exec(policy)?.[1];

    expect(nonce).toBeTruthy();
    expect(await first.text()).toContain(`<script nonce="${nonce}">`);
    expect(second.headers.get('content-security-policy')).not.toBe(policy);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(first.headers.get('set-cookie')).toBeNull();
  });
});
