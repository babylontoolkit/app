# Nodepod — the browser-side SandboxProvider (SPEC §8)

> **Status: ADOPTED, live-proven 2026-07-31.** Nodepod replaces WebContainers in the browser-side slot.
> **CodeSandbox is untouched** and remains the server-side provider. BrowserPod is REJECTED — see
> `spec/sandbox-browserpod.md`, kept because the spike is what produced the capability map below.

## Why a browser-side provider at all

**The requirement is the absence of a clock.** A cloud VM bills while a user walks away, which is the
only reason hibernate machinery has to exist; a browser-side runtime has $0 marginal compute and no
idle cost to manage. That — not the hourly rate — was always the reason WebContainers was preferred.
StackBlitz priced it out at ~$10,000 per 8,000 API calls, leaving the slot empty.

## What was measured (2026-07-31, real AppTemplate, not a probe app)

Driven through Chrome against `@scelar/nodepod@1.9.12`, mounting the **real pinned AppTemplate
snapshot** (66 files, commit `62a34a9b`) — the same fixture the BrowserPod spike used, so the numbers
are comparable rather than merely both existing.

| Step | Result |
|---|---|
| `Nodepod.boot({ files })` — 66 files, 12 binaries, 8.0 MB | **0.1 s** |
| Binary byte-identity via `fs.readFile` | **12/12 exact**, incl. `havok.wasm` (2,094,566 B) and a 2.9 MB PNG |
| `npm install` — direct to registry.npmjs.org | **306 packages, 46.6 s, exit 0** |
| `npm run dev` — our own 8,903-byte `vite.config.ts` | **VITE v8.2.0 ready in 1,244 ms** |
| Landing page first paint, **deps already optimized** | **0.5 s** |
| Landing page first paint, **fresh pod** | **17.1 s** — ⚠️ originally attributed to Vite dep optimization; §8 measured it and that is WRONG (~15 s is one-time pod init) |
| `fs.writeFile` → Vite HMR notification | **66 ms** |
| `fs.writeFile` → changed UI on screen | **1.0 s** |
| Click → `PlayerControllerDemo` rendering | **4.6 s**, WebGPU, 1040×640 |
| Click → `VehicleControllerDemo` rendering (Rigged Mustang) | **5.3 s** |

**Second boot in the same browser** (the returning-user case — `enableSnapshotCache`, IndexedDB):

| Step | Cold | Warm |
|---|---|---|
| `Nodepod.boot({ files })` | 0.10 s | **0.06 s** |
| `npm install` | 46.6 s | **1.9 s** ("added 0 packages") |
| `npm run dev` → server ready | 2.5 s | **1.1 s** |

⚠️ **The two first-paint numbers are both real and must not be quoted interchangeably.** 0.5 s is a
page load against an already-warm pod; 17.1 s is the first load into a fresh one.

⚠️ **The explanation originally given here was wrong, and the wrongness survived because it was
plausible.** This paragraph used to say the gap was Vite re-optimizing deps because the snapshot cache
restores packages but not `node_modules/.vite/deps` — which is true as far as it goes, and led
straight to building §5's dep cache. §5 works and saves ~2.6 s. **The other ~13 s was never dep
optimization at all** (§8): it is one-time pod-side init that lands on whichever request comes first.
Nobody had measured the segments, only the total.

~~`watermark: false` verified — no "nodepod" mark anywhere in the preview DOM.~~

🔴 **THAT VERIFICATION WAS TRUE WHEN TAKEN AND IS NOT A STANDING GUARANTEE (2026-08-03).** The mark
came back, observed live in the bottom-right of a preview: an `<a href="…/Nodepod">nodepod</a>`, fixed
at `z-index: 2147483647`, injected by a `__nodepodWatermark` script the service worker adds to **every
served HTML page**. `Nodepod.boot({ watermark: false })` is still set and still correct — it is simply
not sufficient, and the reason is worth generalising:

- `watermarkEnabled` is a **module-level `let` in the service worker, defaulting to `true`**
  (`static/__sw__.js`). It is not persisted.
- The client turns it off by POSTING `set-watermark` (`RequestProxy.setWatermark`) — a message, not a
  stored setting.
- **A service worker is terminated when idle and restarted on the next event, and module state resets
  with it.** The only re-sends are on `controllerchange` and on the SW asking for `sw-needs-init`,
  which it does only when a request arrives for an instance with no registered port.

So the flag holds for a fresh boot — which is exactly when anyone would check it — and silently lapses
back to the default the first time the worker recycles without prompting a re-init. **A one-shot
message cannot configure a component whose state resets underneath it; that is a fact about service
workers, not a bug in the call site.** The original check was done minutes after boot and was honest;
what was wrong was recording it as a property rather than as an observation.

**The fix belongs in the fork, and it is one line** (`static/__sw__.js`):

```js
let watermarkEnabled = true;   // →  false
```

Defaulting OFF is correct *for this fork specifically*: the adoption decision below is "watermark
off", and no code path in it ever turns the mark on — so a default of `true` can only ever be wrong
here. It also removes the race outright rather than narrowing it, which re-posting the message on
every registration would not (the worker can serve one page before the message lands).

✅ **FIXED in the fork — `1.9.18-btk.5` defaults `watermarkEnabled` to `false`** (fork commit
`15be100`), and the app has pinned that version family since. The paragraphs above stay as the record
of why a one-shot message can never configure a service worker. (Historical note: there was no
supported workaround from this repo — `RequestProxy` is `private _proxy` on the `Nodepod` class, so
`setWatermark` could not be re-asserted from here, and hiding the badge with `setPreviewScript` would
have been exactly the patching the adoption decision rejected.)

Confirmed from the preview's own resource log: `@babylonjs-toolkit/next/lib/scenemanager.js`
(**12.2 MB**, 1,244 ms), `@babylonjs/havok/lib/esm/HavokPhysics_es.js` (277 KB), `havokPlugin`
(449 KB), 250 resources, **zero errors**. Physics ran; the character stood on the ground with a shadow.

**Two flagged risks retired by this run:**

1. **The cross-origin scene load survives `COEP: require-corp`.** The demo streams
   `https://repo.babylontoolkit.com/playground/samplescene.gz.gltf` (SPEC §4.4 open question #19) and
   it loaded with no CORP/CORS work on our side.
2. **Vite is not broken in the browser.** The `Atomics.wait` deadlock that killed every wasm bundler is
   a defect in BrowserPod's *wasm Node*, not in browsers. Vite 8 + rolldown
   (`@rolldown/binding-wasm32-wasi`) optimized deps and served normally.

## Why Nodepod and not BrowserPod

The BrowserPod spike's real output was the map of what our seam actually needs. Nodepod supplies all
of it:

| `SandboxProvider` need | BrowserPod | Nodepod |
|---|---|---|
| `fs.readdir` | ❌ absent — shell out and parse | ⚠️ `string[]` (no dirents — see gaps) |
| `fs.rm` | ❌ absent | ✅ `rm(path,{recursive,force})` |
| `watchPaths` | ❌ absent (zero inotify) | ✅ `fs.watch(path,{recursive},cb)` |
| `SandboxProcess.exit: Promise<number>` | ❌ no exit code at all | ✅ `completion` + `on('exit')` |
| `kill()` | ❌ absent — could not stop a dev server | ✅ |
| preview transport | 🔴 ~165 ms/request via Cloudflare | ✅ **same-origin Service Worker, no network** |
| bundler | 🔴 deadlock | ✅ |
| vendor dependency | 🔴 closed blob from their CDN, API key, TOS §8 termination | ✅ **none** |

**No vendor in the request path.** A grep of the shipped bundle for remote hosts returns only
`registry.npmjs.org`, `esm.sh`, `cdn.jsdelivr.net`, `unpkg.com`, `api.github.com` — all public
infrastructure. No API key, no relay, no server the vendor controls. That is the property BrowserPod
could not offer at any price, and it is why this is not simply trading one dependency for another.

## Adoption decisions (owner, 2026-07-31)

- **FORK AND VENDOR IN-TREE at a pinned version.** MIT means nobody can take it away — but only if we
  actually hold a copy. Do not track a floating npm range.
- **Watermark off.** `Nodepod.boot({ watermark: false })` — a documented boot flag, no patching.
  ⚠️ **The flag alone does not hold** — it is a one-shot message to a service worker whose state
  resets when the worker recycles, so the mark returns mid-session. See §"That verification was true
  when taken" above for the mechanism and the one-line fork fix.
- **Licence interpretation is the owner's call and is settled.** For the record only: the repo
  `LICENSE` and the npm `license` field both read `MIT WITH Commons-Clause`, while the project's blog
  states "MIT licensed… no commercial restrictions." Do not re-litigate this here.

## We run a FORK, and why (2026-08-01, `_specs/nodepod-util-parity_plan.md`)

The adoption decision above said "fork and vendor at a pinned version". That is now literal: we run
**`@codewrx/nodepod-workspace`**, forked from `R1ck404/Nodepod` at **1.9.18**, not `@scelar/nodepod`.
Provenance is readable from the version string — `<upstream base>-btk.<n>`.

| version | what it is |
|---|---|
| `1.9.18-btk.0` | **pure repackage** — name, version, repository URL. No functional change, so the 1.9.12 → 1.9.18 runtime upgrade could be judged on its own. |
| `1.9.18-btk.1` | the two polyfill fixes below. |
| `1.9.18-btk.2/3/4` | the service-worker host opt-out below. Three versions because the first two each fixed a real hole and left another; that shape is the lesson, not an accident. |
| `1.9.18-btk.5` | watermark defaults OFF in the SW — closes §"That verification was true when taken" above. |
| `1.9.18-btk.6/7` | npm installer honours `package-lock.json` (stops destroying it; the lockfile feeds the resolver, not only the cache key). |
| `1.9.18-btk.8` | SW host-passthrough fetch failures degrade to `Response.error()` instead of escaping `respondWith()` as uncaught rejections — see §"Console noise" below. Published with `btk.11`. |
| `1.9.18-btk.11` | first release under the new name `@codewrx/nodepod-workspace` (was `@babylonjs-toolkit/nodepod`); carries `btk.8` and the SW localhost-port rule below. |
| `1.9.18-btk.21` | a closed socket reports its close, so Vite's own restart finishes — see §"A changed `.env` stopped the preview" below. |
| `1.9.18-btk.22` | requests from preview workers reach the pod. |
| `1.9.18-btk.24` | `SW_VERSION` 17: a preview page that registers its own service worker is refused, because it would take over the scope and cut every preview off from its pod. |
| `1.9.18-btk.25` | a server inside the pod (a Vite proxy, for example) reaches a server on the user's own computer when nothing in the pod listens on that port — the server there must allow CORS; and the `package-lock.json` an install writes keeps nested versions, so `npm ci` accepts it. |
| `1.9.18-btk.26` | installed packages are kept in shared memory and response bodies travel as bytes, not base64 — see §"A race took a minute to load" below (`SW_VERSION` 19). Also `SW_VERSION` 18: a game's calls to the App Builder's own player services (`/api/players/services`, `session`, `leaderboards` and the `/players/sign-in` pages) reach the App Builder instead of the pod's dev server, which answered 404 (SPEC §4.15). |

The version the app uses is the pin in `package.json`.

**An unpublished service worker survives an install (2026-12-21).** `sync:nodepod` keeps a `public/__sw__.js` whose
`SW_VERSION` is higher than the package's, so no install (the Docker build's included) puts the older one back. The next
published version replaces it by itself.

**Two `node:` polyfill defects, both of which made shipping a game impossible.** Neither is a
regression we introduced — both were latent from the day Nodepod was adopted:

1. **`util.formatWithOptions` was missing.** `debug` — a transitive dependency of essentially every
   build tool — calls it, so `tsc -b && vite build` died in **2 ms** and **no game could ever be
   published on this provider**. Fixed on BOTH export surfaces (named + the `export default` object),
   because CJS `require('node:util')` receives the default object and a named export alone leaves CJS
   consumers broken *while looking fixed in the diff*. Vite reaches `node:util` from both module
   systems.
2. **`path.normalize` dropped trailing separators**, which Node's docs explicitly preserve (11 of 21
   probed inputs diverged). Vite normalises its `--base` through that call, so `./` became `.` and every
   published game emitted `.index.js` instead of `./index.js`, 404ing every asset. This was only
   *reachable* once defect 1 was fixed — the build had never got far enough to emit HTML.

🔴 **THE POD'S SERVICE WORKER ATE THE SHARE PAGE'S IFRAME, so every published game was blank in local
dev (`btk.2/3/4`; the plan's "FOURTH DEFECT").** `__sw__.js` claims paths for the pods it hosts, and the builder's
pod holds a claim on `/`. The Share dialog frames the published game **same-origin**, so
`lookupPodForClaimedPath` walked the path tree up from `/play/<id>/`, hit that `/` claim, and served the
**builder's own document** into the frame. React Router then reported the game's URL as unmatched —
which sent the first investigation to `appBasename()`, an entirely innocent function. **When a component
reports a nonsense input, suspect what fed it before suspecting the component.**

The fix is an explicit opt-out: `share/wrapper.ts` appends **`?__nodepod=host`** to the iframe `src`, and
the worker declines anything from a marked client. **It took three versions because scope kept being
under-estimated in the same direction** — `btk.2` covered the **document** but not its subresources
(which walked up to the `/` claim on their own); `btk.3` added a `hostClients` set keyed on
`resultingClientId`, covering one **page** but not a navigation inside the frame (which commits a *new*
client id); `btk.4` propagates the marking across navigations. Pinned in `share.spec.ts` by an
**every-variant** assertion — a single-case test passes on both partial fixes.

⚠️ **Local-dev only, which is exactly why it hid.** In production `PLAY_URL` puts the game on another
origin and the worker passes cross-origin requests straight through. A "but does it work in prod?"
instinct would have mis-filed this as fine.

⚠️ **Two publish-time repairs live in `share/publish.ts` because of this runtime**, both found by
loading a real published game: `repairBareImportMeta` (Nodepod rewrites `import.meta` → `import_meta`
for its CJS loading, and that rewrite reaches code bundled into the user's build, where nothing declares
the binding — it **refuses to touch a chunk that declares `import_meta` itself**, since rewriting one
produces a syntax error) and `repairRootAbsoluteAssetRefs` (re-points `/assets/…` under the `/play/<id>/`
prefix — **only for a path that names a file the build actually emitted**, so somebody's API route is
never silently relativised).

**Why a fork rather than `pnpm patch`:** the package's `main`/`exports` resolve to `dist/`, and the
polyfills are bundled **minified** into three dist files including the ~1 MB `dist/__worker__.js`. A
patch would have to edit minified bundles. `NodepodOptions` exposes no polyfill hook, and a Vite
`resolve.alias` cannot help — Vite's own code `require`s `node:util` from inside the pod runtime.
Licence is not a blocker: MIT + Commons Clause permits modification and redistribution, forbidding only
reselling Nodepod itself.

**Published on npm** — `package.json` pins a registry version, not a `file:` tarball (a `file:` spec is
unbuildable on any other machine and in CI, and the tree sat that way while publishing was blocked on
owner npm auth). Each bump needs an `npm publish --access public --tag latest` from the owner: `--tag` is
**required**, because a `-btk.n` version is a prerelease and a bare publish refuses it, and npm's 2FA
makes it interactive.

**The two polyfill fixes are owed upstream** and the branch is ready —
`MackeyK24/Nodepod:btk/upstream-util-parity`, 4 files, no rename, 163 tests green off upstream HEAD. The
PR is one click and lives in the plan's T8. ⚠️ **`R1ck404/Nodepod` shares NO history with our fork** —
their `main` is a single squashed "Initial project snapshot" against our 175 commits — so sync by
applying paths, never by merging refs.

🔴 **Bumping the pinned version is NOT a bare `pnpm install`.** Doing that once re-resolved every caret
range in the project — 590 resolutions — and carried `react-icons` 5.5.0 → 5.7.0, which dropped an
export the app imports by name and **white-screened the entire product**. The procedure that does not
do this, plus the guard test that now catches the failure class, is in the plan's "THIRD DEFECT"
section. Diff the lockfile and count changed resolutions before blaming the dependency.

**It is guarded structurally now, not by remembering** — the owner's objection was exactly that (*"i
will never remember to do something special after a pnpm install"*), and a procedure written in a spec
is not a guard. **`.npmrc` sets `frozen-lockfile=true`**, so a plain `pnpm install` that would re-resolve
the tree fails with `ERR_PNPM_OUTDATED_LOCKFILE` instead of succeeding quietly (verified by recreating
the mismatch). `icon-exports.spec.ts` catches the same failure class from the other side: it statically
imports every `react-icons` symbol the app uses and asserts each resolves, so a dropped export fails a
test rather than white-screening the product at module-eval time. ⚠️ **`pnpm install --frozen-lockfile`
exits 0 on an integrity mismatch** while leaving the package uninstalled behind an
`ERR_PNPM_UNEXPECTED_PKG_CONTENT_IN_STORE` line — read the output, never the exit code.

### Console noise: `Uncaught (in promise) TypeError: Failed to fetch` at `__sw__.js:853` (diagnosed + fixed in the fork, 2026-08-05, `btk.8`)

Reported as hundreds of repeating console errors: `waitForSuccessfulPing @ client:755`, then
`GET http://localhost:5173/ net::ERR_FAILED`, then an uncaught TypeError inside `__sw__.js`, on a
loop. **The pinging client is the BUILDER TAB's own Vite HMR client, not the preview** — the failing
SW frame is the top-level host passthrough (`return fetch(request)` in claims branch 5), a branch
only a top-level client reaches; a preview iframe is `nested` and gets proxied to its pod (which
already degrades to a synthetic 502/503/504 page, never a rejection). The sequence: the app's dev
server on :5173 goes down or restarts while a tab is open → Vite's client loses its websocket and
polls the origin once per second → the SW (which sees every request on the origin, because the
builder's pod claims `/`) passes the ping through to the network → the fetch fails → the rejection
escapes `respondWith()` as an uncaught error PER POLL, stacked on the browser's own `net::ERR_FAILED`
line.

Two facts to keep, each a wrong "fix" someone will reach for: **the polling itself is correct and
must not be silenced** — when the dev server returns, the ping succeeds and the tab auto-reloads,
which is Vite's recovery working; and **a synthetic HTTP response is the wrong quieting** — Vite's
ping treats ANY response as "server is back" and reloads into a server that is still dead.
`Response.error()` is the transparent form: the page sees the identical network failure, the console
does not fill with uncaught rejections. The remaining one-line-per-second `net::ERR_FAILED` while
the server is down is stock Vite reconnect behaviour, dev-only (a production build carries no HMR
client), and stops the moment the server is back. Pinned in the fork by
`sw-host-passthrough.test.ts` (no bare `return fetch(request)` may return to the fetch handler).

### A localhost URL on another port belongs to the network, not the pod (2026-09-29, SPEC §4.17, §8 log #8)

A game may load a scene from the Unity exporter's dev server while developing
(`http://localhost:8888/scenes/Level01.gltf`). The service worker's rule 2 counted every
`localhost` / `127.0.0.1` / `0.0.0.0` request as same-origin and handed it to the pod, so the request
never left the browser and came back as the pod's `index.html` — a glTF loader choking on HTML, with
nothing naming the cause.

**The rule now:** a localhost-alias URL is routed into the pod **only when its port is the app's own port
or a port a live virtual server registered** (`instanceServers`); any other port passes through to the
real network, like any other cross-origin request, and a missing file there surfaces as that server's own
404. **An empty registry keeps the old forwarding**, because after a service-worker restart the registry
is unknown until the page re-tells it, and forwarding is what keeps previews working in that window.
`SW_VERSION` 14 → 15 so open tabs take the new worker.

**How it ships:** the fix is in the fork's `static/__sw__.js` (with a test) and is published in
`@codewrx/nodepod-workspace@1.9.18-btk.11`, the app's pin (2026-12). Until then the app carried it as a pnpm patch of
`btk.7`; that patch and its `pnpm.patchedDependencies` entry are gone, and `btk.11`'s `dist/__sw__.js` is
byte-identical to what the patch produced. Change the fork's `static/__sw__.js` first and raise
`SW_VERSION`: `nodepod-assets.spec.ts` accepts a `public/__sw__.js` that differs from the package only when it is newer.

Bump the pin the way §"We run a FORK" describes, never with a bare `pnpm install`, and run `pnpm sync:nodepod` after.

The preview iframes also need the browser's permission to reach the loopback network: the three builder
preview surfaces carry `allow="… loopback-network; local-network-access"`; the share wrapper does not
(a published game has no business reaching the viewer's machine).

### A changed `.env` stopped the preview (2026-12-13)

Vite restarts its server when a root `.env` file changes. On Nodepod the restart never finished: the old server released
port 5173, the new one never listened, and the preview said "No server on …/5173" until the project was reopened. The
terminal showed `npm run dev` still running.

**Cause.** When a connection is upgraded to a web socket, the runtime replaced the socket's `_readableState` and
`_writableState` with stand-ins holding one field each. Vite's restart closes its hot-reload socket and waits for that
close. The `ws` package then reads `_readableState.length` to collect unread input, got `undefined`, read `null` from the
socket and threw, so the close was never reported and Vite waited for good.

**Fix, in `1.9.18-btk.21`.** The socket keeps the state a Node stream gives it (`polyfills/http.ts`, on
the server's side and the client's). With it, a changed `.env` restarts Vite in well under a second and the preview
reloads once.

**What the app does on any version.** A dev server can stop answering for other reasons, so the app also recovers by
itself (`app/lib/persistence/dev-server-recovery.ts`):

- `onPort` reports `close`. Nodepod announces only servers that start, so while a port is open the adapter asks
  `client.port(port)` once a second and reports `close` the first time it answers `null`. It stops asking when no port is
  open, when the listener unsubscribes, and when the pod is torn down.
- If the port stays closed for 10 seconds while the command that opened it is still running, the app installs and starts
  the dev server again and shows one short message. A server that stopped because its command ended, because the user
  pressed Ctrl-C, or because another command took the terminal stays stopped.
- After two restarts in five minutes it stops trying and tells the user to run `npm run dev`.
- `check_game` starts the recovery at once and waits up to 45 seconds for the preview before it gives up.
- The AI writing a root `.env` file with the content it already has writes nothing, so Vite does not restart.

### A race took a minute to load (2026-12-24)

Loading a race of a real game (bt-mario-kart) in the preview took 38 s the first time and 50–56 s the second, with the
page frozen for up to 12 s at a time. The same game in a normal tab took 13–15 s once warm. The service worker was not
the main cause; memory was. **A preview shares one thread and one memory limit with the App Builder's page**, and Chrome
collects garbage back to back once the page's `ArrayBuffer`s come near its limit ("external memory pressure" in a
trace): 213 full collections, 27 s, freeing almost nothing. Three things filled that memory:

1. **The pod's `node_modules`** (92,000 files, 1.07 GB) sat in ordinary buffers. The fork now copies every file under
   `node_modules` into `SharedArrayBuffer`s (`src/shared-file-storage.ts`), which Chrome does not count towards the
   limit: 1,143 MB → 130 MB. `readFileSync` returns an ordinary copy, because a shared view cannot be decoded,
   transferred or wrapped in a `Response`; only `readStoredBytes` returns the shared view, for callers that copy at once.
2. **Every response body was turned into base64 text and back**, about 4 s per load. The service worker now asks for
   bytes (`acceptsBinaryBody`) and the page moves them. Either side still understands the other's older form.
3. **The previous game page stayed in memory after every load.** The Babylon Toolkit's `GlobalMessageBus` listens on the
   top window and does not stop when its own page goes away, so the App Builder's window keeps the old game alive
   (about 240 MB of heap each time). Fixed in the toolkit from `9.40.11`; a game pinned to an older version still keeps
   its old page alive.

| preview load | before | 1 + 2 | 1 + 2 and the old game released |
|---|---|---|---|
| first | 38 s | 31–34 s | 31 s |
| second | 50–56 s, worst freeze 12 s | 28–32 s, worst freeze 4–9 s | 18 s, worst freeze 0.6 s |
| third | not measured | 81 s | 19 s |

Releasing the old game alone, without 1 and 2, gave 39 s, 24 s and 25 s.

### A missing `.wasm` is not downloaded into a place its package is not in (2026-12-12)

The runtime repairs a package whose large `.wasm` was not unpacked: the first `stat` or read of a missing
`…/node_modules/….wasm` downloads the file from jsDelivr and saves it at that path, without checking that the package is
there. A Vite build asks whether each asset is also a public file, so it created
`public/home/project/node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm`, copied it to `dist/` under that path, and the
starter's lowercase check failed the build: no BabylonJS starter game could be published.

`app/lib/sandbox/nodepod-missing-wasm.ts` answers those downloads with 404. They are recognised by `@latest`, the
runtime's fallback version when no `package.json` is there; a real repair asks for the installed version. **Owed in the
fork:** `helpers/wasm-cdn.ts` must return nothing when the package is not installed at that path; then the module goes.

## Gaps to close in the adapter — each of these fails silently if skipped

1. **`readdir` returns `string[]`, but `refresh-walk.ts:15-18` requires
   `readdir(path,{withFileTypes:true})`.** Synthesise dirents via `stat()`. Cheap here — the VFS is
   in-memory, unlike CodeSandbox where every `fs` call is a network round trip.
2. **🔴 RESOLVED — the preview is same-origin at `/__virtual__/<pod>/<port>`, and a root-absolute path
   escapes the mount.** Observed live: an iframe reload loaded the builder page instead of the game and
   looked exactly like a hang. Cause was `previewUrlWithPath` doing `joined.pathname = path` —
   **assigning** over the pathname, which was correct only because every preview base until then had a
   pathname of `/`. Under the mount, assigning rewrote the URL to `/play` on our own origin. Fixed by
   APPENDING under the mount; CodeSandbox and WebContainer are byte-identical, asserted as a control
   rather than assumed. Same class as the T17b `/play/:shareId` base-path defect. A dedicated preview
   origin was NOT needed.
3. **`Nodepod.boot()` throws without cross-origin isolation.** COOP `same-origin` + COEP
   `require-corp` are mandatory (the sync VFS bridge is `Atomics.wait` over `SharedArrayBuffer`).
   Without SAB, `execSync`/`spawnSync` throw and threaded WASI modules — rolldown included — refuse to
   load. Verify `entry.server.tsx` covers the new provider id **deliberately**, not by accident.
4. **`/__sw__.js` must be served from the root of our own origin** with `Service-Worker-Allowed: /`. A
   service worker's scope cannot rise above its own path and browsers refuse to register one out of
   `node_modules`. Ship it as a first-class asset derived from the vendored package, never a hand-copied
   file that silently drifts from the installed version.
5. **The OSC shell contract.** `app/utils/shell.ts` hardcodes `\x1b]654;` and `executeCommand` waits for
   `exit=<n>:<code>`. Nodepod gives **real exit codes**, so no bash-rc trick is needed — synthesise the
   markers in `nodepod-translate.ts` and reuse `shell.ts`'s existing parser. Do not write a second
   "did the command finish" mechanism; that is the two-writers drift this repo keeps rediscovering.

## Measurement traps hit during this spike — worth not repeating

- **A WebGPU canvas cannot be read back with `drawImage`.** A pixel sampler reported the canvas as
  solid black while the scene was visibly rendering. **Screenshot beats pixel-probe on this stack.**
- **`Home.tsx` renders markup identical to a static preloader**, so "still showing the splash" was
  misread as "React never mounted". `index.html`'s `#root` is empty — that is the check that settles it.
- **The landing page has no `canvas` by design** (Babylon is lazy-loaded on the game view, which is what
  `vite.config.ts` is set up for). Waiting for a canvas on `/` reports a false negative forever.

## Live drive of the real product (2026-07-31) — three defects, all silent, all now pinned

Phase 1 shipped unit-proven and "correct by construction". Driving the actual builder found three
defects in the first minute, none of which any unit test could have reached — the same lesson the MCP
relay taught, and the reason `CLAUDE.md` says to drive the real UI before claiming a feature works.

**1. `npm: command not found`, and the character that explained it was invisible.**
`BoltShell.executeCommand` writes `'\x03'` (Ctrl-C) before EVERY command and then waits for a prompt.
Nodepod has no shell, so the adapter's synthesised one IS the line editor — and it knew nothing about
control characters. `\x03` carries no newline, so it sat in the line buffer and was glued onto the next
line: the command ran as `"\x03npm install"`, `String.trim()` does not strip `\x03` (it is not
whitespace), and the first word was `"\x03npm"`. The runtime correctly reported no such command, and
because `\x03` does not render, the terminal displayed exactly `npm: command not found`. Install
failed, the dev server never started, and the terminal — the one place a human would look — showed a
command that looks perfectly correct. Fixed in `createInputBuffer` (interrupt + backspace as first-class
inputs); the interrupt runs **out of band**, never through the command queue, or it would not fire until
the process it is meant to interrupt had already exited.

**2. The file map stayed EMPTY behind a fully populated VFS.** 54 text + 13 binary files were written
to disk, and `workbenchStore.files` had none of them: blank workbench tree, `Mount not visible in the
file store after 15000ms — generating with a PARTIAL context`, and the working copy refused as empty.
Cause: `toWatchEventType` mapped Nodepod's `rename` to `update_directory`, and
`FilesStore.#processEventBuffer` has **no case** for that type, so every event fell through the switch.
The mapping was written deliberately, to avoid guessing add-vs-remove — **and that instinct is what
caused it: when the consumer has no handler for the honest answer, honesty is silence.** The fix is not
to guess harder but to ASK — the adapter stats the path and reads its bytes, and the pure
`classifyWatchEvent` decides from facts. Note this would have shipped a *worse model context* while
throwing nothing (§4.2.8's stated failure mode).

**3. `node_modules` would have flooded the map.** Nodepod's `fs.watch` takes no exclude option, so
`options.exclude` must be applied in the adapter — the first version ignored the options object
entirely. Unfiltered, `npm install`'s 306 packages each cost a stat, a full `readFile` and a store write
on the UI thread. Defect 1 masked this by preventing install from ever running.

Also fixed while in there: `WORK_DIR` was still computed as
`VITE_SANDBOX_PROVIDER === 'codesandbox' ? … : '/home/project'` — the last instance of the exact
compare-against-one-id shape `sandbox-runtime.ts` was created to delete, missed when the other three
were converted **because it gave Nodepod the right answer by luck**. An anti-pattern that is
accidentally correct is invisible. The workdir is now a trait per provider, and
`sandbox-runtime.spec.ts` asserts every one of them is in `SANDBOX_ROOTS` — an agreement that until now
existed only as a sentence in a comment.

### Verified live, end to end

| | |
|---|---|
| Creation → playable starter | ~50 s cold, splash covering continuously (`coverToggles: 2`, zero uncovered file growth) |
| `npm install` + `vite` | **VITE v8.2.0 ready in 887 ms** in-pod |
| Preview | served by the SW at `/__virtual__/<pod>/5173`, starter landing page rendering in the real workbench |
| File tree | fully populated, binaries included |
| Working copy | **76 files, 0 `node_modules` keys, 0 `dist`/`.git` keys** |
| Binary byte-identity | **11/11 sha256-identical**, pinned template → mount → VFS → watcher → working copy (`havok.wasm` 2,094,566 bytes, magic `0061736d`) |

Three mutation checks confirm the new tests catch the live defects rather than merely describing them:
swallowing Ctrl-C fails 6, restoring the `update_directory` mapping fails 13, dropping the exclusion
filter fails 7.

## First-class parity pass (2026-07-31)

Four gaps found by AUDIT rather than by a failure — the runtime was never the limit in any of them,
the adapter was. Owner: *"Nodepod is supposed to be a FIRST CLASS DROP IN REPLACEMENT."*

### 1. The terminal was an argv splitter, not a shell

`createShellProcess` ran `command.split(/\s+/)` and passed the words to `client.spawn(cmd, args)`.
**Nodepod ships a complete shell interpreter** — tokenizer, parser, pipelines, `&&`/`||`/`;`,
`>`/`>>`/`<`/`2>&1`, glob and `$VAR` expansion, command substitution, aliases, and builtins
(`ls cat grep find sed head tail sort uniq wc which xargs cd echo touch` plus
`npm`/`pnpm`/`yarn`/`bun`/`node`/`git`) — and its `spawn` reaches that interpreter by joining `cmd`
and `args` into one line, **shell-quoting each argument first**. Only when `args` is empty is `cmd`
passed through verbatim.

So the words we handed over came back as quoted literals: `npm install && npm run dev` became six
of them, `echo "hello world"` became two. **The interpreter was there the whole time and we were
escaping the request out of it.** Passing the line with no args is the documented path in; the fix is
two lines and the adapter now has no parser of its own.

The worker is also PERSISTENT now (`processManager.spawn({ command: 'shell' })` +
`exec({ persistent: true })`, which is what `Nodepod.createTerminal` itself does), so `cd` survives
between commands and no one pays a ~1 s worker boot to run `ls`. Without a process manager it
degrades to one-shot spawns — still a full shell per command, just slower and with no `cd` memory.

⚠️ **An IDLE Ctrl-C must not kill that worker.** `BoltShell.executeCommand` writes `\x03` before
*every* command; killing on each one would respawn a worker per command and throw away the `cd`,
silently converting the persistent shell back into the one-shot one.

### 2. The terminal did not echo, so a human typed blind

`jsh` and a real PTY echo keystrokes, redraw on backspace and print a prompt, because that is the
terminal's job and not the shell's. Nodepod has neither, and the adapter owned only the *parsing*
half: keystrokes went in, nothing came back, and output appeared only once Enter was pressed.
Nothing threw — it just looked broken, which is exactly how it was reported.

`createLineEditor` (pure, in `nodepod-translate.ts`) is now a real line editor: echo, backspace,
insert at the cursor, ←/→, Delete, Home/End, Ctrl-A/E/U/K/L, bounded ↑/↓ history, and a cwd-aware
prompt. Output is passed through `toTerminalNewlines` because xterm reads `\n` as "down one row"
only, so raw Unix output staircases across the screen (Nodepod's own terminal makes the same
substitution).

**Deliberately not implemented:** cursor movement across a WRAPPED line. The redraw addresses one
screen row; a line longer than the terminal is wide will smear on edit. Appending — the common case —
echoes one character and never redraws, so it is unaffected. Tab completion is also absent (the
vendor exposes `getCompletions`, but only via a deep import the seam scan forbids).

### 3. `textSearch` was declared `false` while the runtime could search

Implemented over the VFS in the adapter, and the capability is now `true`. **Not** shelled out to the
runtime's `grep -r`, for three reasons that each give a wrong answer rather than a slow one: its
`grep` writes ANSI colour unconditionally (no `--color=never`, and the columns are what the panel
positions matches with); its recursive walk honours no excludes, so it would descend `node_modules`
on every debounced keystroke; and a shell round trip returns TEXT, where the seam's contract is
structured ranges. The VFS is in this tab's memory — reading it directly is both simpler and faster.

### 4. "Open in new window" was silently dead

`previews.ts`'s `getPreviewId` was a hardcoded StackBlitz hostname regex, so it returned `null` for
Nodepod and CodeSandbox — and every caller "guarded on null". *Open in new window* did nothing at
all, the cross-tab preview broadcast never fired, and the storage-sync refresh skipped every preview.
None of it threw. **Degrading safely is only a virtue when the thing degraded is optional; a menu
item that no-ops is a defect wearing a guard's clothes.**

`previewIdFromUrl` (in `preview-url.ts`) now answers for any provider — WebContainer's subdomain kept
byte-identical, Nodepod's `/__virtual__/<pod>/<port>` mount, and the origin for everything else — and
`null` is reserved for input that is not a URL. Both `Preview.tsx` call sites open the preview URL
directly; the `/webcontainer/preview/:id` route they went through only ever turned an id back into
the URL they already had, which is what *Open in new tab* has always done.

### 5. The 17.1 s cold first paint

`vite-cache.ts` persists `node_modules/.vite` to IndexedDB, keyed by the project's dependency
set, and restores it before the dev server starts. WebContainer uses the same module with its own
database (`spec/sandbox-webcontainer.md`); Nodepod's database name is unchanged. Nodepod's own snapshot cache cannot close this: it
snapshots `node_modules` at the end of `npm install`, and `.vite/deps` does not exist yet at that
moment — and on a warm boot the install is a no-op, so it never re-snapshots either. The optimized
deps were recomputed from scratch on every page load, forever.

Three rules, each of which fails silently:

- **The key is an OPTIMIZATION, not a correctness boundary.** Vite writes `deps/_metadata.json` with
  a hash of its own inputs and re-optimizes when it does not match, so a stale restore costs exactly
  what today costs. That is why the key can be a cheap sync hash of `package.json` (sorted, with
  `dependencies` and `devDependencies` tagged apart) rather than a reproduction of Vite's own — which
  would be a second implementation of a rule we do not own, drifting the first time they change it.
- **Capture waits for the SENTINEL, never for the server.** The dev server is ready long before the
  first request triggers optimization; storing then persists a half-written directory, which Vite
  would trust on the next boot and serve modules that are not there. Restore writes the sentinel
  LAST for the same reason.
- **Restore happens before each command until it fires once**, because there is no single moment at
  boot when both "`node_modules` exists" and "Vite has not started" are true — the install spawn finds
  no `node_modules` and does nothing, the `npm run dev` after it restores. No command sniffing.

It is skipped entirely when the pod already has optimized deps: that pod's own cache is newer than
ours, and overwriting it is the `bootRestoredFilesystem` mistake in miniature.

### 6. …and the wait it leaves behind is narrated, over the PREVIEW PANE only

The dep cache removes the 17.1 s on the *second* load of a dependency set. The first one still pays
it, and creation's splash comes down before it starts — the splash ends when the dev server binds a
port, and Vite optimizes on the first REQUEST after that. So the user watched a blank preview pane
with nothing saying why.

`preview-busy.ts` + `PreviewBusyOverlay` cover **the preview pane and nothing else**. That scoping is
the decision, not an implementation detail: at that moment the file tree, editor, terminal and chat
are all ready and usable, so extending `WorkspaceSplash` over them would be a lie about three panes
in order to explain one — and it would take the workspace away exactly when the user could start
reading their code. It is drawn in the boot panel's visual language (same spinner, same title/detail
shape) because it is the same moment to a user, one pane smaller; a third look for "your project is
coming up" would repeat the mistake `BootScreen` already paid for.

Three timing rules, each failing silently in a different direction, all pure and mutation-verified:

- **An 800 ms delay before it appears.** The measured WARM first paint is 0.5 s, so a zero-delay
  overlay flashes on every ordinary load and every in-preview navigation — the strobing that made the
  import tail unusable as a boot phase. The test asserts the delay stays above the measured number.
- **After 4 s, and only on the session's FIRST load, it explains itself** — **"Preparing your
  workspace… / Starting a full Node.js environment inside your browser. Your project runs entirely on
  your machine."** A spinner says *wait* and nothing else: fine for a second, unsettling at ten. Gated
  on `everLoaded` because a later slow navigation is not paying the pod's one-time setup — something
  else is wrong — so calling it a workspace being prepared would be a confident wrong answer.
  - **The copy says what the wait BUYS, and that is the owner's call recorded (2026-08-01).** The
    ~13–15 s was profiled to its mechanism (§9) and then **accepted on the merits**: a browser sandbox
    is $0 per project and meters nothing, against StackBlitz's ~$10k per 8k WebContainer boots. *"Well
    worth it — let's give a better detail message while the workspace is loading."* This overlay is the
    one moment a user looks straight at the thing that makes that trade, so it explains rather than
    apologises. Every word is literally true; it is not marketing dressed as status.
  - ⚠️ **This copy was rewritten on 2026-07-31 and the old version is a regression guard, not
    history.** It read *"First run: the dev server is optimizing dependencies. Later loads are much
    faster."* The first sentence was measured **false** (§8: dep optimization is ~2.6 s of a ~15 s
    one-time init) and had been written into the UI, the tests and this spec purely because it was
    plausible. The second was a speed promise the product never needed to make — later loads are
    ~300 ms and arrive with **no overlay at all**, so the user gets the evidence without being told,
    and a number in the copy ages the moment the number moves. `preview-busy.spec.ts` now fails on
    either coming back. ⚠️ The old assertion (`/faster|once|first/`) would have passed the new copy
    **by coincidence**, on the word "first" — a test kept green by a word rather than by the property
    it names is how the false sentence would have survived its own rewrite.
- **A 120 s ceiling.** The exit must not depend solely on a `load` event that may never fire — a
  preview that has not loaded in two minutes has a problem the user needs to SEE, not a spinner on
  top of it. Same reason `coversWorkspace` refuses to cover the `failed` phase.

### 7. Both were driven live (2026-07-31), and the headline claim in §5 was WRONG

Driven through the real UI against a real pod: create → cold paint → reload → warm paint, with a
recorder in the page rather than a stopwatch. What it found is more useful than a confirmation.

**The overlay behaves exactly as specified.** Measured, cold creation: preview URL set at 14,601 ms →
overlay at 15,600 ms (Δ 999, i.e. the 800 ms delay plus one 100 ms poll) → the first-run explanation
at 18,600 ms (Δ 3,999) → iframe `load` at 29,815 ms → overlay gone at 29,901 ms. On the reload storm
described below it correctly stayed on `loading` and never re-claimed "first run", because something
had already loaded. Nothing owed here.

**🔴 The capture was one directory too wide, and it cost double storage forever.** Vite optimizes into
`node_modules/.vite/deps_temp_<hash>/` and renames that onto `deps/`, but the temp directory was still
present in the pod afterwards — so a walk rooted at `.vite` swept in a byte-identical second copy of
every module. Measured in IndexedDB: **38 files / 7.05 MB stored where 19 files / 3.53 MB were
needed.** Fixed by capturing {@link VITE_CACHE_DEPS_DIR} only, under a bumped format key so the
doubled v1 entries are retired rather than migrated. The rule worth keeping is narrower than "skip
temp dirs": **capture exactly what the sentinel attests to** — `_metadata.json` is written at the end
of optimizing `deps/` and says nothing about any sibling, so a sibling captured beside it is bytes
with no completeness signal, which is the very hazard the sentinel exists to prevent.

**🔴 And the 17.1 s was never mostly dep optimization, so §5 could never have fixed it.** The cache
works — `VITE v8.2.0 ready in 763 ms` with no "new dependencies optimized" line, i.e. Vite accepted
the restored deps and did not re-optimize — and first paint still measured **13.7 s**. Taken apart:

| Segment | Measured |
|---|---|
| Pod answers the first document request | **34 ms** (11,226 B) |
| Vite startup, deps restored | **763 ms** |
| Dep-cache capture (read + IndexedDB write) | **50 ms** |
| Host main thread blocked during the wait | **0 ms** (1,325 ms total, all *before* the preview starts) |
| `platform.tsx` and `Home.css` | **10,205 ms each, in parallel** |
| The same 12 modules re-fetched on a warm pod | **32–64 ms each** |
| Full page reload inside the same pod | **295 / 386 / 401 ms** |

⚠️ **Do not quote §5 as "the fix for the cold first paint".** It is a real saving (16.4 s → 13.7 s,
and it removes a genuine re-optimize) and it is now correctly scoped and half the size — but the
dominant term is the stall characterised in §8, and it stayed hidden because "cold paint = dep
optimization" was assumed rather than measured.

### 8. What the cold first paint ACTUALLY is: ~15 s of one-time pod init

Chased to the bottom on 2026-07-31 by blanking the preview iframe (`src = about:blank` as soon as the
URL appears), which leaves a genuinely cold pod nobody has requested anything from, then driving the
request pattern by hand. **Four hypotheses were tested and killed**, and recording them matters more
than the survivor, because each is the obvious next guess:

| Hypothesis | Test | Result |
|---|---|---|
| A timeout (10.2 s twice looked like one) | Re-measure across pods | ✗ Varies 3.7–10.9 s — it is work |
| Request concurrency / `MAX_WORKERS_CAP: 4` | Cold pod, **sequential** requests | ✗ Doc 3.6 s then **1–53 ms each**, no stall. Warm pod at 12-way concurrency: **27 ms total** |
| Wrong SW prefix (`__virtual__` is documented as the *API* path, `__preview__` as *preview iframe navigation*) | First navigation on a cold pod via each | ✗ **9,956 ms vs 10,885 ms** — identical |
| Something specific to an iframe *navigation* or a new SW client | New iframe on a warm pod | ✗ **399 / 246 / 265 ms** |

What it is: **a fixed ~15 s of one-time initialization inside the pod, which lands on whichever
requests arrive first and is not attributable to any module.** Two sequential runs on cold pods, the
second deliberately reversed:

| Request | Natural order | Reversed order |
|---|---|---|
| `/@vite/client` (199 KB) | **3,006 ms** | 32 ms |
| `/src/main.tsx` (**1.2 KB**) | **9,577 ms** | 1,827 ms |
| `/@react-refresh` (109 KB) | **1,934 ms** | 7 ms |
| `/src/pages/Home.tsx` (5.8 KB) | 3 ms | **9,049 ms** |
| everything else | 1–10 ms | 1–10 ms |
| **total** | **14,727 ms** | **15,081 ms** |

9.6 s for a 1.2 KB file is not transform; and moving that file later in the order moves the 9 s onto
whatever now goes first, while the total stays put. So it is Vite's cold pipeline — plugin container,
transformer init, module-graph setup — running at pod CPU speed. A normal Vite pays this in a few
hundred milliseconds.

**It is payable off the visible path, but that buys nothing.** Warming the whole entry graph with
plain `fetch()` costs **11,627 ms** and the subsequent navigation is then **349 ms** — the work simply
moves, it does not shrink, and firing all 12 requests in parallel (11.6 s) is no faster than the
browser's own serial waterfall (10.9 s), because the pod serialises them anyway. **No pre-warm was
shipped**: it is real complexity on the boot path for a measured saving of zero.

⚠️ It is **not** the dep cache (§5 removes ~2.6 s of it and the remaining ~13 s is unchanged with the
cache present or absent), not the deps themselves (the restored `deps/` holds React only — Babylon
stays in the lazy `/play` chunk, correctly), and not our config. It is charged **once per pod**, and a
page reload builds a new pod, so every reload pays it.

The honest summary for anyone comparing against WebContainers: **first paint into a fresh pod is ~13–15 s
and every subsequent load in that pod is ~300 ms.** The overlay in §6 exists precisely because that
first number cannot currently be argued down from our side.

### 9. Profiled to the mechanism (2026-08-01) — chatty synchronous cross-thread RPC

§8 stopped at "one-time pod init" and concluded *vendor problem, go talk to them*. **That conclusion
was premature and the reasoning behind it was wrong**: it mistook *where the time goes* for *what is
slow*, and it assumed the code was a black box. It is not. The package ships its **full TypeScript
source** (`files: ["src","dist"]` — 221 `.ts` files under `node_modules/@scelar/nodepod/src/`), the
repo is public at `github.com/R1ck404/Nodepod`, and the licence is **MIT + Commons Clause** (not plain
MIT as previously recorded here): MIT grants modification, Commons Clause only forbids reselling
Nodepod itself. Author's own words: *"Use it in anything, just don't resell nodepod itself."*

**A Chrome trace of the cold load, aggregated over the hot worker thread (72,290 complete events):**

| Worker event | Total | Count |
|---|---|---|
| `RunTask` | 6,862 ms | 17,862 |
| `v8.callFunction` | 6,546 ms | 13,174 |
| **`HandlePostMessage`** | **4,160 ms** | **7,050** |
| `RunMicrotasks` | 4,061 ms | 237 |
| `FunctionCall` | 2,502 ms | 13,175 |
| all GC (`MinorGC` + `MajorGC` + scavenger) | ~110 ms | — |
| `EvaluateScript` / `v8.run` | 74 ms / 61 ms | 1 / 1 |

**It is not compilation and it is not GC** — both are rounding errors. It is **~7,000 cross-thread
messages**. `src/threading/lazy-fs-client.ts` says why in its own header: *"Synchronous fs proxy client
for lean spawn mode. The process worker blocks on a SAB + `Atomics.wait` round-trip to the main
thread"* — **one `postMessage` per filesystem call**. Vite's cold start resolves modules by stat-ing
and reading thousands of candidate paths, and each one is a blocking round trip.

**Three fixes were tried against the real number and all three measured nothing.** Recording them so
nobody re-runs them:

| Attempt | Rationale | Result |
|---|---|---|
| Raise the worker transform cache 512 → 32,768 entries, 24 MB → 512 MB | `getWorkerTransformCache()` is a hardcoded singleton LRU; a Vite graph plausibly thrashes it | 13,597 → **14,819 ms** (worse/noise) |
| `Nodepod.boot({ memory: { transformCacheSize } })` | it is a documented public option | ✗ **cannot work** — it sizes the *main-thread* `MemoryHandler` cache, and `memoryStats()` says outright *"main thread no longer runs a ScriptEngine"*. The cache that matters is the worker singleton, which takes no options |
| `spawnSnapshot: 'full'` | `'lean'` (the default whenever SAB exists — i.e. always for us) excludes `node_modules` from spawn snapshots and hydrates lazily over exactly that fs proxy | 13,597 → **13,471 ms** (nothing). Plumbing verified at `sdk/nodepod.ts:320-323`, so the option really was applied |

⚠️ **The `transformCacheSize` one is the lesson.** It is a real, documented, type-checked boot option
that reads exactly like the fix, and setting it would have changed nothing while looking like
diligence — the kind of change that gets shipped, believed, and defended. It only fell over because the
number was measured afterwards.

**Where that leaves it.** The remaining cost is architectural: a synchronous per-fs-call RPC between
the process worker and the main thread. Shrinking it means batching those calls, or serving them from
the SAB-backed `SharedVFS` (`src/threading/shared-vfs.ts`, allocated lazily today) instead of a
round-trip each. That is a change inside Nodepod's threading layer, not a knob — **so it is still a
patch or an upstream contribution, but now with a named mechanism, a profile and three eliminated
non-fixes attached, which is what makes it a real conversation rather than a bug report.**

### 10. The preview assembled on screen, and the cause was SNAPSHOT RESTORE (2026-08-01)

Reported as *"the logo displays 1 or 2 seconds later than the text of `Home.tsx`"*. Real, measured, and
**nothing to do with any commit** — it reproduces identically on the commit before this session's work.

The mechanism is the §9 RPC chattiness wearing a second hat. A pod restoring a persisted snapshot
writes the whole filesystem back through the same synchronous bridge, and the dev server binds
**before that finishes** — so React is already rendering while files are still streaming in. The text
has what it needs; `src/assets/babylon.png` queues behind the remaining restore.

| run | pod snapshot | text (FCP) | logo fetch | fully rendered |
|---|---|---|---|---|
| after clearing the pod caches | **none** | 16,217 ms | **8 ms** | 16.2 s |
| immediately after | **restored** | 13,191 ms | **1,892 ms** | **15.0 s** |

⚠️ **The snapshot is not a regression — it is a 1.2 s WIN that changed the SHAPE of the wait.** It pulls
first paint 3 s forward and the image only 1.2 s, and the gap between those two gains is what the user
sees. Anyone reading "1.8 s late" as "snapshots made it slower" has it backwards and will delete a
working optimisation.

**Three ways this investigation went wrong, all worth copying:**

1. **A confounded A/B nearly buried it.** Baseline samples measured with four tabs open — each running
   its own pod — produced 9.5 s and 12.8 s, which "proved" the delay was pre-existing variance. It was
   contention I had created. **A performance A/B with more than one sandbox alive is not a measurement.**
2. **Clearing the caches "fixed" it, and that was the strongest clue, not the fix.** The next run was
   slow again. The cleared run was fast *because it had no snapshot to restore* — the fix and the cause
   were the same fact seen from opposite sides.
3. **The user said it three times before it was believed.** Same lesson as `waitForMountVisible`: the
   report was accurate and the measurements were wrong.

**Fixed at the overlay** (`shouldRevealPreview`, `preview-busy.ts`): the cover came down on the iframe's
`load` event, which fires before React has rendered — so it was uncovering a page that was still
assembling. It now waits for the page to be COMPLETE (no outstanding images, quiet for 250 ms), bounded
by a 4 s ceiling, and degrades to revealing at `load` when the document is cross-origin and cannot be
inspected. Measured after: overlay reveals **375 ms after the logo lands** instead of **51 ms before the
text paints**; a warm load never shows the overlay at all.

⚠️ **This is NOT the linger that was built and reverted the same day.** That one held the overlay after
the preview was genuinely READY, to make a digit look nicer, and it delayed the user's game for
cosmetics. This one covers a page that is visibly incomplete, which is the overlay's actual job. The
distinction is *ready* vs *complete*, and it is the whole difference between the two changes.

## Still owed

- 🔴 **The ~15 s cold-pod first paint — profiled to its mechanism in §9, still the top open number.**
  It is **~7,000 synchronous per-fs-call `postMessage` round-trips** between the process worker and the
  main thread (`src/threading/lazy-fs-client.ts`), not compilation and not GC. The fix is batching
  those calls or serving them from the SAB-backed `SharedVFS` — a change in Nodepod's threading layer,
  deliverable as a `pnpm patch` against `src/` (we have the full TypeScript source) and offerable
  upstream. ⚠️ **Read §9's table of three eliminated non-fixes before touching this**, especially
  `memory.transformCacheSize`: it is a documented public option that reads exactly like the fix, is
  type-checked, and provably cannot work. **Every change here is measured against the cold number or
  it does not ship** — a pre-warm and two cache knobs each looked like progress and each saved zero.
- **A build turn against a live model, and publish → `/play`.** The creation path is driven end to
  end; the generation path is not. `type="file"` artifact writes go through `recordAgentWrite` and the
  same watcher that defect 2 broke, so it is the next thing to check, not an assumed pass.
- **Vendoring beyond the exact npm pin.** The dependency is exact-pinned and the assets are copied with
  a byte-identity drift guard, but no in-tree copy exists yet.
- A memory-ceiling check. Nodepod documents a soft budget and exposes `memoryStats()`; our projects
  carry an 8 MB binary payload plus a 12.2 MB Toolkit bundle, so the ceiling matters and is unmeasured.
- Tab completion in the terminal, and cursor editing on a wrapped line — both named above.

**Closed by the 2026-07-31 live drive** (kept so nobody re-opens them): the fresh-pod re-measurement
(§7), and the terminal, which was driven in the real workbench — `echo`, `|`, `&&`, `||`, `>` with
read-back, `$( )`, `grep`, `wc`, `cd` persisting across commands with the prompt tracking it
(`~ $` → `~/src $` → `~ $`), ↑-history recall executing the recalled line, Ctrl-U, and backspace
(`echo abcXX` + 2×⌫ ran as `echo abc`). No defects. ⚠️ One trap worth remembering: the **"Bolt
Terminal" tab is the dev-server process**, so keystrokes there go to Vite's stdin and appear to do
nothing — a user terminal (the `+` tab) is the one to drive. That cost a detour and briefly looked
like a broken shell.

## The lockfile stays usable outside Nodepod (2026-12-11, `app/lib/sandbox/honest-lockfile.ts`)

Nodepod's npm writes each package it installs into `package-lock.json` as `{ version, resolved, dependencies }` only
(`writeNpmPackageLock` in @codewrx/nodepod-workspace), dropping `integrity`, `bin`, `optionalDependencies`, `os` and
`cpu`. Real npm trusts a lockfile completely, so a project opened from the projects folder, a ZIP or a GitHub clone
installed without `node_modules/.bin` (`vite: command not found`) and without its platform's native packages
(measured on an App Builder Unreal project: 1 of 483 entries kept `bin`, none kept `integrity`).

The provider therefore wraps every package-manager command, through `spawn` and through the interactive shell, with
a lockfile guard. After the command, a lockfile that turned lossy is put back to the honest bytes it had before, or
removed when it had none. Every path out of the sandbox (the disk mirror, Export ZIP, GitHub push) then carries either
the starter's complete lockfile or none, and real npm installs either one correctly. An honest lockfile that lacks a
dependency the agent just added is still correct for `npm install`, which adds the entry; only `npm ci` would refuse
it. The real fix belongs in the fork's lockfile writer; the guard stays harmless once the fork writes complete entries,
because it acts only on a lockfile with a registry entry missing its `integrity`.
