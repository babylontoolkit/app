/**
 * Load a game platform's starter from a LOCAL folder into the template store, pinned (SPEC §4.4).
 *
 *   pnpm templates:load                     # every platform, from ../StarterProjects/<repo name>
 *   pnpm templates:load unity               # one platform, from ../StarterProjects/UnityTemplate
 *   pnpm templates:load threejs <folder>    # one platform, from any folder
 *
 * It is the local twin of the admin console's Promote, and either can follow the other: both re-point the
 * same pin, so the last one run wins. Promote takes what is pushed to GitHub; this takes what is on disk,
 * uncommitted changes included.
 *
 * Run from AgentWorkspace with plain Node 24 (its built-in TypeScript type stripping — no tsx, no
 * build step). It reads the folder the way a GitHub zipball would arrive (leaving out `node_modules`,
 * `.git`, `dist`, `dist-server`, `.env` / `.env.local` and OS / build litter), builds the same `TemplateFile[]` the
 * template route serves (binaries base64, by the same `isBinaryPath` rule), validates it against the
 * platform's framework folder and sentinel files, then writes it where the running App Builder reads
 * starters: an immutable snapshot, the platform's pin (`pinnedBy: 'local-folder'`) and its
 * last-known-good copy — local filesystem storage under `.data/storage` unless `S3_BUCKET` is set,
 * exactly as `getObjectStore` chooses.
 *
 * Running it twice is safe: the snapshot id is a hash of the file list, so identical bytes land on
 * the identical snapshot key, and the pin is simply re-pointed at it.
 *
 * Every platform except BabylonJS and ThreeJS is reported available (`/api/registry`) only once a snapshot
 * of its starter is stored, so an emptied `.data` needs this (or a Promote) before they can be picked.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import nodeModule from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { TemplatePin } from '~/lib/.server/templates/pin';
import type { GamePlatform } from '~/types/game-registry';
import type { TemplateFile } from '~/types/template';

/** AgentWorkspace — the dev server's working directory, so `.data/storage` resolves to the same store. */
const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where the `~/` import alias points (tsconfig `paths`). */
const APP_DIR = path.join(WORKSPACE_ROOT, 'app');

/** Where the starters are checked out, beside AgentWorkspace: one folder per platform, named like its repo. */
const STARTERS_ROOT = path.resolve(WORKSPACE_ROOT, '..', 'StarterProjects');

/** The platform argument that loads every starter; also what no argument at all means. */
const ALL_PLATFORMS = 'all';

/** Extensions tried, in order, for an extension-less app import (the bundler resolution the app is written for). */
const IMPORT_EXTENSIONS = ['.ts', '.tsx', '/index.ts'];

/**
 * Folders a starter repo's zipball would never carry into a project: dependencies, git, and build output — `dist`
 * (the web build) and `dist-server` (a starter's bundled game-server session, e.g. PhaserTemplate's `npm run build:server`).
 */
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'dist-server']);

/** Files that are local secrets or machine litter, never starter content. */
const SKIPPED_FILES = new Set(['.env', '.env.local', '.DS_Store']);

/** Length of the content-hash snapshot id, in hex characters. */
const SNAPSHOT_HASH_LENGTH = 12;

/**
 * The pin this script writes. `pin.ts` types `pinnedBy` for the routes' own writers; a local load is a
 * fourth provenance, so the pin is serialized here in `writePin`'s exact format rather than cast to fit.
 */
type LocalFolderPin = Omit<TemplatePin, 'pinnedBy'> & { pinnedBy: 'local-folder' };

/** The context Node hands a synchronous resolve hook. */
interface ResolveHookContext {
  parentURL?: string;
  conditions: string[];
  importAttributes: Record<string, string>;
}

/** What a synchronous resolve hook returns. */
interface ResolveHookResult {
  url: string;
  format?: string | null;
  importAttributes?: Record<string, string>;
  shortCircuit?: boolean;
}

/** The next resolver in Node's hook chain. */
type NextResolve = (specifier: string, context: ResolveHookContext) => ResolveHookResult;

/**
 * Node 22.15+ / 23.5+ `module.registerHooks` (synchronous, in-thread loader hooks). The repo's
 * `@types/node` predates it, so its shape is declared here; the runtime (Node 24) has it.
 */
type RegisterHooks = (hooks: {
  resolve: (specifier: string, context: ResolveHookContext, nextResolve: NextResolve) => ResolveHookResult;
}) => unknown;

const { registerHooks } = nodeModule as unknown as { registerHooks: RegisterHooks };

/**
 * Teach Node's loader the app's import conventions, so the script reuses the app's own modules
 * (platform table, validator, pin store) instead of copies of them: the `~/` alias, extension-less
 * relative imports, and JSON imports without an import attribute.
 */
function registerAppImportHooks(): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const target = specifier.startsWith('~/')
        ? pathToFileURL(path.join(APP_DIR, specifier.slice(2))).href
        : specifier;
      const isAppPath = target !== specifier || specifier.startsWith('./') || specifier.startsWith('../');

      try {
        return withJsonAttribute(nextResolve(target, context));
      } catch (error) {
        if (!isAppPath) {
          throw error;
        }

        for (const extension of IMPORT_EXTENSIONS) {
          try {
            return withJsonAttribute(nextResolve(`${target}${extension}`, context));
          } catch {
            // Try the next extension; the original error is rethrown if none resolves.
          }
        }

        throw error;
      }
    },
  });
}

/**
 * Mark a resolved `.json` module as JSON, which Node otherwise refuses without `with { type: 'json' }`.
 * @param resolved - A resolve hook result.
 * @returns The same result, with the JSON import attribute when it names a `.json` file.
 */
function withJsonAttribute<T extends { url: string }>(resolved: T): T {
  return resolved.url.endsWith('.json') ? { ...resolved, importAttributes: { type: 'json' } } : resolved;
}

/**
 * Load `.env.local` and `.env` the way the dev server sees them, so `S3_BUCKET` / `PLATFORM_DATA_DIR`
 * choose the same store. Variables already set in the shell win.
 */
function loadWorkspaceEnv(): void {
  for (const envFile of ['.env.local', '.env']) {
    const envPath = path.join(WORKSPACE_ROOT, envFile);

    if (existsSync(envPath)) {
      process.loadEnvFile(envPath);
    }
  }
}

/**
 * Every starter file under a folder, as sorted project-relative POSIX paths.
 * @param root - The starter folder.
 * @param directory - The folder being walked (recursion); starts at `root`.
 * @returns The relative paths of every file to keep.
 */
async function listStarterPaths(root: string, directory: string = root): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const paths: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        paths.push(...(await listStarterPaths(root, fullPath)));
      }

      continue;
    }

    if (entry.isFile() && !SKIPPED_FILES.has(entry.name) && !entry.name.endsWith('.tsbuildinfo')) {
      paths.push(path.relative(root, fullPath).split(path.sep).join('/'));
    }
  }

  return paths.sort();
}

/**
 * A content hash of the file list — the snapshot id, so identical bytes always map to one snapshot.
 * @param files - The starter's files.
 * @returns `local-<hash>`.
 */
function snapshotIdFor(files: TemplateFile[]): string {
  const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return `local-${hash.slice(0, SNAPSHOT_HASH_LENGTH)}`;
}

/**
 * Print how to call the script and exit with a failure code.
 * @param message - What was wrong with the call.
 * @param platformIds - The valid platform ids, listed in the usage line.
 */
function exitWithUsage(message: string, platformIds: string[]): never {
  console.error(`${message}\nUsage: pnpm templates:load [${[ALL_PLATFORMS, ...platformIds].join('|')}] [folder]`);
  process.exit(1);
}

/** Read, validate and store the starter named on the command line, or every starter when none is named. */
async function main(): Promise<void> {
  // The folder argument is relative to where the command was typed, not to the workspace root.
  const invocationDirectory = process.cwd();

  registerAppImportHooks();
  process.chdir(WORKSPACE_ROOT);
  loadWorkspaceEnv();

  const { GAME_PLATFORMS, findPlatform } = await import('~/lib/registry/platforms');
  const { isBinaryPath } = await import('~/lib/binary/binary-files');
  const { validateTemplateFiles, saveLastKnownGood } = await import('~/lib/.server/templates/last-known-good');
  const { pinKey, saveSnapshot } = await import('~/lib/.server/templates/pin');
  const objectStores = await import('~/lib/.server/storage/store');
  const { platformDataDir } = await import('~/lib/.server/platform-dir');

  const [platformId = ALL_PLATFORMS, folderArgument] = process.argv.slice(2);
  const platformIds = GAME_PLATFORMS.map((platform) => platform.id);
  const namedPlatform = findPlatform(platformId);

  if (platformId !== ALL_PLATFORMS && !namedPlatform) {
    exitWithUsage(`Unknown game platform: ${platformId}`, platformIds);
  }

  if (!namedPlatform && folderArgument) {
    exitWithUsage('A folder holds one starter, so name its platform.', platformIds);
  }

  // The same choice `getObjectStore` makes, without its logger (which reads Vite's `import.meta.env`).
  const s3 = objectStores.getS3Config();
  const store = s3
    ? new objectStores.S3ObjectStore(s3)
    : new objectStores.FsObjectStore(path.join(platformDataDir(), 'storage'));
  const where = s3 ? `s3://${s3.bucket}` : path.join(platformDataDir(), 'storage');

  /**
   * Read, validate and store one platform's starter. Nothing is written unless the starter is valid.
   * @param platform - The platform row.
   * @param folder - The starter's folder.
   */
  async function loadStarter(platform: GamePlatform, folder: string): Promise<void> {
    const relativePaths = await listStarterPaths(folder);

    const files: TemplateFile[] = await Promise.all(
      relativePaths.map(async (relativePath) => {
        const bytes = await fs.readFile(path.join(folder, relativePath));
        const isBinary = isBinaryPath(relativePath);

        return {
          name: path.posix.basename(relativePath),
          path: relativePath,
          content: isBinary ? bytes.toString('base64') : bytes.toString('utf8'),
          isBinary,
        };
      }),
    );

    const check = validateTemplateFiles(files, platform);

    if (!check.ok) {
      throw new Error(`${folder} is not a valid ${platform.label} starter (${check.reason}).`);
    }

    const repo = platform.starter_repo;
    const sha = snapshotIdFor(files);
    const pin: LocalFolderPin = {
      repo,
      sha,
      ref: `local-folder:${path.basename(folder)}`,
      pinnedAt: new Date().toISOString(),
      pinnedBy: 'local-folder',
      fileCount: files.length,
    };

    await saveSnapshot(store, repo, sha, files);
    await saveLastKnownGood(store, repo, files);
    await store.put(pinKey(repo), new TextEncoder().encode(JSON.stringify(pin, null, 2)), 'application/json');

    const binaryCount = files.filter((file) => file.isBinary).length;

    console.info(
      `Pinned ${platform.label} (${repo}) to ${sha}: ${files.length - binaryCount} text + ${binaryCount} binary files ` +
        `from ${folder} → ${where}`,
    );
  }

  // One bad starter never stops the others; the exit code still reports it.
  for (const platform of namedPlatform ? [namedPlatform] : GAME_PLATFORMS) {
    const folder = folderArgument
      ? path.resolve(invocationDirectory, folderArgument)
      : path.join(STARTERS_ROOT, path.posix.basename(platform.starter_repo));

    try {
      await loadStarter(platform, folder);
    } catch (error) {
      console.error(`Refused ${platform.label}: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  }
}

await main();
