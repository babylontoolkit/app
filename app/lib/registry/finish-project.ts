/**
 * Finishing a project whose files were still being written when its tab closed (SPEC §4.4, §4.5.4d).
 *
 * The project is registered, and paid for when it came from a starter, before its files exist. Its folder says so
 * (`unfinishedFiles`) and where they come from, so opening it repeats that step: the same starter, which the server
 * serves again to the project that paid for it, or the same repository. Only what is missing is written.
 *
 * Runs before the folder is mounted, because a mounted folder is taken as the whole project and whatever it lacks
 * as deleted.
 */
import { toast } from 'react-toastify';
import { GIT_SYNC_ENABLED } from '~/lib/git/git-sync';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { markProjectComplete } from '~/lib/local-project';
import type { ProjectFolder } from '~/lib/local-project/fsa-store';
import { updateProjectData } from '~/lib/local-project/project-data';
import {
  projectFilesFromMap,
  projectFilesFromTemplate,
  UnfinishableProjectError,
  writeProjectFiles,
  type ProjectFiles,
} from '~/lib/local-project/project-files';
import { unfinishedFilesOf, type FilesSource, type LocalProjectData } from '~/lib/local-project/project-format';
import { cloneRepoIntoProject, linkProjectToRepo } from '~/lib/persistence/projects';
import { downloadRemixSource } from '~/lib/share/published-games-client';
import { createScopedLogger } from '~/utils/logger';
import { prepareStarter } from './create-project';
import { findRegistryEntry } from './entries';
import { recordImportPlatform } from './import-project';
import { platformOfEntry, platformOrDefault } from './platforms';

const logger = createScopedLogger('FinishProject');

/** An older copy of the project in this browser, as `readProjectCopy` returns it. */
interface BrowserCopy {
  files: SerializedFileMap;
  createdAt: string;
}

interface UnfinishedProject {
  folder: ProjectFolder;
  facts: LocalProjectData;

  /** It holds the whole project, the user's changes included, so it is used instead of the source. */
  browserCopy?: BrowserCopy;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Write the files an interrupted creation or import did not get to. A project that has them all is left alone.
 * @throws When they cannot be had now. The folder keeps its mark and everything in it, for the next try.
 */
export async function finishProjectFiles(project: UnfinishedProject): Promise<void> {
  const { folder, facts, browserCopy, onProgress } = project;
  const source = unfinishedFilesOf(facts);

  if (!source) {
    return;
  }

  if (browserCopy && Object.keys(browserCopy.files).length > 0) {
    logger.info(`Completing ${folder.name} from this browser's copy`);
    await writeProjectFiles(folder, projectFilesFromMap(browserCopy.files), {
      takenAt: Date.parse(browserCopy.createdAt),
      onProgress,
    });
  } else {
    logger.info(`Completing ${folder.name} from its ${source.from}`);
    await repeatSource(project, source);
  }

  await markProjectComplete(folder);
}

async function repeatSource({ folder, facts, onProgress }: UnfinishedProject, source: FilesSource): Promise<void> {
  const write = (files: ProjectFiles) => writeProjectFiles(folder, files, { onProgress });

  switch (source.from) {
    case 'starter':
      await write(await downloadStarter(facts, source.title));
      break;
    case 'repository':
      await importAgain(folder, facts, source, write);
      break;
    case 'remix':
      await write(await downloadGame(facts));
      break;
    case 'folder':
      throw new UnfinishableProjectError(
        `The import of "${facts.name}" was interrupted, so some of its files are missing, and this page cannot read ` +
          'the original folder again. Delete this project on the dashboard, then import the folder once more.',
      );
  }
}

/** The starter this project was made from, with the same name and GameMode it would have had. */
async function downloadStarter(facts: LocalProjectData, title = facts.name): Promise<ProjectFiles> {
  const entry = findRegistryEntry(facts.templateId);

  if (!entry) {
    throw new UnfinishableProjectError(
      `The creation of "${facts.name}" was interrupted, and its starter "${facts.templateId}" no longer exists.`,
    );
  }

  const platform = platformOrDefault(facts.platform ?? platformOfEntry(entry));
  const { files } = await prepareStarter({ entry, title, platform, projectId: facts.projectId });

  return projectFilesFromTemplate(files);
}

async function downloadGame(facts: LocalProjectData): Promise<ProjectFiles> {
  if (!facts.remixedFrom) {
    throw new UnfinishableProjectError(
      `The copy of "${facts.name}" was interrupted, and the game it came from is not known. Delete this project on ` +
        'the dashboard, then copy the game again.',
    );
  }

  return projectFilesFromMap((await downloadRemixSource(facts.remixedFrom.shareId)).files);
}

/** Clone the repository again and link the project to it, like the import that did not get this far. */
async function importAgain(
  folder: ProjectFolder,
  facts: LocalProjectData,
  source: Extract<FilesSource, { from: 'repository' }>,
  write: (files: ProjectFiles) => Promise<void>,
): Promise<void> {
  const { projectId } = facts;
  const { repository, branch, provider } = source;
  const cloned = await cloneRepoIntoProject(projectId, { repo: repository, branch, provider });

  if (!cloned.ok || !cloned.files) {
    throw new Error(
      `The import of ${repository} was interrupted and could not be finished: ` +
        (cloned.message ?? 'the repository could not be downloaded.'),
    );
  }

  const platform = await recordImportPlatform(projectId, Object.keys(cloned.files));

  await updateProjectData(folder, { platform });
  await write(projectFilesFromMap(cloned.files));

  if (!GIT_SYNC_ENABLED || facts.gitLink || !cloned.repo || !cloned.branch || !cloned.provider) {
    return;
  }

  const linked = await linkProjectToRepo(projectId, {
    repo: cloned.repo,
    branch: cloned.branch,
    provider: cloned.provider,
    head: cloned.head,
  });

  if (!linked.ok) {
    // The files are there, so the project opens. Only its address is missing, and the user can link it again.
    logger.error(`Finished the import of ${repository} but could not record the link: ${linked.message}`);
    toast.warn(`This project is not linked to ${cloned.repo}: ${linked.message ?? 'the link could not be saved'}`);
  }
}
