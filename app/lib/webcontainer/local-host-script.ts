/**
 * The WebContainer preview's local-host rule (SPEC §4.17, plan decision D6, `spec/sandbox-webcontainer.md`).
 *
 * StackBlitz's preview service worker answers EVERY `fetch`/XHR to `localhost` or `127.0.0.1` from the
 * container, whatever the port — so a game loading a scene from the Unity exporter's dev server
 * (`http://localhost:8888/scenes/Level01.gltf`) or a GLB from the helper's Blender server got the
 * container's "nothing here" instead of the user's machine. The worker is StackBlitz's; the app cannot
 * change it. What it does NOT capture is the fully-qualified spelling `localhost.` (trailing dot): Chrome
 * resolves that to the same loopback addresses, so the request reaches the real machine (measured live
 * 2026-12-11: IPv4-only and dual-stack servers both answered, 5 MB in 18 ms, by fetch and by XHR).
 *
 * So the preview script rewrites a loopback URL to `localhost.` — but ONLY on a port the container does
 * not serve. The project's own dev server (the preview's port) and every port the container has opened
 * keep their spelling and stay inside the container.
 *
 * This module only builds the script's source; the provider installs it through its composer (D4).
 */

/** Host names the preview service worker routes into the container. */
const CONTAINER_ROUTED_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '0.0.0.0'];

/** The spelling of the machine's loopback that the preview service worker lets through. */
export const MACHINE_LOOPBACK_HOST = 'localhost.';

/**
 * Builds the preview script that sends foreign-port loopback requests to the real machine.
 *
 * The script is self-contained (it runs inside the preview document, before the page's own scripts) and
 * wraps `fetch` and `XMLHttpRequest.prototype.open`, the two calls game loaders use for scenes, models
 * and textures. The preview's own port is read from its host name (`<id>--<port>--<build>.…`). The rewritten
 * request reaches the machine only once the user has allowed Chrome's local network access for the site;
 * until then Chrome blocks it (`LocalNetworkAccessPermissionDenied`).
 *
 * @param containerPorts - Ports the container serves right now; a request to one of them is never rewritten.
 * @returns The script's JavaScript source (an IIFE).
 */
export function buildLocalHostScript(containerPorts: readonly number[]): string {
  return `(function () {
  const CONTAINER_PORTS = ${JSON.stringify([...containerPorts])};
  const CONTAINER_ROUTED_HOSTS = ${JSON.stringify(CONTAINER_ROUTED_HOSTS)};
  const MACHINE_LOOPBACK_HOST = ${JSON.stringify(MACHINE_LOOPBACK_HOST)};

  function previewPort() {
    const match = /--(\\d+)--/.exec(location.hostname);
    return match ? Number(match[1]) : Number(location.port);
  }

  function portOf(url) {
    if (url.port) return Number(url.port);
    return url.protocol === 'https:' ? 443 : 80;
  }

  function machineUrl(raw) {
    let url;
    try { url = new URL(String(raw), location.href); } catch (error) { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (CONTAINER_ROUTED_HOSTS.indexOf(url.hostname) === -1) return null;
    const port = portOf(url);
    if (port === previewPort() || CONTAINER_PORTS.indexOf(port) !== -1) return null;
    url.hostname = MACHINE_LOOPBACK_HOST;
    return url.href;
  }

  const originalFetch = window.fetch;
  if (originalFetch) {
    window.fetch = function (input, init) {
      const isRequest = typeof Request !== 'undefined' && input instanceof Request;
      const rewritten = machineUrl(isRequest ? input.url : input);
      if (!rewritten) return originalFetch.call(this, input, init);
      return originalFetch.call(this, isRequest ? new Request(rewritten, input) : rewritten, init);
    };
  }

  const xhrPrototype = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (xhrPrototype) {
    const originalOpen = xhrPrototype.open;
    xhrPrototype.open = function (method, url) {
      const openArguments = Array.prototype.slice.call(arguments);
      const rewritten = machineUrl(url);
      if (rewritten) openArguments[1] = rewritten;
      return originalOpen.apply(this, openArguments);
    };
  }
})();`;
}
