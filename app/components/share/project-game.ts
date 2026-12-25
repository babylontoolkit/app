/**
 * Which published game a project belongs to (SPEC §4.8).
 *
 * The project's own folder holds the answer (`publishedShareId` in `.btk/project.json`); the server keeps no
 * link from a game to a project. So a project opened on another computer has none, and its owner can point it
 * at one of their games instead.
 */
import { GIT_SYNC_ENABLED } from '~/lib/git/git-sync';
import { repoUrl } from '~/lib/git/provider-urls';
import { findLocalProjectFolder, saveProjectFacts } from '~/lib/local-project';
import { readProjectData } from '~/lib/local-project/project-data';
import { listPublishedGames } from '~/lib/share/published-games-client';
import type { PublishedGameCard } from '~/types/published-game';

/** `none`: never published from this folder. */
export type ProjectGameLink =
  | { kind: 'none' }
  | { kind: 'live'; game: PublishedGameCard }

  /** Staff took it down: this project cannot be published again. */
  | { kind: 'removed'; game: PublishedGameCard }

  /** The folder names a game this account does not have, or one that was taken offline. */
  | { kind: 'missing' }

  /** The folder is not open, so nobody can say. */
  | { kind: 'folder-closed' };

export interface ProjectGame {
  /** The project's name in its folder, to suggest a title. */
  projectName?: string;
  link: ProjectGameLink;

  /** The games this project could update: the caller's own that are still online. */
  games: PublishedGameCard[];

  /** The largest build that can be published, in MB. */
  maxBuildMb: number;

  /** The page of the repository this project saves to. Offered for remixing, never filled in. */
  linkedRepositoryUrl?: string;
}

/** Decide what a saved share id means. Pure. */
export function resolveGameLink(savedShareId: string | undefined, games: PublishedGameCard[]): ProjectGameLink {
  if (!savedShareId) {
    return { kind: 'none' };
  }

  const game = games.find((candidate) => candidate.shareId === savedShareId);

  if (!game) {
    return { kind: 'missing' };
  }

  return game.removedAt ? { kind: 'removed', game } : { kind: 'live', game };
}

/**
 * Read the project's folder and the account's games.
 * @throws When either cannot be read: sharing blind could make a second game.
 */
export async function loadProjectGame(projectId: string): Promise<ProjectGame> {
  const [{ games, maxBuildMb }, folder] = await Promise.all([listPublishedGames(), findLocalProjectFolder(projectId)]);
  const facts = folder && (await readProjectData(folder));
  const { gitLink } = facts ?? {};

  return {
    projectName: facts?.name,
    link: folder ? resolveGameLink(facts?.publishedShareId, games) : { kind: 'folder-closed' },
    games: games.filter((game) => !game.removedAt),
    maxBuildMb,
    linkedRepositoryUrl: GIT_SYNC_ENABLED && gitLink ? repoUrl(gitLink.provider, gitLink.repository) : undefined,
  };
}

/**
 * Write down which game the project shares to; `undefined` forgets it.
 * @throws A sentence for the user. Until this works, the next share would make a second game.
 */
export async function rememberProjectGame(projectId: string, shareId: string | undefined): Promise<void> {
  await saveProjectFacts(projectId, { publishedShareId: shareId });
}
