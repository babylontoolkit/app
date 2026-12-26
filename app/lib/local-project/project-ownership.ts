/**
 * Which projects in the projects folder belong to the signed-in account (SPEC §4.5.3, §4.5.4d).
 *
 * A folder on a shared computer, or one copied from a friend, can carry the marker of somebody else's
 * project. Only the server knows whose a project id is, and it answers 404 both for another account's
 * project and for one it has never heard of — here that is the same answer: not yours.
 *
 * 🔴 **"The server did not answer" is never "not yours".** Reading an outage as an ownership answer would
 * offer the user a copy of every one of their own projects.
 *
 * A LOCAL App Builder has one user, so there "never heard of it" can only be a record it lost. `restore-project.ts`
 * registers such a project again; ask through it wherever the project's folder is at hand.
 */
import { ApiError, getProject } from '~/lib/persistence/projects';
import { localViewerStore } from '~/lib/persistence/local-owner';
import { ownerKeyFor } from './handles';

export type ProjectOwnership =
  | { status: 'owned' }

  /** The server has no such project for this account: somebody else's, or unknown. */
  | { status: 'not-owned' }

  /** The server could not be asked, or nobody is signed in. */
  | { status: 'unknown' };

const NOT_FOUND = 404;

/** Answers of this page load, for `cachedAccount` only. An unanswered question is never kept. */
const answers = new Map<string, ProjectOwnership>();
let cachedAccount: string | undefined;

/** The answers of the account now signed in; another account's are dropped. */
function answersOfThisAccount(): Map<string, ProjectOwnership> {
  const account = ownerKeyFor(localViewerStore.get());

  if (account !== cachedAccount) {
    answers.clear();
    cachedAccount = account;
  }

  return answers;
}

/** What the server said last time, without asking. */
export function knownOwnership(projectId: string): ProjectOwnership | undefined {
  return answersOfThisAccount().get(projectId);
}

/** Record what an action just learned, e.g. the id of a project it registered or deleted. */
export function rememberOwnership(projectId: string, ownership: ProjectOwnership): void {
  answersOfThisAccount().set(projectId, ownership);
}

async function ask(projectId: string): Promise<ProjectOwnership> {
  try {
    await getProject(projectId);

    return { status: 'owned' };
  } catch (error) {
    const isNotOurs = error instanceof ApiError && error.statusCode === NOT_FOUND;

    return { status: isNotOurs ? 'not-owned' : 'unknown' };
  }
}

/** Questions on their way, so two views opening at once ask about each project once. */
const asking = new Map<string, Promise<ProjectOwnership>>();

/** Ask the server whose project this is. Never throws. */
export function askOwnership(projectId: string): Promise<ProjectOwnership> {
  const account = ownerKeyFor(localViewerStore.get());
  const question = `${account}/${projectId}`;
  const running = asking.get(question);

  if (running) {
    return running;
  }

  const answer = ask(projectId)
    .then((ownership) => {
      // The account may have changed while the server was answering.
      if (ownership.status !== 'unknown' && account === ownerKeyFor(localViewerStore.get())) {
        rememberOwnership(projectId, ownership);
      }

      return ownership;
    })
    .finally(() => asking.delete(question));

  asking.set(question, answer);

  return answer;
}
