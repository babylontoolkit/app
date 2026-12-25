/**
 * A player's sign-in comes back into the preview (`sign-in-return.ts`): the addresses, and the hand-over between the
 * return page and the App Builder tab that has the game open.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  listenForSignInReturns,
  previewSignInAddress,
  SIGN_IN_ARRIVED,
  SIGN_IN_RETURN_CHANNEL,
  SIGN_IN_TAKEN,
  signInReturnAddress,
  type OpenPreview,
} from './sign-in-return';

const APP = 'http://localhost:7773';
const BASE = `${APP}/__virtual__/pod1/5173`;
const GAME_KEY = 'cwx-previewsignintest001';
const FIELDS = { cwx_code: 'the-code', cwx_state: 'the-state' };

const cleanups: Array<() => void> = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

/** A tab with a preview, and a return page on the other end of the channel. */
function openTab(preview: OpenPreview, hasFrame = true) {
  const shown = vi.fn(() => hasFrame);
  const page = new BroadcastChannel(SIGN_IN_RETURN_CHANNEL);
  const answers: unknown[] = [];

  page.onmessage = ({ data }) => answers.push(data);
  cleanups.push(
    listenForSignInReturns(() => preview, shown),
    () => page.close(),
  );

  const arrive = (change: Record<string, unknown> = {}) =>
    page.postMessage({ type: SIGN_IN_ARRIVED, id: 'one', gameKey: GAME_KEY, page: '/menu', fields: FIELDS, ...change });

  return { shown, answers, arrive, settled: () => new Promise((resolve) => setTimeout(resolve, 50)) };
}

describe('the addresses', () => {
  it('a sign-in returns to the return page, which names the game and its page', () => {
    const address = new URL(signInReturnAddress(APP, GAME_KEY, `${APP}/menu/mode?tab=2#top`));

    expect(address.origin + address.pathname).toBe(`${APP}/players/sign-in/preview`);
    expect(Object.fromEntries(address.searchParams)).toEqual({ game: GAME_KEY, page: '/menu/mode?tab=2' });
  });

  it("the game is loaded at its real preview address, with its own query and the sign-in's fields", () => {
    const address = previewSignInAddress(BASE, '/menu/mode?tab=2', { ...FIELDS, other: 'dropped' });

    expect(address).toEqual({
      path: '/menu/mode',
      url: `${BASE}/menu/mode?tab=2&cwx_code=the-code&cwx_state=the-state`,
    });
  });

  it('a page that still carries the preview prefix is not given it twice', () => {
    expect(previewSignInAddress(BASE, '/__virtual__/pod1/5173/menu', {})?.url).toBe(`${BASE}/menu`);
    expect(previewSignInAddress(BASE, '/__virtual__/pod1/5173', {})?.path).toBe('/');
  });

  it('a page can never leave the preview', () => {
    for (const page of ['//other.example/steal', '/../../../dashboard', '/a/../../../../dashboard']) {
      expect(previewSignInAddress(BASE, page, {})?.url.startsWith(`${BASE}/`), page).toBe(true);
    }

    expect(previewSignInAddress(BASE, 'https://other.example', {})).toBeNull();
    expect(previewSignInAddress('not an address', '/menu', {})).toBeNull();
  });
});

describe('the hand-over', () => {
  it('the tab with the game loads it and answers with an address that carries no code', async () => {
    const tab = openTab({ gameKey: GAME_KEY, baseUrl: BASE });

    tab.arrive();
    tab.arrive();
    await tab.settled();

    expect(tab.shown).toHaveBeenCalledTimes(1);
    expect(tab.shown).toHaveBeenCalledWith({
      path: '/menu',
      url: `${BASE}/menu?cwx_code=the-code&cwx_state=the-state`,
    });
    expect(tab.answers).toEqual([{ type: SIGN_IN_TAKEN, id: 'one', address: `${BASE}/menu` }]);
  });

  it.each([
    ['another game is open', { gameKey: 'cwx-anothergame000000001', baseUrl: BASE }, true],
    ['no project is open', { gameKey: null, baseUrl: BASE }, true],
    ['no preview runs', { gameKey: GAME_KEY, baseUrl: undefined }, true],
  ])('says nothing when %s', async (_label, preview, hasFrame) => {
    const tab = openTab(preview, hasFrame);

    tab.arrive();
    await tab.settled();

    expect(tab.shown).not.toHaveBeenCalled();
    expect(tab.answers).toEqual([]);
  });

  it('leaves the sign-in to another tab when there is no frame to load it in', async () => {
    const tab = openTab({ gameKey: GAME_KEY, baseUrl: BASE }, false);

    tab.arrive();
    await tab.settled();

    expect(tab.answers).toEqual([]);
  });

  it('ignores a message of another shape', async () => {
    const tab = openTab({ gameKey: GAME_KEY, baseUrl: BASE });

    tab.arrive({ type: 'other' });
    tab.arrive({ fields: null });
    tab.arrive({ page: 7 });
    await tab.settled();

    expect(tab.shown).not.toHaveBeenCalled();
  });
});

describe('what surrounds the preview', () => {
  /*
   * The preview's service worker answers everything a game asks on our origin from the game's own dev server. Our
   * player routes must be on its list, or a game in the preview gets a 404 and sign-in ends before it starts.
   */
  it('the preview worker lets every player route of this server through', async () => {
    const worker = await fs.readFile(path.resolve('public/__sw__.js'), 'utf8');
    const pattern = /HOST_SERVICE_PATH_RE\s*=\s*\/(.+)\/;/.exec(worker)?.[1];
    const routes = (await fs.readdir(path.resolve('app/routes')))
      .filter((name) => /^(api\.players|players\.sign-in)\./.test(name))
      .map((name) => `/${name.replace(/\.tsx?$/, '').replace(/\./g, '/')}`);

    expect(pattern).toBeTruthy();
    expect(routes).toContain('/players/sign-in');
    expect(routes).toContain('/api/players/services');
    expect(routes.filter((route) => !new RegExp(pattern!).test(route))).toEqual([]);
    expect(new RegExp(pattern!).test('/api/scores')).toBe(false);
  });

  it("a game may save a file, and a popup it opens is free of the preview frame's limits", async () => {
    const preview = await fs.readFile(path.resolve('app/components/workbench/Preview.tsx'), 'utf8');

    expect(preview).toMatch(/PREVIEW_SANDBOX =\s*'[^']*\ballow-popups-to-escape-sandbox\b[^']*'/);
    expect(preview).toMatch(/PREVIEW_SANDBOX =\s*'[^']*\ballow-downloads\b[^']*'/);
    expect(preview.match(/sandbox="allow/g)).toBeNull();
  });
});
