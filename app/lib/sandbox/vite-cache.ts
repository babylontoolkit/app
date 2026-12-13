/**
 * Carrying Vite's optimized dependencies across sandboxes (`spec/sandbox-nodepod.md`,
 * `spec/sandbox-webcontainer.md`).
 *
 * Both browser runtimes use it: Nodepod and WebContainer each boot an empty filesystem on every page
 * load, so each would otherwise re-optimize from scratch on every reload. Each keeps its own IndexedDB
 * database ({@link VITE_CACHE_DATABASES}) — a dep cache built by one runtime's Node is never handed
 * to the other's.
 *
 * 🔴 **This is the 17.1 s cold first paint.** Two numbers were measured on the real AppTemplate and
 * both are real: **0.5 s** to first paint against an already-warm Vite, and **17.1 s** on the first
 * load of a fresh pod. The gap is almost entirely Vite's dependency optimization — Babylon plus the
 * Toolkit is a very large module graph — and Nodepod's own snapshot cache does not close it, because
 * it snapshots `node_modules` at the end of `npm install` and `node_modules/.vite/deps` does not
 * exist yet at that moment. On a warm boot the install is a no-op ("added 0 packages"), so it never
 * re-snapshots either. The optimized deps were therefore recomputed from scratch on every single
 * page load, forever.
 *
 * So we persist that one directory ourselves, keyed by the project's dependency set, and put it back
 * before the dev server starts.
 *
 * **Restoring a stale cache is safe by construction, and that is the whole reason this is allowed to
 * be approximate.** Vite writes `deps/_metadata.json` with a hash of its own inputs (lockfile, config,
 * the resolved dependency list) and re-optimizes whenever that hash does not match what it finds. Our
 * key is therefore an OPTIMIZATION, not a correctness boundary: get it wrong and Vite does exactly
 * what it does today. That is why the key can be a cheap synchronous hash of `package.json` rather
 * than a faithful reproduction of Vite's own — reproducing theirs would be a second implementation
 * of a rule we do not own, drifting silently the first time they change it.
 */

/** Where Vite keeps optimized deps, relative to the project root. */
export const VITE_CACHE_DIR = 'node_modules/.vite';

/**
 * The file Vite writes LAST, once optimization has actually finished.
 *
 * Its presence is the signal to capture. Capturing on "the dev server is up" instead would snapshot a
 * half-written directory — the server is ready long before the first request triggers optimization —
 * and a partial dep cache restored later is worse than none: Vite would find a metadata file, trust
 * it, and serve modules that are not there.
 */
export const VITE_CACHE_SENTINEL = `${VITE_CACHE_DIR}/deps/_metadata.json`;

/**
 * Skip persisting a dep cache larger than this.
 *
 * A ceiling exists because this writes to the user's browser storage on their machine, and an
 * unbounded write there is the same category of defect as an unbounded upload to our bucket
 * (`spec/spend-holes.md`) — it just bills a different person. A project whose optimized deps exceed
 * this simply keeps today's behaviour.
 */
export const VITE_CACHE_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The IndexedDB database each runtime keeps its dep caches in.
 *
 * Nodepod's name predates WebContainer's use of this module and is kept as it was, so every cache a
 * user already has stays readable. A runtime gets its own database because the two Nodes resolve
 * and bundle differently; sharing one would only ever restore a cache Vite then discards.
 */
export const VITE_CACHE_DATABASES = {
  nodepod: 'btk-nodepod-vite',
  webcontainer: 'btk-webcontainer-vite',
} as const;

const DB_VERSION = 1;
const STORE = 'deps';

/** A captured dep cache: project-relative path → bytes. */
export type ViteCacheFiles = Record<string, Uint8Array>;

/**
 * A cache key for one project's dependency set.
 *
 * Only `dependencies` and `devDependencies` are read, and their keys are SORTED — `package.json` is
 * rewritten by every `npm install` and its key order is not stable, so hashing the raw text would
 * miss the cache after an unrelated re-install. Anything unparseable returns `undefined`, which
 * disables the cache for that project rather than filing everything under one wrong key.
 *
 * `FORMAT` is part of the key so that changing what we capture invalidates every stored entry
 * without needing a migration — an old entry under a new format is simply never looked up.
 */
export function viteCacheKey(packageJsonText: string, format = 1): string | undefined {
  let parsed: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

  try {
    parsed = JSON.parse(packageJsonText);
  } catch {
    return undefined;
  }

  if (!parsed || typeof parsed !== 'object') {
    return undefined;
  }

  /*
   * The two lists are TAGGED, not merged. Moving a package between them changes what Vite pre-bundles
   * (a devDependency is not part of the optimized client graph the same way), so collapsing them
   * would hand two genuinely different projects the same key.
   */
  const entries = [
    ...Object.entries(parsed.dependencies ?? {}).map(([name, range]) => `dep:${name}@${String(range)}`),
    ...Object.entries(parsed.devDependencies ?? {}).map(([name, range]) => `dev:${name}@${String(range)}`),
  ].sort();

  if (entries.length === 0) {
    return undefined;
  }

  return `v${format}-${fnv1a(entries.join('\n'))}`;
}

/**
 * FNV-1a, 32-bit, as hex.
 *
 * Deliberately not `crypto.subtle.digest`: that is async, and this is consulted on the path that
 * decides whether to start a dev server. A collision here costs one dependency optimization, which
 * is exactly what happens today — see the module comment on why the key is an optimization.
 */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5;

  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, '0');
}

/** Total bytes in a captured cache — the value the ceiling is checked against. */
export function totalBytes(files: ViteCacheFiles): number {
  let sum = 0;

  for (const bytes of Object.values(files)) {
    sum += bytes.byteLength;
  }

  return sum;
}

export interface ViteCacheStore {
  get(key: string): Promise<ViteCacheFiles | undefined>;
  put(key: string, files: ViteCacheFiles): Promise<void>;
}

/**
 * Open the browser-side store, or `undefined` where there is none.
 *
 * Every failure path returns `undefined` rather than throwing. This is a cache: a private window
 * with IndexedDB disabled, a quota refusal, a corrupted database — all of them mean "no speed-up",
 * and none of them may stop a project from starting.
 */
export function openViteCacheStore(databaseName: string): Promise<ViteCacheStore | undefined> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(undefined);
  }

  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;

    try {
      request = indexedDB.open(databaseName, DB_VERSION);
    } catch {
      resolve(undefined);
      return;
    }

    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };

    request.onerror = () => resolve(undefined);
    request.onblocked = () => resolve(undefined);

    request.onsuccess = () => {
      const db = request.result;

      resolve({
        get: (key) =>
          new Promise((done) => {
            try {
              const read = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
              read.onsuccess = () => done((read.result as ViteCacheFiles | undefined) ?? undefined);
              read.onerror = () => done(undefined);
            } catch {
              done(undefined);
            }
          }),

        put: (key, files) =>
          new Promise((done) => {
            try {
              const tx = db.transaction(STORE, 'readwrite');
              tx.objectStore(STORE).put(files, key);
              tx.oncomplete = () => done();

              // A quota refusal is the expected failure here, and it is not an error worth raising.
              tx.onerror = () => done();
              tx.onabort = () => done();
            } catch {
              done();
            }
          }),
      });
    };
  });
}

/** One entry of a directory listing. */
export interface ViteCacheEntry {
  name: string;
  isDirectory: boolean;
}

/**
 * The filesystem this module needs — declared here, never imported from an SDK.
 *
 * Same seam rule as the providers: vendor types stay behind their own files, and declaring our own
 * means these functions are testable against a plain in-memory fake. `list` and `exists` rather than
 * `readdir` and `stat` because the two runtimes answer them differently — Nodepod has `stat`,
 * WebContainer has only a typed `readdir` — see {@link viteCacheFsFromStat} and
 * {@link viteCacheFsFromTypedReaddir}.
 */
export interface ViteCacheFs {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;

  /** A directory's entries; rejects when the directory does not exist. */
  list(path: string): Promise<ViteCacheEntry[]>;

  /** Whether a file or directory exists at the path. Never rejects. */
  exists(path: string): Promise<boolean>;
}

type StatResult = { isDirectory(): boolean } | { isDirectory: boolean };

function isDir(stat: StatResult): boolean {
  return typeof stat.isDirectory === 'function' ? stat.isDirectory() : Boolean(stat.isDirectory);
}

/** A filesystem that has `stat` — Nodepod's. */
export interface StatFileSystem {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<StatResult>;
}

/**
 * Adapts a filesystem with `stat` to {@link ViteCacheFs}.
 *
 * @param fileSystem - The runtime's filesystem.
 * @returns The cache's view of it; a failed `stat` answers "does not exist".
 */
export function viteCacheFsFromStat(fileSystem: StatFileSystem): ViteCacheFs {
  return {
    readFile: (path) => fileSystem.readFile(path),
    writeFile: (path, data) => fileSystem.writeFile(path, data),
    mkdir: (path, options) => fileSystem.mkdir(path, options),

    async list(path) {
      const names = await fileSystem.readdir(path);
      const entries: ViteCacheEntry[] = [];

      for (const name of names) {
        try {
          entries.push({ name, isDirectory: isDir(await fileSystem.stat(`${path}/${name}`)) });
        } catch {
          // An entry that vanished between the listing and its stat is simply not listed.
        }
      }

      return entries;
    },

    async exists(path) {
      try {
        await fileSystem.stat(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** A directory entry as a typed `readdir` reports it. */
export interface TypedDirectoryEntry {
  name: string;
  isDirectory(): boolean;
}

/** A filesystem with no `stat`, only `readdir(path, { withFileTypes: true })` — WebContainer's. */
export interface TypedReaddirFileSystem {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  readdir(path: string, options: { withFileTypes: true }): Promise<TypedDirectoryEntry[]>;
}

/**
 * Adapts a filesystem without `stat` to {@link ViteCacheFs}.
 *
 * Existence is read from the PARENT's listing: the paths this module asks about (`node_modules`, the
 * sentinel) sit in small directories, and listing one is cheaper than reading a file to prove it is
 * there.
 *
 * @param fileSystem - The runtime's filesystem.
 * @returns The cache's view of it.
 */
export function viteCacheFsFromTypedReaddir(fileSystem: TypedReaddirFileSystem): ViteCacheFs {
  return {
    readFile: (path) => fileSystem.readFile(path),
    writeFile: (path, data) => fileSystem.writeFile(path, data),

    async mkdir(path) {
      await fileSystem.mkdir(path, { recursive: true });
    },

    async list(path) {
      const entries = await fileSystem.readdir(path, { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }));
    },

    async exists(path) {
      const slash = path.lastIndexOf('/');
      const parent = slash > 0 ? path.slice(0, slash) : '/';
      const name = path.slice(slash + 1);

      try {
        const entries = await fileSystem.readdir(parent, { withFileTypes: true });
        return entries.some((entry) => entry.name === name);
      } catch {
        return false;
      }
    },
  };
}

/**
 * Read `node_modules/.vite` out of the pod, as project-relative paths.
 *
 * Returns `undefined` when the sentinel is absent — i.e. when optimization has not finished. See
 * {@link VITE_CACHE_SENTINEL} for why a half-written directory must never be captured.
 */
export async function captureViteCache(fs: ViteCacheFs, workdir: string): Promise<ViteCacheFiles | undefined> {
  if (!(await fs.exists(`${workdir}/${VITE_CACHE_SENTINEL}`))) {
    return undefined;
  }

  const files: ViteCacheFiles = {};

  const walk = async (rel: string): Promise<void> => {
    let entries: ViteCacheEntry[] = [];

    try {
      entries = await fs.list(`${workdir}/${rel}`);
    } catch {
      return;
    }

    for (const entry of entries) {
      const child = `${rel}/${entry.name}`;

      try {
        if (entry.isDirectory) {
          await walk(child);
        } else {
          files[child] = await fs.readFile(`${workdir}/${child}`);
        }
      } catch {
        // A file that vanished mid-walk simply is not part of this capture.
      }
    }
  };

  await walk(VITE_CACHE_DIR);

  return Object.keys(files).length > 0 ? files : undefined;
}

/**
 * Write a captured cache back into a pod. Returns how many files landed.
 *
 * 🔴 The sentinel is written LAST, for the same reason it is read first: if the write is interrupted
 * (a reload mid-restore), a directory with no `_metadata.json` makes Vite optimize from scratch —
 * correct, just slow. One with a metadata file and missing chunks makes Vite serve modules that do
 * not exist, which is a broken preview rather than a slow one.
 */
export async function restoreViteCache(fs: ViteCacheFs, workdir: string, files: ViteCacheFiles): Promise<number> {
  const sentinel = files[VITE_CACHE_SENTINEL];
  const paths = Object.keys(files).filter((path) => path !== VITE_CACHE_SENTINEL);
  const made = new Set<string>();
  let written = 0;

  const write = async (rel: string, bytes: Uint8Array) => {
    const abs = `${workdir}/${rel}`;
    const dir = abs.slice(0, abs.lastIndexOf('/'));

    if (!made.has(dir)) {
      made.add(dir);
      await fs.mkdir(dir, { recursive: true });
    }

    await fs.writeFile(abs, bytes);
    written += 1;
  };

  for (const path of paths) {
    await write(path, files[path]);
  }

  if (sentinel) {
    await write(VITE_CACHE_SENTINEL, sentinel);
  }

  return written;
}

/** How long to keep watching for Vite to finish optimizing, once a server is up. The real starter took ~17 s. */
export const VITE_CAPTURE_TIMEOUT_MS = 180_000;

/** How often to look for the sentinel while watching. */
export const VITE_CAPTURE_POLL_MS = 1_000;

export interface ViteCacheCarrierOptions {
  /** The sandbox's filesystem, as this module sees it. */
  fs: ViteCacheFs;

  /** The project root inside the sandbox. */
  workdir: string;

  /** Opens the runtime's store — `undefined` where there is none. */
  openStore(): Promise<ViteCacheStore | undefined>;

  captureTimeoutMs?: number;
  capturePollMs?: number;
}

/** Carries one sandbox's dep cache: put back before Vite starts, kept once Vite has optimized. */
export interface ViteCacheCarrier {
  /** Restores a stored cache, at most once per sandbox. Call before each command; never rejects. */
  ensureRestored(): Promise<void>;

  /** Starts watching for Vite to finish optimizing, then stores what it wrote. Call on server-ready. */
  captureWhenReady(): void;
}

/**
 * Builds the restore-and-capture pair one sandbox needs.
 *
 * @param options - The sandbox's filesystem, root and store.
 * @returns The carrier; every failure inside it means "no speed-up", never a failed start.
 */
export function createViteCacheCarrier(options: ViteCacheCarrierOptions): ViteCacheCarrier {
  const { fs, workdir, openStore } = options;
  const captureTimeoutMs = options.captureTimeoutMs ?? VITE_CAPTURE_TIMEOUT_MS;
  const capturePollMs = options.capturePollMs ?? VITE_CAPTURE_POLL_MS;
  const sentinelPath = `${workdir}/${VITE_CACHE_SENTINEL}`;

  const cacheKey = async (): Promise<string | undefined> => {
    try {
      return viteCacheKey(new TextDecoder().decode(await fs.readFile(`${workdir}/package.json`)));
    } catch {
      // No package.json yet — the mount has not happened. Nothing to key on, and nothing to restore.
      return undefined;
    }
  };

  /*
   * 🔴 **The timing is the whole trick, and it is why this is not simply done at boot.** The cache
   * only helps if it is in place BEFORE Vite starts, and `node_modules` only exists AFTER
   * `npm install` has run — so there is no single moment at boot when both are true. Instead this is
   * checked before each command until it fires: the install finds no `node_modules` and does
   * nothing, and the `npm run dev` that follows finds one and restores. No command sniffing.
   *
   * It is skipped when the sandbox ALREADY has optimized deps — a warm sandbox whose own cache is
   * newer than ours, and overwriting it would be the `bootRestoredFilesystem` mistake in miniature.
   */
  let restoreAttempted = false;

  const ensureRestored = async (): Promise<void> => {
    if (restoreAttempted) {
      return;
    }

    try {
      if (!(await fs.exists(`${workdir}/node_modules`))) {
        return;
      }

      restoreAttempted = true;

      if (await fs.exists(sentinelPath)) {
        return;
      }

      const key = await cacheKey();
      const store = key ? await openStore() : undefined;
      const files = key && store ? await store.get(key) : undefined;

      if (files) {
        await restoreViteCache(fs, workdir, files);
      }
    } catch {
      // A cache must never stop a project from starting; the worst case is the behaviour we had.
    }
  };

  /*
   * Watches for the sentinel rather than capturing on server-ready: the dev server is up long before
   * the first request triggers optimization, so capturing then would store a half-written directory.
   */
  let captureStarted = false;

  const captureWhenReady = (): void => {
    if (captureStarted) {
      return;
    }

    captureStarted = true;

    void (async () => {
      const deadline = Date.now() + captureTimeoutMs;

      try {
        while (Date.now() < deadline) {
          if (await fs.exists(sentinelPath)) {
            const key = await cacheKey();
            const store = key ? await openStore() : undefined;

            if (!store || !key) {
              return;
            }

            const files = await captureViteCache(fs, workdir);

            if (files && totalBytes(files) <= VITE_CACHE_MAX_BYTES) {
              await store.put(key, files);
            }

            return;
          }

          await new Promise((resolve) => setTimeout(resolve, capturePollMs));
        }
      } catch {
        // As above: no speed-up next time is the whole cost.
      }
    })();
  };

  return { ensureRestored, captureWhenReady };
}
