/**
 * The Desktop Client Bridge install command (SPEC §4.17): one command, the same for everybody but for its single-use
 * code and, away from production, the `--server` it pairs with. It names no folder.
 */
import { describe, expect, it } from 'vitest';
import { installCommand, serverOriginFor } from './install-command';

const BASE = 'npx @codewrx/bolt-desktop-agent@latest bridge --install-service --pair K7QM-2XWD';

describe('installCommand', () => {
  it('carries the code and names no folder', () => {
    expect(installCommand({ code: 'K7QM-2XWD', serverOrigin: null })).toBe(BASE);
  });

  it('--server comes last when the page is not on the production origin', () => {
    expect(installCommand({ code: 'K7QM-2XWD', serverOrigin: 'http://localhost:5173' })).toBe(
      `${BASE} --server http://localhost:5173`,
    );
  });
});

describe('serverOriginFor', () => {
  it('null only on the production origin; an unknown production origin names this page', () => {
    expect(serverOriginFor('https://app.x.com', 'https://app.x.com')).toBeNull();
    expect(serverOriginFor('http://localhost:5173', 'https://app.x.com')).toBe('http://localhost:5173');
    expect(serverOriginFor('http://localhost:5173', null)).toBe('http://localhost:5173');
  });
});
