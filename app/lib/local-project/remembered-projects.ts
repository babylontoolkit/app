/**
 * The last known project list, for the moment before the browser is allowed into the folder (SPEC §4.5.4d).
 *
 * Names only, and per account: the browser asks for a click once per session, and until then this is all
 * that can be shown. The folder is the truth; this is replaced every time it is read.
 */
import { ownerKeyFor } from './handles';
import { localViewerStore } from '~/lib/persistence/local-owner';

/** One project as it was last seen. */
export interface RememberedProject {
  folderName: string;
  name: string;
}

const STORAGE_KEY_PREFIX = 'btk_known_projects:';

function storageKey(): string | undefined {
  const account = ownerKeyFor(localViewerStore.get());

  return account && `${STORAGE_KEY_PREFIX}${account}`;
}

function isRememberedProject(value: unknown): value is RememberedProject {
  const candidate = value as Partial<RememberedProject> | null;

  return typeof candidate?.folderName === 'string' && typeof candidate.name === 'string';
}

/** The signed-in account's list, newest first; empty when nothing is remembered or storage is blocked. */
export function readRememberedProjects(): RememberedProject[] {
  const key = storageKey();

  try {
    const parsed: unknown = JSON.parse((key && localStorage.getItem(key)) || '[]');

    return Array.isArray(parsed) ? parsed.filter(isRememberedProject) : [];
  } catch {
    return [];
  }
}

/** Replace the signed-in account's list. Does nothing when storage is blocked. */
export function rememberProjects(projects: readonly RememberedProject[]): void {
  const key = storageKey();

  if (!key) {
    return;
  }

  try {
    localStorage.setItem(
      key,
      JSON.stringify(projects.map(({ folderName, name }): RememberedProject => ({ folderName, name }))),
    );
  } catch {
    // Storage blocked or full: the list is only missing until the folder is opened.
  }
}
