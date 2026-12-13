/**
 * The project's facts — name, template, Git link, first request — in `.btk/project.json` (SPEC §4.5.4d).
 *
 * The MARKER says which project a folder is; this file says what the project is like. When the two name
 * different projects the marker wins, because it is what opens the folder.
 */
import {
  formatProjectData,
  parseProjectData,
  PROJECT_DATA_FILE,
  projectDataFromMarker,
  type LocalProjectData,
} from './project-format';
import type { ProjectFolder } from './fsa-store';
import { queueProjectWrite } from './write-queue';

/** What may change after creation. A key given as `undefined` is removed from the file. */
export type LocalProjectDataPatch = Partial<Omit<LocalProjectData, 'version' | 'projectId'>>;

/**
 * The project's facts. A project made before `.btk/` existed answers from its marker, with an empty
 * `templateId`. Writes nothing.
 * @returns `undefined` when the folder has neither file, so it is not one of our projects.
 * @throws {ProjectDataError} When `project.json` is there but damaged.
 */
export async function readProjectData(folder: ProjectFolder): Promise<LocalProjectData | undefined> {
  const marker = await folder.readMarker();
  const dataFolder = await folder.openDataFolder({ create: false });
  const text = await dataFolder?.readText(PROJECT_DATA_FILE);

  // Zero bytes is a file that was created and never written (a tab closed in between): not there yet.
  if (!text) {
    return marker && projectDataFromMarker(marker);
  }

  const data = parseProjectData(text);

  return marker ? { ...data, projectId: marker.projectId } : data;
}

async function writeNow(folder: ProjectFolder, data: LocalProjectData): Promise<void> {
  const text = formatProjectData(data);

  // Refuse to store what could not be read back: a half-filled Git link would lock the project out.
  parseProjectData(text);

  const dataFolder = await folder.openDataFolder({ create: true });
  await dataFolder.writeFile(PROJECT_DATA_FILE, text);
}

/**
 * Store ALL the project's facts, replacing whatever was there: a project being created, claimed,
 * duplicated or moved to disk. Use `updateProjectData` to change one of them. The marker is not touched.
 */
export function writeProjectData(folder: ProjectFolder, data: LocalProjectData): Promise<void> {
  return queueProjectWrite(folder, () => writeNow(folder, data));
}

/**
 * Change some facts and keep the rest. The file is re-read inside the queue, so a change another caller
 * or another tab has just saved is kept.
 * @returns The facts as they are now on disk.
 * @throws {ProjectDataError} When `project.json` is damaged; it is left as it is.
 */
export function updateProjectData(folder: ProjectFolder, patch: LocalProjectDataPatch): Promise<LocalProjectData> {
  return queueProjectWrite(folder, async () => {
    const current = await readProjectData(folder);

    if (!current) {
      throw new Error(`"${folder.name}" is not a project folder yet, so its details cannot be changed.`);
    }

    const next: LocalProjectData = { ...current, ...patch };
    await writeNow(folder, next);

    return next;
  });
}
