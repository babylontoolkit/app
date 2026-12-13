# WebContainer — the licensed browser-side SandboxProvider (SPEC §8)

> **Status: ENABLED as a build profile, 2026-12-11** (owner decision, reversing the 2026-07-31 wall).
> Nodepod stays the default build; `VITE_SANDBOX_PROVIDER=webcontainer` builds the WebContainer image
> (DEPLOY.md "WebContainer build profile"). CodeSandbox stays disabled in code.

## What it is

StackBlitz's WebContainers: a WASM Node runtime that lives in the user's tab. Like Nodepod it has no
server VM and no idle cost; unlike Nodepod it is proprietary and **licensed per session**
(`spec/licensing.md`), so a production image carries the licence's public client ID
(`VITE_WEBCONTAINER_CLIENT_ID`) and the app records one session per project opened (T3, D5).

Code: `app/lib/webcontainer/index.ts` (the boot module) and `app/lib/sandbox/webcontainer-provider.ts`
(the provider). Nothing else may name `@webcontainer/api` (`sandbox-seam.spec.ts`).

- **Package:** `@webcontainer/api` stays at bolt.diy's `1.6.1-internal.1`. The published `1.6.4` boots,
  but has no `container.internal`, and the provider needs `internal.watchPaths` (the file watcher) and
  `internal.textSearch` (project search) — on 1.6.4 the file tree never fills (measured 2026-12-11).
- **Isolation:** the page must be cross-origin isolated (COOP `same-origin` + COEP `require-corp`,
  sent by `entry.server.tsx` from the runtime trait). The boot uses `coep: 'credentialless'`, so
  previews are served from `*.local-credentialless.webcontainer-api.io`.

## The provider's rules

1. **Every boot failure is named and retryable.** `WebContainer.boot` and `auth.init` are wrapped
   (`classifyWebContainerBootFailure`): `browser-unsupported`, `not-isolated` (`crossOriginIsolated`
   false, or a SharedArrayBuffer refusal), `storage-blocked`, `licence-rejected` (`auth-failed`,
   `need-auth`, 401 `invalid_client`), and `boot-failed` (anything else, with its message). Each is a
   `SandboxUnavailableError` with `retryable: true`; the boot screen shows the sentence and Retry.
2. **A boot that never answers fails at 60 s** (`WEBCONTAINER_BOOT_DEADLINE_MS`) as `boot-failed`.
   A boot that finishes AFTER the deadline is abandoned, and WebContainer allows one instance per page,
   so Retry then fails with "Only a single WebContainer instance can be booted" — reloading the page is
   the recovery (known limit; a boot that slow is already a failed session).
3. **A failed boot is never cached.** The boot module clears its promise on failure and the seam awaits
   a thenable that asks again, so Retry boots again.
4. **The licence check runs once, before the boot,** and only when `VITE_WEBCONTAINER_CLIENT_ID` is set.
   Unset = an unauthenticated boot, for local development.
5. **One preview-script slot, composed (D4).** WebContainer keeps only the LAST `setPreviewScript`
   (probe (c) below). The provider owns the slot through `PreviewScriptComposer`: named parts
   `inspector` (element picker, installed by the boot module) and `agent` (dev-tools channel, the seam's
   `setPreviewScript`), always installed together, inspector first. Nothing calls
   `container.setPreviewScript` directly.
6. **A foreign-port loopback request reaches the user's machine (local-host routing, D6 — probe (b)).**
   StackBlitz's preview service worker answers every preview `fetch`/XHR — and `<img>` load — to
   `localhost`/`127.0.0.1`/`0.0.0.0` from the container, whatever the port; it does not capture the
   fully-qualified `localhost.` (trailing dot), which Chrome resolves to the same loopback addresses, nor
   `[::1]`. So the provider installs a third named preview script, `local-host`
   (`app/lib/webcontainer/local-host-script.ts`), between the inspector and the agent: it wraps `fetch`
   and `XMLHttpRequest.prototype.open` and rewrites a loopback URL to `localhost.` **only on a port the
   container does not serve** — never the preview's own port (read from its host name) and never a port
   the container has opened (`container.on('port')`, re-installed on every open/close). That is what a
   BabylonJS scene from the Unity exporter's dev server (`http://localhost:8888/scenes/<Name>.gltf`) and a
   ThreeJS GLB from the helper's `blender_serve` use. Unreal and Unity load their local export in a
   FRAME (`unreal/system/frame.ts`, `unity/system/frame.ts`); a frame navigation already reaches the
   machine and is not rewritten. The agent's own wrappers sit outside the rule, so a failure is still
   reported with the URL the game asked for.
   - **Limits.** `<img>`/`<script>`/CSS `url()` loads of a foreign loopback port are not rewritten (game
     loaders use fetch/XHR; ThreeJS's `TextureLoader` on a loose texture is the one case this misses). A
     container server that opens AFTER a preview loaded is in that document's list only after the preview
     reloads. A server that checks the `Host` header against `localhost`/`127.0.0.1` exactly sees
     `localhost.:<port>`: the exporter's default all-interfaces listener (`http://*:8888/`) and
     `blender_serve` accept any host; the exporter's loopback-only mode (`ServerListenAllInterfaces` off,
     prefixes `localhost`/`127.0.0.1`) does not.
   - **The explainer stays truthful.** `checkDevServer` (`app/lib/local-scenes/devserver.ts`) probes
     `GET http://localhost:<port>/` from the App Builder page, which is outside StackBlitz's worker; with
     the rule in place the preview's request reaches the same server, so "running" means the preview can
     load it too (the one exception is the loopback-only exporter mode above).
7. **File modes and symlinks are reported, not dropped.** WebContainer has no `chmod` and no symlinks.
   A clone records each mode it could not keep and reports "N file modes were not kept on this
   runtime" once; a symlink fails with its path named (`useGit.ts`).
8. **A lossy lockfile is removed before the reopen install.** A `package-lock.json` written by Nodepod
   lists packages with no `integrity` and no `bin`. WebContainer's npm trusts such a lockfile, installs
   no `node_modules/.bin`, and `npm run dev` fails with `jsh: command not found: vite`. The mount path
   (`useChatHistory.ts` → `ensureProjectRunnable`'s `prepareInstall`) calls `removeLossyLockfile`
   (`app/lib/sandbox/honest-lockfile.ts`) before `npm install`, so npm writes a complete lockfile. An
   honest lockfile is kept. This is origin-agnostic: a Nodepod-made project opens on WebContainer from
   its saved copy (live: the Unreal project created on Nodepod previews after the fix).
9. **A binary file is previewed in a frame.** The App Builder page cannot load a subresource from the
   WebContainer preview host: `<img>`, `<img crossOrigin>` and `fetch` all get StackBlitz's 404, while
   an `<iframe>` on the same URL is served by the preview's service worker. The runtime trait
   `previewServesSubresources` (`app/lib/common/sandbox-runtime.ts`, false on WebContainer only) makes
   `BinaryPreview` frame the file. Live: `src/assets/babylon.png` (`/@fs/…`) loaded as `image/png`
   180×208 and `public/starter.jpg` as `image/jpeg` 2400×1436 inside the frame. A cross-origin image
   document cannot be styled, so a large image shows at its own size with scroll bars.
10. **A finished build is not held open by its output.** On WebContainer, `npm run build` exited 0 in
   about 17 s with `dist/` written, but the process's output stream stayed open (it also carries the
   process's descendants), and the action runner waited on it, so Share sat on "Building &
   publishing…". `#runBuildAction` now gives the output `BUILD_OUTPUT_DRAIN_MS` (2 s) after the exit
   (`drainBuildOutput`, `app/lib/runtime/build-stall.ts`) and then stops reading it. A stream that
   closes is read to the end as before. Live: BabylonJS and ThreeJS projects published and played.
11. **A framed preview page must keep `window` out of React props.** The WebContainer preview is a
   different origin from the App Builder page that frames it, so its `window.top` cannot be read.
   React 19's development build walks the props of every component it profiles; the Unity and Unreal
   starters passed their message bus as a prop while the bus kept `window` in an ordinary field, so
   the walk reached `window.top`, threw `SecurityError` inside React's commit, and React then rendered
   nothing ("Should not already be working."): the splash stayed on "Starting the game…" although the
   game had answered the bridge. A Nodepod preview has the builder's origin, so it never threw. The
   starters' `FrameMessageBus` now keeps the window in a private field (`#hostWindow`). A starter
   must never put a window, a frame's window, or an object that holds one, in an enumerable field of
   a value it passes as a prop.
12. **Load progress before `bridge:ready` is not the bridge answering.** An Unreal export's intro
   shell posts `OnLoadProgress` to the embedding page before the game's bridge checks the page's
   origin. A Shipping package and an export packaged before T4 both refused the WebContainer preview
   origin ("the embedding page … is not an allowed origin: bridge:ready is not posted"), but the
   starters' bus took the shell's progress as the game answering and cancelled its no-bridge timer,
   so the splash stayed on "Starting the game…" and T7's message never appeared. Early progress now
   restarts the timer with `DEFAULT_PROGRESS_SILENCE_MILLISECONDS` (15 s); when it stops without a
   `bridge:ready`, the frame is reported like a silent one. This is not specific to WebContainer: any
   page origin the package does not allow behaves the same way.

## Live probe (2026-12-11, headless Chrome 159, Unreal Engine Game project)

| | Question | Answer |
|---|---|---|
| (a) | Preview host format; stable across reload / projects? | `https://<id>--<port>--<build>.local-credentialless.webcontainer-api.io/`, e.g. `c2uq0fjibhr489qkls6u8rx4063kvl-y3ur--5173--9d3f0376…`. The same host on three separate boots in the same browser profile (fresh tabs). Only one project could be opened without a paid chat turn, so "between two projects" is unmeasured; StackBlitz says the domain can change between sessions, which is why the trust rule is the `*.webcontainer-api.io` pattern (D1). |
| (b) | Does `fetch('http://localhost:<foreign port>')` from the preview reach the machine? | **No** (hence rule 6). `localhost` and `127.0.0.1` requests are routed into the container: with a container server on 5391 the preview got `200 inside-container` while the machine's server on 5391 saw nothing; with none, `net::ERR_FAILED` and still nothing reached the machine (also with Chrome's Local Network Access checks disabled). A nested **frame** navigation to `http://localhost:5391/` did reach the machine. |
| (c) | Does a second `setPreviewScript` replace or append? | **Replaces.** `A` then `B`, then a preview reload: only `B` ran. |
| (d) | `crossOriginIsolated` inside the preview? | **true.** |
| (e) | Local Network Access when the preview frames `localhost`? | Headless, so no prompt can show. The preview frame (it carries `allow="loopback-network; local-network-access"`) reported `loopback-network` and `local-network-access` as `denied` and `local-network` as `prompt`; `Browser.grantPermissions` did not change them. With LNA enforcement on, the nested localhost frame did not load; with it off, it did — so a headed Chrome will ask for the permission when a game frames a local scene. |

## Loopback alias probe (2026-12-11, preview `fetch`, machine server on the port)

| Host | Reaches the machine? |
|---|---|
| `localhost.` (trailing dot) | **Yes** — IPv4-only and dual-stack servers; 5 MB in 18 ms; XHR too |
| `[::1]` | Yes, only when the server listens on IPv6 |
| `localhost`, `127.0.0.1`, `0.0.0.0`, `127.1`, `2130706433`, `[::ffff:127.0.0.1]` | No (routed into the container) |
| `scene.localhost`, `lvh.me`, `localtest.me`, the LAN IP | No |
| `127.0.0.2` | Times out |

A preview `<img>` of a localhost port also stays inside the container, which is why rule 6 only
rewrites `fetch` and XHR (the loaders the BabylonJS and ThreeJS starters use).

## First paint (T10, 2026-12-12, headless Chrome, one run each)

Time from opening the page to the first preview frame with content (text, a canvas or a loaded
`#root` image): after **New Project** (from the landing page) and after a **reload** (opening the
project's chat URL in a fresh tab). Measured with `bt-cdp.mjs` on two dev servers sharing one
machine, after the Unreal and Unity builds had finished.

| Template | WebContainer new | WebContainer reload | Nodepod new | Nodepod reload | Reload ratio |
|---|---|---|---|---|---|
| BabylonJS | 42,136 ms (first run: 34,193 ms) | 13,966–14,246 ms with the Vite cache restored; 18,291–20,160 ms without it | 44,931 ms (first run: 46,601 ms) | 11,724–12,767 ms | 1.1–1.2× (1.55–1.67× without the cache) |
| ThreeJS | 12,113 ms (re-check: 12,428 ms) | 10,257 ms (re-check: 10,369 ms) | 9,553 ms (re-check: 8,591 ms) | 9,628 ms (re-check: 8,376 ms) | 1.07× (re-check: 1.24×) |
| Unity Engine | 8,022 ms | 8,673 ms | 13,354 ms* | 8,796 ms | 0.99× |
| Unreal Engine | 7,429 ms | 8,646 ms | 14,377 ms* | 8,768 ms | 0.99× |

\* Measured earlier the same day with the Desktop Client Bridge paired to the Nodepod build while
Unreal and Unity builds were running. Creating a Unity or Unreal project needs the bridge, and the
bridge can be paired with only one App Builder at a time when both dev servers share one `.data`
store, so the quiet run created these two on WebContainer only.

BabylonJS first ran on Nodepod once the AppTemplate pinned rolldown's whole WASI runtime set in
`overrides` (before that, its Vite 8 dev server crashed there inside rolldown's wasm binding with
`Class extends value undefined`). The BabylonJS and ThreeJS rows carry both the first measurements and
the verifier's re-check, each one run per cell.

**D8 (the Vite cache only if WebContainer's reload is over 1.5× Nodepod's): triggered by BabylonJS,
and wired.** Without a cache, WebContainer's BabylonJS reload was 1.55–1.67× Nodepod's: Nodepod
already restored Vite's optimized dependencies, and a WebContainer, which boots empty on every page
load, re-optimized BabylonJS from scratch. Both runtimes now share `vite-cache.ts` (one IndexedDB
database each: `btk-nodepod-vite`, `btk-webcontainer-vite`). On WebContainer, the restore runs before
the first shell line submitted after `node_modules` exists — `npm run dev` runs inside the one
long-lived `jsh`, so a submitted line is when a command starts. The capture runs once Vite writes
`deps/_metadata.json` after `server-ready`. Measured on a restored reload: the 19 dependency files
were in place 1.6 s before Vite reported ready, with no re-optimization, and the reload painted in
about 14 s. The cache's paths are relative to `.`, because WebContainer's filesystem is rooted at the
project: `/home/project/x` resolves to `/home/project/home/project/x`. The other three templates were
already within 1.24×.
