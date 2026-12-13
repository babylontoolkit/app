import { describe, expect, it, vi } from 'vitest';
import { isUninstalledPackageWasm, refuseUninstalledPackageWasm } from './nodepod-missing-wasm';

const CDN = 'https://cdn.jsdelivr.net/npm';

describe('a .wasm the runtime would invent', () => {
  it('is one whose package is not installed where it was looked for', () => {
    expect(isUninstalledPackageWasm(`${CDN}/@babylonjs/havok@latest/lib/esm/HavokPhysics.wasm`)).toBe(true);
    expect(isUninstalledPackageWasm(`${CDN}/lightningcss-wasm@latest/lightningcss_node.wasm`)).toBe(true);
  });

  it.each([
    [`${CDN}/@babylonjs/havok@1.3.14/lib/esm/HavokPhysics.wasm`, 'an installed package that is being repaired'],
    [`${CDN}/wa-sqlite@1.0.0/dist/wa-sqlite.wasm`, "the runtime's own files"],
    [`${CDN}/some-package@latest/index.js`, 'not a .wasm'],
    ['https://example.com/npm/pkg@latest/a.wasm', 'another host'],
  ])('is not %s (%s)', (url) => {
    expect(isUninstalledPackageWasm(url)).toBe(false);
  });

  it('answers 404 without a request, and passes everything else on unchanged', async () => {
    const fetchOriginal = vi.fn(async () => new Response('bytes'));
    const host = { fetch: fetchOriginal as unknown as typeof fetch };
    const init = { method: 'POST' };

    refuseUninstalledPackageWasm(host);

    expect((await host.fetch(`${CDN}/@babylonjs/havok@latest/lib/esm/HavokPhysics.wasm`)).status).toBe(404);
    expect(fetchOriginal).not.toHaveBeenCalled();

    expect(await (await host.fetch('/api/projects', init)).text()).toBe('bytes');
    expect(fetchOriginal).toHaveBeenCalledWith('/api/projects', init);
  });
});
