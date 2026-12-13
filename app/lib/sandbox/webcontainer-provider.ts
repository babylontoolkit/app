/**
 * The WebContainer implementation of {@link SandboxProvider} (SPEC §8, `spec/sandbox-seam.md`).
 *
 * This is the ONLY module in the app that is allowed to know WebContainer exists, besides the boot
 * module it wraps (`~/lib/webcontainer`) and upstream's own StackBlitz auth/connect files.
 * `sandbox-seam.spec.ts` enforces that as a default-deny source scan.
 *
 * It is deliberately a thin delegation rather than a reimplementation: WebContainer is the runtime
 * we ship today and this refactor must be behaviour-preserving. The translation it does perform is
 * exactly the part worth naming — `internal.watchPaths` and `internal.textSearch` are `@unstableInternal`
 * in StackBlitz's own type definitions, i.e. the two calls most likely to break under us and the two
 * a server provider implements completely differently. Everything else passes straight through.
 */
import type { FileSystemTree, WebContainer } from '@webcontainer/api';
import { buildLocalHostScript } from '~/lib/webcontainer/local-host-script';
import { createScopedLogger } from '~/utils/logger';
import { SandboxUnavailableError, type SandboxFailureReason } from './errors';
import type {
  SandboxCapabilities,
  SandboxFileTree,
  SandboxProcess,
  SandboxProvider,
  SandboxSpawnOptions,
  SandboxTextSearchOptions,
  SandboxTextSearchProgress,
  SandboxWatchEvent,
  SandboxWatchOptions,
} from './types';
import {
  VITE_CACHE_DATABASES,
  createViteCacheCarrier,
  openViteCacheStore,
  viteCacheFsFromTypedReaddir,
} from './vite-cache';
import type { ViteCacheStore } from './vite-cache';

/**
 * WebContainer does the first three. Stated as a constant rather than inlined so the contrast with
 * a server provider is a one-line diff in a readable place.
 *
 * `clearPort` is false BECAUSE it is unneeded, not because it is unimplementable: a WebContainer
 * dies with the tab, so no port can be inherited from a previous page session. (A dev server does
 * survive SPA navigation within one page — creating a project right after another in the same tab
 * keeps upstream's long-standing behaviour: the old server keeps serving the newly-mounted files.)
 */
export const WEBCONTAINER_CAPABILITIES: SandboxCapabilities = {
  terminal: true,
  textSearch: true,
  watch: true,
  clearPort: false,

  /*
   * WebContainer's Node is itself WebAssembly; there is no dlopen and no `.node` to load. Rolldown
   * carries a WebContainer-only fallback that pnpm-installs its WASM binding into /tmp — gated on
   * `process.versions.webcontainer`, so it never fires anywhere else — but declaring the truth here
   * costs nothing and means an import stops depending on a vendor's private escape hatch.
   */
  nativeAddons: false,

  /** `setPreviewScript` is a first-class WebContainer API — this is the provider it was built against. */
  previewScript: true,
};

/**
 * The scripts this app injects into every preview document, by name.
 *
 * `inspector` is the element picker (`public/inspector-script.js`, installed by the boot module);
 * `local-host` sends foreign-port loopback requests to the user's machine (`~/lib/webcontainer/local-host-script`,
 * installed by the provider, D6); `agent` is the dev-tools channel (`lib/preview/agent-script.ts`, installed
 * through the seam's `setPreviewScript`).
 */
export type PreviewScriptName = 'inspector' | 'local-host' | 'agent';

/**
 * The order the scripts run in a preview document: the inspector, the local-host rule, then the agent.
 *
 * The local-host rule runs before the agent so the agent's `fetch`/XHR wrappers sit OUTSIDE it and still
 * see — and report — the URL the game asked for, not the rewritten one.
 */
const PREVIEW_SCRIPT_ORDER: readonly PreviewScriptName[] = ['inspector', 'local-host', 'agent'];

/** The one container call the composer needs, so a test can stand in a fake. */
export interface PreviewScriptTarget {
  setPreviewScript(source: string): Promise<void>;
}

/**
 * Holds every named preview script for one container and installs them together (decision D4).
 *
 * WebContainer has ONE preview-script slot, and its d.ts says only "Set a custom script…" — it does not
 * promise whether a second `setPreviewScript` replaces or appends. Two installers used to call it in
 * turn (the inspector at boot, then the agent channel), so which one survived depended on that
 * unpromised answer. Every change now re-installs the full set, joined in a fixed order, so the answer
 * no longer matters: replace and append both end with both scripts present exactly once.
 */
export class PreviewScriptComposer {
  /** The current source of each installed script. */
  readonly #sources = new Map<PreviewScriptName, string>();

  /** The container whose single slot this composer owns. */
  readonly #target: PreviewScriptTarget;

  /**
   * @param target - The container (or a test double) whose preview-script slot is filled.
   * @param defaults - Parts present from the start, installed with the first {@link set} rather than on their own.
   */
  constructor(target: PreviewScriptTarget, defaults: Partial<Record<PreviewScriptName, string>> = {}) {
    this.#target = target;

    for (const name of PREVIEW_SCRIPT_ORDER) {
      const source = defaults[name];

      if (source !== undefined) {
        this.#sources.set(name, source);
      }
    }
  }

  /**
   * Sets (or replaces) one named script, then installs the whole set in one call.
   *
   * @param name - Which script this is; installing the same name again replaces only that part.
   * @param source - The script's JavaScript source. Each one is already self-contained (an IIFE).
   */
  async set(name: PreviewScriptName, source: string): Promise<void> {
    this.#sources.set(name, source);
    await this.#target.setPreviewScript(this.compose());
  }

  /**
   * The joined source, in {@link PREVIEW_SCRIPT_ORDER}.
   *
   * A `;` line between parts keeps one script's missing trailing semicolon from merging it into the
   * next, and each part is labelled so a preview's DevTools shows which script a line belongs to.
   *
   * @returns The single source the container's slot receives.
   */
  compose(): string {
    const parts: string[] = [];

    for (const name of PREVIEW_SCRIPT_ORDER) {
      const source = this.#sources.get(name);

      if (source !== undefined) {
        parts.push(`/* codewrx preview script: ${name} */\n${source}`);
      }
    }

    return parts.join('\n;\n');
  }
}

/** One composer per container, so the boot module and the provider share the same slot owner. */
const composers = new WeakMap<PreviewScriptTarget, PreviewScriptComposer>();

/**
 * The composer that owns `container`'s preview-script slot, created on first use.
 *
 * Exported for the boot module (`~/lib/webcontainer`), which installs the inspector before the
 * provider object exists. No caller sets the container's script directly any more.
 *
 * @param container - The booted container.
 * @returns Its single composer.
 */
export function previewScriptsFor(container: PreviewScriptTarget): PreviewScriptComposer {
  let composer = composers.get(container);

  if (!composer) {
    // The local-host rule is part of every preview from the first install (D6); ports join it as they open.
    composer = new PreviewScriptComposer(container, { 'local-host': buildLocalHostScript([]) });
    composers.set(container, composer);
  }

  return composer;
}

const logger = createScopedLogger('webcontainer-provider');

/** How long a boot may take before the boot screen says it failed, in milliseconds. */
export const WEBCONTAINER_BOOT_DEADLINE_MS = 60_000;

/** What the user is told for each named cause. Each sentence names the cause and what to do. */
const BOOT_FAILURE_SENTENCES: Record<SandboxFailureReason, string> = {
  'browser-unsupported':
    'The workspace could not start: this browser cannot run it (browser-unsupported). Open the App Builder in a current Chrome, Edge or Firefox.',
  'not-isolated':
    'The workspace could not start: this page is not cross-origin isolated (not-isolated). The server must send Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy headers; reload, and if it persists tell the site operator.',
  'storage-blocked':
    'The workspace could not start: the browser blocked the storage it needs (storage-blocked). Allow third-party cookies and site data for this site, then try again.',
  'licence-rejected':
    "The workspace could not start: the WebContainer licence was refused (licence-rejected). Check VITE_WEBCONTAINER_CLIENT_ID and that this site is in the licence's Allowed sites.",
  'boot-failed': 'The workspace could not start (boot-failed).',
};

/** Message fragments that identify each cause. Matched case-insensitively against the rejection. */
const BOOT_FAILURE_PATTERNS: ReadonlyArray<[SandboxFailureReason, RegExp]> = [
  ['not-isolated', /crossoriginisolated|sharedarraybuffer|cross-origin isolat/i],
  ['licence-rejected', /auth-failed|need-auth|invalid_client|unauthori[sz]ed|\b401\b/i],
  ['storage-blocked', /third-party|cookies?|storage|securityerror|indexeddb/i],
  ['browser-unsupported', /not supported|unsupported|webassembly|serviceworker/i],
];

/** What the browser can tell about itself at the moment a boot fails. */
export interface BootEnvironment {
  /** `self.crossOriginIsolated` — false means SharedArrayBuffer is unavailable and no boot can work. */
  crossOriginIsolated: boolean;
}

/**
 * The text of a rejection, whatever was thrown — an `Error`, an `auth.init` failure object or a string.
 *
 * @param error - The rejection.
 * @returns Its message, or an empty string when it carries none.
 */
function rejectionText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (error && typeof error === 'object') {
    const fields = error as { status?: unknown; error?: unknown; description?: unknown };
    return [fields.status, fields.error, fields.description].filter((part) => typeof part === 'string').join(' ');
  }

  return '';
}

/**
 * Turns any WebContainer boot or `auth.init` rejection into ONE named, retryable failure.
 *
 * A raw rejection used to reach the open path unclassified, which treats an unknown error as "warn and
 * carry on" — so the boot screen cleared over an empty workbench with no sentence. Every boot failure
 * is now a {@link SandboxUnavailableError} the boot screen renders with Retry.
 *
 * @param error - The rejection (already a `SandboxUnavailableError` passes through unchanged).
 * @param environment - What the page knows about itself; a non-isolated page is `not-isolated` whatever the message.
 * @returns The named failure.
 */
export function classifyWebContainerBootFailure(error: unknown, environment: BootEnvironment): SandboxUnavailableError {
  if (error instanceof SandboxUnavailableError) {
    return error;
  }

  const text = rejectionText(error);
  const matched = BOOT_FAILURE_PATTERNS.find(([, pattern]) => pattern.test(text));
  const reason: SandboxFailureReason = environment.crossOriginIsolated
    ? (matched?.[0] ?? 'boot-failed')
    : 'not-isolated';
  const sentence = BOOT_FAILURE_SENTENCES[reason];
  const message = reason === 'boot-failed' && text ? `${sentence} ${text}` : sentence;

  return new SandboxUnavailableError(message, { retryable: true, reason });
}

/**
 * Runs `start` and rejects with a named `boot-failed` if it has not settled within the deadline.
 *
 * A WebContainer boot waits on a cross-origin iframe; when that iframe never answers (a blocked
 * StackBlitz host, a stalled network) the promise never settles and the boot screen would spin
 * forever. The deadline turns "forever" into a failure with Retry.
 *
 * @param start - Starts the boot.
 * @param deadlineMs - The deadline in milliseconds (default {@link WEBCONTAINER_BOOT_DEADLINE_MS}).
 * @returns The boot's result.
 * @throws {SandboxUnavailableError} `boot-failed` when the deadline passes first.
 */
export function bootWithinDeadline<T>(
  start: () => Promise<T>,
  deadlineMs: number = WEBCONTAINER_BOOT_DEADLINE_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const seconds = Math.round(deadlineMs / 1000);
      reject(
        new SandboxUnavailableError(
          `${BOOT_FAILURE_SENTENCES['boot-failed']} The runtime did not answer within ${seconds} seconds.`,
          { retryable: true, reason: 'boot-failed' },
        ),
      );
    }, deadlineMs);

    start().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The project root as WebContainer's filesystem names it.
 *
 * 🔴 Not `container.workdir`: the filesystem is ROOTED at the project, so every path is taken relative
 * to it — `readdir('/home/project/node_modules')` looks for `/home/project/home/project/node_modules`
 * and fails. Handing the dep cache the workdir made it find nothing, ever (T10, measured live).
 */
const WEBCONTAINER_FS_ROOT = '.';

/** The shell this provider declares; a spawn of it is the terminal or the agent's shell. */
const WEBCONTAINER_SHELL_COMMAND = '/bin/jsh';

/** Options a test passes to stand in for the browser store and the capture timing. */
export interface WebContainerProviderOptions {
  /** Where Vite's optimized dependencies are kept between page loads — see `vite-cache.ts`. */
  openViteCache?: () => Promise<ViteCacheStore | undefined>;
  viteCaptureTimeoutMs?: number;
  viteCapturePollMs?: number;
}

/**
 * Runs a check before each command line a shell is sent, then forwards the line.
 *
 * WebContainer runs `npm install` and `npm run dev` inside one long-lived `jsh`, so the moment a
 * command starts is the moment its line is submitted — a chunk carrying a newline. Keystrokes with
 * no newline pass straight through. Chunks stay in order, because a stream's sink writes one chunk
 * at a time.
 *
 * @param process - The shell process.
 * @param beforeCommand - Runs before a line is forwarded; must not reject.
 * @returns The same process, with its input gated.
 */
export function gateCommandLines(process: SandboxProcess, beforeCommand: () => Promise<void>): SandboxProcess {
  const writer = process.input.getWriter();

  const input = new WritableStream<string>({
    async write(chunk) {
      if (chunk.includes('\n') || chunk.includes('\r')) {
        await beforeCommand();
      }

      await writer.write(chunk);
    },
    close: () => writer.close(),
    abort: (reason) => writer.abort(reason),
  });

  return {
    exit: process.exit,
    output: process.output,
    input,
    kill: () => process.kill(),
    resize: (dimensions) => process.resize(dimensions),
  };
}

/**
 * Wraps a booted container as the seam's {@link SandboxProvider}.
 *
 * @param container - The booted container.
 * @param options - Test seams for the Vite dep cache; the defaults use the browser's IndexedDB.
 * @returns The provider every store talks to.
 */
export function createWebContainerProvider(
  container: WebContainer,
  options: WebContainerProviderOptions = {},
): SandboxProvider {
  const previewScripts = previewScriptsFor(container);
  followContainerPorts(container, previewScripts);

  /*
   * Vite's optimized dependencies, carried across page loads (`vite-cache.ts`, D8). A WebContainer
   * boots empty on every load, so without this every reload re-optimizes BabylonJS from scratch.
   * Restored before a command line runs once `node_modules` exists; captured once Vite has finished.
   */
  const viteCache = createViteCacheCarrier({
    fs: viteCacheFsFromTypedReaddir(container.fs),
    workdir: WEBCONTAINER_FS_ROOT,
    openStore: options.openViteCache ?? (() => openViteCacheStore(VITE_CACHE_DATABASES.webcontainer)),
    captureTimeoutMs: options.viteCaptureTimeoutMs,
    capturePollMs: options.viteCapturePollMs,
  });
  container.on('server-ready', () => viteCache.captureWhenReady());

  return {
    capabilities: WEBCONTAINER_CAPABILITIES,

    /*
     * The dev-tools channel (`lib/preview/protocol.ts`). The seam's one-script call maps to the
     * `agent` name, so it can never displace the inspector the boot module installed (D4).
     */
    async setPreviewScript(script: string) {
      await previewScripts.set('agent', script);
    },

    /*
     * A WebContainer dies with the tab; every page load boots an empty filesystem. `false` is what
     * makes the mount path write in the project's folder or local checkpoint — here that restore IS the
     * project, not an overwrite of one.
     */
    bootRestoredFilesystem: false,

    /**
     * WebContainer ships its own shell, `jsh`, which announces interactivity with an OSC escape.
     * Both values are WebContainer-specific and lived hardcoded in `shell.ts` until a second
     * provider turned that into a terminal printing `/bin/jsh: No such file or directory`.
     */
    shell: { command: WEBCONTAINER_SHELL_COMMAND, args: ['--osc'], readyOsc: 'interactive' },

    /*
     * A getter, not a captured value: `workdir` is a getter on WebContainer too, and every path in
     * the app is rebased against it. Snapshotting it here would be correct today and silently wrong
     * for any provider whose sandbox is created lazily or moves between hosts.
     */
    get workdir(): string {
      return container.workdir;
    },

    fs: container.fs,

    async mount(tree: SandboxFileTree, options?: { mountPoint?: string }): Promise<void> {
      await container.mount(tree as FileSystemTree, options);
    },

    async spawn(command: string, args: string[] = [], spawnOptions?: SandboxSpawnOptions): Promise<SandboxProcess> {
      if (command === WEBCONTAINER_SHELL_COMMAND) {
        return gateCommandLines(await container.spawn(command, args, spawnOptions), viteCache.ensureRestored);
      }

      await viteCache.ensureRestored();

      return container.spawn(command, args, spawnOptions);
    },

    watchPaths(options: SandboxWatchOptions, callback: (events: SandboxWatchEvent[]) => void): () => void {
      return container.internal.watchPaths(options, callback);
    },

    onServerReady(listener: (port: number, url: string) => void): () => void {
      return container.on('server-ready', listener);
    },

    onPort(listener: (port: number, type: 'open' | 'close', url: string) => void): () => void {
      return container.on('port', listener);
    },

    async textSearch(
      query: string,
      options: SandboxTextSearchOptions,
      onProgress: SandboxTextSearchProgress,
    ): Promise<void> {
      // The Map of results is discarded: every caller consumes matches incrementally via onProgress.
      await container.internal.textSearch(query, options, onProgress);
    },

    teardown(): void {
      container.teardown();
    },
  };
}

/**
 * Keeps the local-host rule told which ports the container serves, so a request to one of them is never
 * sent to the machine (D6). A preview loaded before a port opened keeps its older list until it reloads.
 *
 * @param container - The booted container.
 * @param previewScripts - Its composer.
 */
function followContainerPorts(container: WebContainer, previewScripts: PreviewScriptComposer): void {
  const openPorts = new Set<number>();

  container.on('port', (port: number, type: 'open' | 'close') => {
    const changed = type === 'open' ? !openPorts.has(port) : openPorts.has(port);

    if (!changed) {
      return;
    }

    if (type === 'open') {
      openPorts.add(port);
    } else {
      openPorts.delete(port);
    }

    const servedPorts = [...openPorts].sort((left, right) => left - right);

    previewScripts.set('local-host', buildLocalHostScript(servedPorts)).catch((error: unknown) => {
      logger.warn(`Could not update the preview's local-host rule for ports ${servedPorts.join(', ')}`, error);
    });
  });
}

/**
 * Sets one named preview script on a container through its composer (D4).
 *
 * @param container - The booted container.
 * @param name - Which script.
 * @param source - Its source; replaces any earlier source under the same name.
 */
export async function setNamedPreviewScript(
  container: PreviewScriptTarget,
  name: PreviewScriptName,
  source: string,
): Promise<void> {
  await previewScriptsFor(container).set(name, source);
}
