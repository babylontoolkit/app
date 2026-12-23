// @vitest-environment jsdom
/**
 * Which browsers may keep projects in a folder (SPEC §4.5.4d).
 *
 * Reported 2026-12-22: VS Code's built-in browser offered the picker, refused the folder without asking, and the
 * page said "No folder was chosen" for a perfectly good folder. Having the picker is not the same as being able to
 * use it, so that browser is refused by name, and the controls keep the rule from refusing anything else.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isLocalFolderSupported } from './handles';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Is a browser with the folder picker and this user agent supported? */
function isSupportedWith(userAgent: string): boolean {
  vi.stubGlobal('showDirectoryPicker', vi.fn());
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);

  return isLocalFolderSupported();
}

describe('isLocalFolderSupported', () => {
  it.each([
    ['VS Code', `${MAC} Code/1.151.1 Chrome/148.0.0.0 Electron/42.0.0 Safari/537.36`],
    ['VS Code Insiders', `${MAC} Code - Insiders/1.152.0 Chrome/148.0.0.0 Electron/42.0.0 Safari/537.36`],
    ['VS Code Insiders, no spaces', `${MAC} Code-Insiders/1.152.0 Chrome/148.0.0.0 Electron/42.0.0 Safari/537.36`],
  ])("refuses %s's built-in browser, which has the picker but never grants the folder", (_name, userAgent) => {
    expect(isSupportedWith(userAgent)).toBe(false);
  });

  it.each([
    ['Chrome', `${MAC} Chrome/159.0.0.0 Safari/537.36`],
    ['Edge', `${MAC} Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0`],
    ['Opera', `${MAC} Chrome/159.0.0.0 Safari/537.36 OPR/125.0.0.0`],
    ['another Electron app', `${MAC} SomeApp/1.0.0 Chrome/148.0.0.0 Electron/42.0.0 Safari/537.36`],
    ['an app whose name only ends in Code', `${MAC} MyCode/1.0.0 Chrome/148.0.0.0 Electron/42.0.0 Safari/537.36`],
  ])('CONTROL — accepts %s', (_name, userAgent) => {
    expect(isSupportedWith(userAgent)).toBe(true);
  });

  it('refuses a browser without the picker (Safari, Firefox)', () => {
    vi.stubGlobal('showDirectoryPicker', undefined);

    expect(isLocalFolderSupported()).toBe(false);
  });
});
