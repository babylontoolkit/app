/**
 * Keeps the project's `package-lock.json` usable by real npm after a package-manager command runs in Nodepod.
 *
 * ## The failure this exists to end
 *
 * Nodepod's npm writes every package it installs into `package-lock.json` as `{ version, resolved, dependencies }`
 * and nothing else (`writeNpmPackageLock` in @codewrx/nodepod-workspace). Real npm trusts a lockfile completely, so
 * when the user opens the project on their own computer (the projects folder in VS Code, the ZIP export, a GitHub
 * clone) and runs `npm install`, it installs exactly what that file describes:
 *
 *   - no `bin` fields → no `node_modules/.bin` links → `sh: vite: command not found`;
 *   - no `optionalDependencies` / `os` / `cpu` → the platform's native packages (`@esbuild/darwin-arm64`,
 *     `@rolldown/binding-*`, `lightningcss-*`) are never fetched → "Cannot find native binding".
 *
 * Measured 2026-12-11 on an Unreal Engine Game project made in the App Builder: 1 of 483 entries kept its `bin`,
 * none kept `integrity` or `optionalDependencies`; real npm 11 added 332 packages and no `.bin` folder, and the dev
 * server could not start. The starter's own lockfile has 32 `bin` entries and 9 with `optionalDependencies`.
 *
 * ## The rule
 *
 * A lockfile Nodepod rewrote never stays in the project. After a package-manager command, a lockfile that turned
 * lossy is put back to the honest bytes it had before the command; if it had none, it is removed, because no
 * lockfile is always safe (npm resolves `package.json` and writes a complete one) and a lossy one never is. An honest
 * lockfile that is missing a dependency the command just added is still correct for npm: `npm install` adds the
 * missing entry itself.
 */

/** The npm lockfile, relative to the project root. */
export const NPM_LOCKFILE = 'package-lock.json';

/** A command line that runs a package manager, which may rewrite the lockfile. */
const PACKAGE_MANAGER_COMMAND = /(^|[\s;&|(])(npm|pnpm|yarn|bun)(\s|$)/;

/** A lockfile entry fetched from a registry over HTTP — the entries real npm always gives an `integrity`. */
const REGISTRY_TARBALL = /^https?:\/\//;

/** The file operations the guard needs, in the shape the Nodepod client's fs already has. */
export interface LockfileGuardFileSystem {
  /** Reads a text file; rejects when it does not exist. */
  readFile(path: string, encoding: 'utf8'): Promise<string>;

  /** Writes a text file. */
  writeFile(path: string, data: string): Promise<void>;

  /** Removes a file. */
  rm(path: string, options?: { force?: boolean }): Promise<void>;
}

/** What the guard did after a command. */
export type LockfileOutcome = 'unchanged' | 'restored' | 'removed';

/** Watches the lockfile around commands. */
export interface LockfileGuard {
  /**
   * Call just before a command runs. Reads the lockfile only for a package-manager command.
   * @param commandLine The whole command line.
   * @returns The function to call once the command has exited; it reports what it did and never throws.
   */
  beforeCommand(commandLine: string): Promise<() => Promise<LockfileOutcome>>;
}

/** One `packages` entry of an npm v2/v3 lockfile, as far as the honesty check reads it. */
interface LockfilePackageEntry {
  resolved?: unknown;
  integrity?: unknown;
}

/**
 * Whether a command line runs a package manager.
 * @param commandLine The whole command line, e.g. `npm install three && npm run dev`.
 * @returns True when npm, pnpm, yarn or bun is invoked anywhere in it.
 */
export function isPackageManagerCommand(commandLine: string): boolean {
  return PACKAGE_MANAGER_COMMAND.test(commandLine);
}

/**
 * Whether a lockfile would mislead real npm: a v2/v3 lockfile with a registry entry that has no `integrity`.
 * Real npm writes `integrity` for every package it fetches from a registry, so its absence is the mark of a file
 * Nodepod rewrote — and such a file has also lost `bin`, `optionalDependencies`, `os` and `cpu`.
 * @param lockfileText The lockfile's text.
 * @returns True for a lossy lockfile; false for an honest one, a v1 lockfile, or text that is not a lockfile.
 */
export function isLossyLockfile(lockfileText: string): boolean {
  let parsed: unknown;

  try {
    parsed = JSON.parse(lockfileText);
  } catch {
    return false;
  }

  const packages = (parsed as { packages?: unknown } | null)?.packages;

  if (packages == null || typeof packages !== 'object') {
    return false;
  }

  return Object.entries(packages as Record<string, LockfilePackageEntry>).some(([entryPath, entry]) => {
    const isRootEntry = entryPath === '';
    const isRegistryEntry = typeof entry?.resolved === 'string' && REGISTRY_TARBALL.test(entry.resolved);

    return !isRootEntry && isRegistryEntry && typeof entry.integrity !== 'string';
  });
}

/**
 * Reads a lockfile, or nothing when there is none.
 * @param fileSystem The project's file system.
 * @param lockfilePath The lockfile's path in that file system.
 * @returns Its text, or undefined.
 */
async function readLockfile(
  fileSystem: Pick<LockfileGuardFileSystem, 'readFile'>,
  lockfilePath: string,
): Promise<string | undefined> {
  try {
    return await fileSystem.readFile(lockfilePath, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Puts the lockfile right after a command: the honest bytes it had before, or no lockfile at all.
 * @param fileSystem The project's file system.
 * @param lockfilePath The lockfile's path in that file system.
 * @param lockfileBefore The lockfile's text before the command, or undefined when there was none.
 * @returns What was done.
 */
export async function keepLockfileHonest(
  fileSystem: LockfileGuardFileSystem,
  lockfilePath: string,
  lockfileBefore: string | undefined,
): Promise<LockfileOutcome> {
  const lockfileAfter = await readLockfile(fileSystem, lockfilePath);

  if (lockfileAfter === undefined || !isLossyLockfile(lockfileAfter)) {
    return 'unchanged';
  }

  const hadHonestLockfile = lockfileBefore !== undefined && !isLossyLockfile(lockfileBefore);

  if (hadHonestLockfile) {
    await fileSystem.writeFile(lockfilePath, lockfileBefore);
    return 'restored';
  }

  await fileSystem.rm(lockfilePath, { force: true });

  return 'removed';
}

/** The file operations {@link removeLossyLockfile} needs. */
export type LossyLockfileFileSystem = Pick<LockfileGuardFileSystem, 'readFile' | 'rm'>;

/**
 * Removes the project's lockfile when it is lossy, before an install, on any runtime.
 *
 * A project saved before the Nodepod guard existed can still carry a lossy lockfile in its saved copy.
 * Real npm — and WebContainer's npm — trusts it completely: it installs packages with no `bin` links
 * and then answers "up to date", so a reopened project's `npm run dev` fails with
 * `command not found: vite` (measured 2026-12-11 on a WebContainer build, a project made on Nodepod).
 * With the file gone, npm resolves `package.json` and writes a complete lockfile.
 *
 * @param fileSystem The project's file system.
 * @param lockfilePath The lockfile's path in that file system.
 * @returns True when a lossy lockfile was removed.
 */
export async function removeLossyLockfile(fileSystem: LossyLockfileFileSystem, lockfilePath: string): Promise<boolean> {
  const lockfileText = await readLockfile(fileSystem, lockfilePath);

  if (lockfileText === undefined || !isLossyLockfile(lockfileText)) {
    return false;
  }

  await fileSystem.rm(lockfilePath, { force: true });

  return true;
}

/**
 * Creates the guard the Nodepod provider wraps around every command.
 * @param fileSystem The pod's file system.
 * @param lockfilePath The absolute path of the project's `package-lock.json` in the pod.
 * @param onError Told when a check fails; the command's own result is never affected.
 * @returns The guard.
 */
export function createLockfileGuard(
  fileSystem: LockfileGuardFileSystem,
  lockfilePath: string,
  onError: (error: unknown) => void,
): LockfileGuard {
  const leaveUnchanged = async (): Promise<LockfileOutcome> => 'unchanged';

  return {
    async beforeCommand(commandLine: string) {
      if (!isPackageManagerCommand(commandLine)) {
        return leaveUnchanged;
      }

      const lockfileBefore = await readLockfile(fileSystem, lockfilePath);

      return async () => {
        try {
          return await keepLockfileHonest(fileSystem, lockfilePath, lockfileBefore);
        } catch (error) {
          onError(error);
          return 'unchanged';
        }
      };
    },
  };
}
