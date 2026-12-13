/**
 * The projects in the projects folder (SPEC §4.5.4d): the one list behind the dashboard and the sidebar.
 *
 * Reads markers, `project.json` and the chat index, never a project's own files, so it costs a few small
 * reads per project. The folder is the user's own and may hold anything: only a marker makes a folder a
 * project. Each one is read on its own, so a project that cannot be read is reported in its place, a folder
 * that has nothing to do with us is left out, and the rest still list.
 */
import { pickOwnFolder } from './dir-name';
import { listVisibleFolders, ProjectFolder } from './fsa-store';
import { listChats } from './project-chats';
import { readProjectData } from './project-data';
import { timeOf, type LocalProjectEntry } from './project-format';
import { PROJECT_MARKER_FILE, type LocalDirectoryHandle, type ProjectMarker } from './types';

/** What makes an unmarked folder worth offering as a project; any other is not listed. */
const WEB_PROJECT_FILE = 'package.json';

type ScannedFolder =
  | { status: 'scanned'; folder: ProjectFolder; marker?: ProjectMarker; isWebProject: boolean }

  /** A project whose marker is there and cannot be read. */
  | { status: 'failed'; folder: ProjectFolder; message: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function hasMarkerFile(folder: ProjectFolder): Promise<boolean> {
  try {
    await folder.root.getFileHandle(PROJECT_MARKER_FILE);

    return true;
  } catch {
    return false;
  }
}

/** @returns `undefined` for a folder that cannot be looked into: nothing says that it is a project. */
async function scanFolder(folder: ProjectFolder): Promise<ScannedFolder | undefined> {
  try {
    const marker = await folder.readMarker();
    const isWebProject = marker !== undefined || (await folder.stat(WEB_PROJECT_FILE)) !== undefined;

    return { status: 'scanned', folder, marker, isWebProject };
  } catch (error) {
    return (await hasMarkerFile(folder)) ? { status: 'failed', folder, message: messageOf(error) } : undefined;
  }
}

/** Read what decides about each folder. Only single files are read, never a whole tree, so nothing is excluded. */
async function scanFolders(projectsFolder: LocalDirectoryHandle): Promise<ScannedFolder[]> {
  const folders = await listVisibleFolders(projectsFolder);
  const scanned = await Promise.all(
    folders.map((folder) => scanFolder(new ProjectFolder(folder, { isExcludedDir: () => false }))),
  );

  return scanned.filter((item) => item !== undefined);
}

/** For each project id, the ONE folder that opens as that project. Every other folder is a copy of it. */
function ownFolderNames(scanned: ScannedFolder[]): Map<string, string> {
  const copies = new Map<string, Array<{ folderName: string; marker: ProjectMarker }>>();

  for (const item of scanned) {
    if (item.status === 'scanned' && item.marker) {
      const { projectId } = item.marker;
      copies.set(projectId, [...(copies.get(projectId) ?? []), { folderName: item.folder.name, marker: item.marker }]);
    }
  }

  return new Map([...copies].map(([projectId, candidates]) => [projectId, pickOwnFolder(candidates)!.folderName]));
}

async function readProjectEntry(folder: ProjectFolder): Promise<LocalProjectEntry> {
  const folderName = folder.name;

  try {
    const [data, { chats, unreadable }] = await Promise.all([readProjectData(folder), listChats(folder)]);

    if (!data) {
      return { kind: 'unreadable', folderName, message: 'The folder changed while it was being read.' };
    }

    /*
     * From the content, not from file dates: copying a project to another computer gives every file the
     * date of the copy, and the list would lose its order.
     */
    const modifiedAt = Math.max(timeOf(data.createdAt), ...chats.map((chat) => timeOf(chat.updatedAt)));

    return {
      kind: 'project',
      folderName,
      data,
      chats,
      modifiedAt,
      ...(unreadable.length > 0 ? { unreadableChats: unreadable } : {}),
    };
  } catch (error) {
    return { kind: 'unreadable', folderName, message: messageOf(error) };
  }
}

async function classify(item: ScannedFolder, ownFolders: Map<string, string>): Promise<LocalProjectEntry | undefined> {
  const folderName = item.folder.name;

  if (item.status === 'failed') {
    return { kind: 'unreadable', folderName, message: item.message };
  }

  if (!item.marker) {
    return item.isWebProject ? { kind: 'unclaimed', folderName, reason: 'no-marker' } : undefined;
  }

  if (ownFolders.get(item.marker.projectId) !== folderName) {
    return { kind: 'unclaimed', folderName, reason: 'duplicate-id' };
  }

  return readProjectEntry(item.folder);
}

/** Projects first, newest first; then everything else by folder name. */
function compareEntries(left: LocalProjectEntry, right: LocalProjectEntry): number {
  const leftTime = left.kind === 'project' ? left.modifiedAt : -1;
  const rightTime = right.kind === 'project' ? right.modifiedAt : -1;

  return rightTime - leftTime || left.folderName.localeCompare(right.folderName);
}

/**
 * List the projects folder.
 *
 * A folder with a marker is a project. When a project's folder was copied by hand, two folders carry one
 * id: `pickOwnFolder` decides which is the project — the same rule `findProjectFolder` opens by — and the
 * other is `duplicate-id`. An unmarked folder is listed only when it has a `package.json`.
 * @param projectsFolder - The folder the user picked.
 */
export async function listProjectEntries(projectsFolder: LocalDirectoryHandle): Promise<LocalProjectEntry[]> {
  const scanned = await scanFolders(projectsFolder);
  const ownFolders = ownFolderNames(scanned);
  const entries = await Promise.all(scanned.map((item) => classify(item, ownFolders)));

  return entries.filter((entry) => entry !== undefined).sort(compareEntries);
}
