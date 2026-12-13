/**
 * Stops Nodepod from inventing `.wasm` files (`spec/sandbox-nodepod.md`).
 *
 * The runtime repairs a package whose large `.wasm` was not unpacked: the first `stat` or read of a missing
 * `…/node_modules/….wasm` downloads the file from jsDelivr and SAVES it at that path. It does not check that the
 * package is there. A Vite build asks whether each asset is also a file in `public/`, so asking about
 * `public/home/project/node_modules/@babylonjs/havok/…/HavokPhysics.wasm` created it. Vite then took Havok for a
 * public file, copied it to `dist/home/project/node_modules/…`, and the starter's lowercase check stopped the
 * build: no BabylonJS starter game could be published.
 *
 * The two cases differ in their address. A package that is installed is asked for by its version; `@latest` is the
 * runtime's fallback when there is no `package.json`, so there is nothing to repair. Those downloads are answered
 * with "not found", and the missing file stays missing.
 *
 * The cause is in our fork (`helpers/wasm-cdn.ts`). Remove this module once a release checks for the package.
 */
const UNINSTALLED_PACKAGE_WASM = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(?:@[^/@]+\/)?[^/@]+@latest\/.+\.wasm$/;

/** Is this the runtime's download of a `.wasm` whose package is not installed where it was looked for? */
export function isUninstalledPackageWasm(url: string): boolean {
  return UNINSTALLED_PACKAGE_WASM.test(url);
}

/**
 * Answer those downloads with 404 in `host`, the page that runs Nodepod. Everything else passes untouched.
 * Call it once, before the runtime boots.
 */
export function refuseUninstalledPackageWasm(host: { fetch: typeof fetch }): void {
  const originalFetch = host.fetch;

  host.fetch = (input, init) =>
    typeof input === 'string' && isUninstalledPackageWasm(input)
      ? Promise.resolve(new Response(null, { status: 404 }))
      : originalFetch.call(host, input, init);
}
