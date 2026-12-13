/**
 * The ONE path a repository takes into a workspace (SPEC §4.13, §4.4a, §4.5.4b).
 *
 * ## Why this is a module and not a handler on a button
 *
 * There are three doors — the "Clone a repo" button, the `/git?url=` route, and `StarterTemplates`
 * (which is a link to `/git?url=` and therefore goes through the second) — and before this they were
 * two independent implementations of the same operation that had already drifted apart in five ways:
 * one honoured the branch the selector had chosen and the other silently dropped it, one carried the
 * project id into the imported chat and the other carried the URL, one reported the server's actual
 * error and the other a fixed "Failed to import repository", one guarded on `&&` where its own effect
 * guarded on `||`, and only one had had its binary-corruption defect fixed. §4.1a's rule, one layer
 * down: **an action more than one surface can trigger is a module, not a button.**
 *
 * ## The shape, and what each step is for
 *
 *   register the project → its folder → clone (server-side) → write the bytes to both → settle → link → hand off
 *
 * 🔴 **The files land by DIRECT WRITE, not by artifact replay.** Upstream delivered a clone as a
 * `<boltArtifact>` full of `<boltAction type="file">` bodies that the message parser replayed after the
 * page reloaded. That is wrong twice: it is a TEXT protocol, so every binary was decoded and written
 * back corrupted (`spec/binary-files.md`), and every byte of every file was paid for in the model's
 * context on that turn and on every later turn forever (§4.2.8) — for a foreign repository, the
 * highest-variance ingest this platform has. The bytes now go straight to the sandbox as bytes, and the
 * artifact is a DESCRIPTION: what was imported, and the commands to run it.
 *
 * ⚠️ That is also why the project's folder holds every file before the hand-off. `importChat` ends in a full page load,
 * and a tab-local sandbox does not survive it: the folder is what the reload mounts from (`selectMountSource` →
 * `disk`). A local checkpoint is taken beside it, as the first undo point and the fallback when the disk refuses.
 *
 * ## What it does not do
 *
 * It never holds a credential and never asks for one. The server resolves the caller's token from
 * `git_tokens` and a public repository needs no token at all (`git/clone.ts`), so a user who has
 * connected GitHub is simply not asked again — which was the entire complaint.
 */
import type { Message } from 'ai';
import { toast } from 'react-toastify';
import { generateId } from '~/utils/fileUtils';
import { cloneRepoIntoProject, linkProjectToRepo } from '~/lib/persistence/projects';
import { markSynced } from '~/lib/persistence/local-snapshots';
import { checkpointImportedProject } from '~/lib/persistence/import-checkpoint';
import { db } from '~/lib/persistence/useChatHistory';
import { ensureFolderForProject } from '~/lib/local-project';
import { projectFilesFromMap } from '~/lib/local-project/project-files';
import { openImportWorkspace, recordImportPlatform } from '~/lib/registry/import-project';
import { settleAfterCreation, IMPORT_SETTLE_OPTIONS } from '~/lib/registry/settle';
import { bootProgress, endBootPhase, reportBootFailure } from '~/lib/stores/boot-progress';
import { workbenchStore } from '~/lib/stores/workbench';
import { protectForRepoRestore } from '~/lib/persistence/restore-plan';
import { createCommandsMessage, detectProjectCommands } from '~/utils/projectCommands';
import { runtimeSupportsNativeAddons } from '~/lib/sandbox';
import { createScopedLogger } from '~/utils/logger';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { IChatMetadata } from '~/lib/persistence/db';

const logger = createScopedLogger('ImportRepository');

export type ImportChat = (description: string, messages: Message[], metadata?: IChatMetadata) => Promise<void>;

export interface ImportRepositoryResult {
  ok: boolean;

  /** The provider connection is missing or lapsed — the caller offers CONNECT, never a credential box. */
  reconnect?: boolean;

  /**
   * Why it failed, in the server's own words.
   *
   * Never a fixed sentence. Both doors used to report `Failed to import repository`, which is
   * indistinguishable from a button that did nothing — and the real reasons ("that repository stores
   * files in Git-LFS", "over the 256MB import limit", "connect GitHub and try again") are each a
   * different action the user can take. A refusal that names no cause is read as the button being
   * broken (`share/build-failure.ts`, the same lesson one feature over).
   */
  message?: string;
}

/** `https://github.com/octocat/Hello-World.git` → `Hello-World`. What the project gets called. */
export function projectNameFromRepo(repo: string): string {
  const cleaned = repo
    .trim()
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  const last = cleaned.split('/').filter(Boolean).pop() ?? '';

  return last || 'Imported project';
}

/** The address without a name or password someone typed into it: it is kept on disk until the import is complete. */
export function withoutCredentials(repo: string): string {
  return repo.trim().replace(/\/\/[^/@]*@/, '//');
}

/**
 * The text files a command detector may read.
 *
 * Deliberately NOT the artifact's payload — nothing here is emitted to the model. `detectProjectCommands`
 * needs to read `package.json` to know whether this repo has an `install` and a `dev`, and that is the
 * only reason any file body is materialised on this path at all.
 */
function textFilesFor(files: SerializedFileMap): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];

  for (const [path, dirent] of Object.entries(files)) {
    if (dirent && dirent.type === 'file' && !dirent.isBinary) {
      out.push({ path, content: dirent.content });
    }
  }

  return out;
}

/**
 * The message that RECORDS the import.
 *
 * No file bodies (§4.2.8) — the bytes are already on disk and correct, and putting them here would buy
 * a corrupted copy of every binary plus a permanent per-turn bill for the privilege. It carries what
 * the model and the user actually need: where the code came from, and how big it is.
 */
function describeImport(input: { repo: string; branch: string; fileCount: number; skippedSecrets: string[] }): Message {
  const secrets =
    input.skippedSecrets.length > 0
      ? `\n\nNot imported (secrets are never carried into a project): ${input.skippedSecrets.join(', ')}.`
      : '';

  return {
    role: 'assistant',
    content:
      `Imported **${input.repo}** (branch \`${input.branch}\`) into this project — ` +
      `${input.fileCount} file(s) are in your workspace and ready to edit.${secrets}`,
    id: generateId(),
    createdAt: new Date(),
  };
}

/** The import worked and its address was not kept: the user has to link it again, so they are told. */
function reportMissingLink(repository: string, reason: string | undefined): void {
  logger.error(`Imported ${repository} but could not record the link: ${reason}`);
  toast.warn(
    `Your project was imported, but it is not linked to ${repository}: ${reason ?? 'the link could not be saved'}`,
  );
}

/**
 * Import a repository into a workspace, narrating the whole operation on the shared boot surface.
 *
 * Returns an outcome and never throws: the caller renders the failure, and a thrown error at a caller
 * that forgot a `catch` is a spinner that stops with no explanation.
 */
export async function importRepositoryIntoWorkspace(input: {
  /** Whatever the user typed or the selector chose — a URL or `owner/repo`. Reduced server-side. */
  repo: string;
  branch?: string;
  provider?: 'github' | 'gitlab';
  importChat: ImportChat;
}): Promise<ImportRepositoryResult> {
  const name = projectNameFromRepo(input.repo);

  /*
   * Phase FIRST, before the project is registered — registration is a server round trip,
   * and it is already part of the wait the user is looking at. Setting the phase afterwards
   * leaves the first seconds of the operation uncovered, which is precisely the class of gap §4.4a's
   * "the splash covers every door" rule was rewritten twice to close.
   */
  bootProgress.set({ step: 'cloning' });

  let workspace: Awaited<ReturnType<typeof openImportWorkspace>> | undefined;

  try {
    workspace = await openImportWorkspace({
      name,
      source: {
        from: 'repository',
        repository: withoutCredentials(input.repo),
        branch: input.branch,
        provider: input.provider,
      },
    });

    /*
     * The clone is project-scoped — both walls, and the token is resolved from the session against the
     * project's owner. A degraded browser-local import (WebContainer, registration unreachable) has no
     * project to scope it to, so it is refused rather than silently falling back to the retired
     * browser-side clone. This is not a lost capability: the same server that could not register the
     * project cannot serve the clone either.
     */
    if (!workspace.projectId) {
      throw new Error('We could not set up a project for this import. Check your connection and try again.');
    }

    const cloned = await cloneRepoIntoProject(workspace.projectId, {
      repo: input.repo,
      branch: input.branch,
      provider: input.provider,
    });

    if (!cloned.ok || !cloned.files) {
      await workspace.rollback();
      reportBootFailure({
        message: cloned.message ?? 'The repository could not be imported.',
        retryable: cloned.retryable ?? false,
      });

      return { ok: false, reconnect: cloned.reconnect, message: cloned.message };
    }

    /*
     * The project was registered before the clone, so it was recorded as BabylonJS; the repo's tree is
     * now known, so set the platform its framework folder shows. The repo REPLACES the project's files,
     * so its folders are the project's platform even on an import into an open project. Never throws —
     * a failed update is a wrong label, never a failed (and rolled back) import.
     */
    const platform = await recordImportPlatform(workspace.projectId, Object.keys(cloned.files));

    /*
     * The project's own folder first, which the hand-off's page load mounts from: a tab closed during the rest of
     * the import leaves a project with all its files. An import into an open project has its folder already.
     */
    await workspace.folder?.update({ platform });
    await workspace.folder?.write(projectFilesFromMap(cloned.files));

    /*
     * `protectForRepoRestore` — the repo map is authoritative about everything EXCEPT the secret family,
     * which `isSecretPath` kept out of it. Treating it as the whole truth would delete a `.env` the user
     * had already put in the workspace (§4.5.4b's restore rule; the same call the pull path makes).
     */
    bootProgress.set({ step: 'files', done: 0, total: Object.keys(cloned.files).length });
    await workbenchStore.restoreFiles(cloned.files, {
      protect: protectForRepoRestore,
      onProgress: (done, total) => bootProgress.set({ step: 'files', done, total }),
    });

    /*
     * The write resolving is not the map having finished changing — the watcher's tail is still arriving,
     * an RTT per file on a server sandbox. `IMPORT_SETTLE_OPTIONS`, never a re-derived copy and never a
     * blind `setTimeout`: too short on a cold VM, pure dead time on a warm one.
     */
    bootProgress.set({ step: 'settling' });
    await settleAfterCreation({
      ...IMPORT_SETTLE_OPTIONS,
      readCount: () => Object.keys(workbenchStore.files.get()).length,
    });

    // From here on every change in the workspace reaches the folder. Never throws; a disk that refuses says so.
    await ensureFolderForProject(workspace.projectId);

    /*
     * The first undo point (`import-checkpoint.ts`), shared with the folder door. Best-effort: a failed
     * checkpoint must not fail an import whose files are already correctly on disk. The clone's own tree is
     * handed in because it IS the project, so there is nothing to re-read out of the sandbox.
     */
    await checkpointImportedProject({
      projectId: workspace.projectId,
      name: cloned.repo ?? name,
      files: cloned.files,
    });

    /*
     * 🔴 AN IMPORTED PROJECT IS BORN LINKED (§4.5.4b).
     *
     * The documented lifecycle is UNLINKED → SAVE = LINK → LINKED, and an import is a fourth entry
     * point into it: this project's code demonstrably already lives in a repository — we just read it
     * from there — so calling it UNLINKED would be false, and would ask the user to "save" a game that
     * is saved.
     *
     * ⚠️ Best-effort, and the ORDER is why: the files are already correct on disk and already checkpointed, so
     * a link failure is a missing address, not lost work. It is reported and the project stays honestly
     * unlinked.
     *
     * The provider is sent EXPLICITLY. A GitLab import that let the route's `github` default stand
     * would record a project whose every later push resolves the wrong token against the wrong host.
     */
    if (cloned.repo && cloned.branch && cloned.provider) {
      /*
       * ⚠️ The `try` is not politeness, and it is not redundant with `linkProjectToRepo`'s own
       * never-throws contract. This block sits INSIDE the function's outer `catch`, whose job is to
       * roll the project back — so a link that threw for any reason at all (a future refactor, a
       * `fetch` polyfill that rejects outside the helper's own guard) would DELETE a project whose
       * files are already correct on disk and already checkpointed, over a pointer. Best-effort has
       * to be enforced at the call site, or "best-effort" is only true for the failure shape that was
       * imagined when it was written.
       */
      try {
        const linked = await linkProjectToRepo(workspace.projectId, {
          repo: cloned.repo,
          branch: cloned.branch,
          provider: cloned.provider,

          /*
           * The commit these files ARE. Omitting it made every fresh clone mount as `diverged`
           * against itself — see the `link` branch of `api.projects.$projectId.github.ts` for the
           * measurement and for the three user-visible symptoms it produced.
           */
          head: cloned.head,
        });

        if (!linked.ok) {
          reportMissingLink(cloned.repo, linked.message);
        } else if (db && cloned.head) {
          /*
           * The checkpoint written above IS the repo's bytes, so it is not unsaved work.
           *
           * `markSynced`'s contract — "ONLY after a push actually lands" — is about not claiming
           * durability the platform has not achieved. That concern is satisfied here in the other
           * direction: these bytes were READ from the commit we just recorded, so the browser and the
           * repo genuinely agree. Skipping it leaves `localSeq > syncedSeq`, i.e. `unsavedWork`, and a
           * project that has never been touched opens saying it has changes to commit — which trains
           * the user to ignore the one indicator that tells them their work is at risk.
           *
           * Gated on the link having LANDED and on a head existing: without either, the project is
           * honestly unlinked and there is nothing for this to be true against.
           */
          try {
            await markSynced(db, workspace.projectId);
          } catch (error) {
            // A missing sync mark costs an inaccurate badge, never bytes. Never fail an import for it.
            logger.error(`Imported ${cloned.repo} but could not mark the checkpoint synced`, error);
          }
        }
      } catch (error) {
        reportMissingLink(cloned.repo, (error as Error).message);
      }
    }

    // After the link, so a tab closed before it gets the link when the project is opened again.
    await workspace.folder?.markComplete();

    const commands = await detectProjectCommands(textFilesFor(cloned.files), {
      nativeAddons: await runtimeSupportsNativeAddons(),
    });
    const commandsMessage = createCommandsMessage(commands);

    const messages: Message[] = [
      describeImport({
        repo: cloned.repo ?? input.repo,
        branch: cloned.branch ?? 'default',
        fileCount: Object.keys(cloned.files).length,
        skippedSecrets: cloned.skippedSecrets ?? [],
      }),
    ];

    if (commandsMessage) {
      messages.push(commandsMessage);
    }

    /*
     * BOTH pointers. The clone button used to send only `projectId` and the `/git?url=` route only
     * `gitUrl`, so each imported chat was missing half of what it took to reopen: without the project id
     * the reloaded chat has no sandbox to boot, and without the URL nothing records where the code came
     * from. `importChat` is the single choke point (it arms the import tail before navigating), so this
     * is the one place either can be got right.
     */
    await input.importChat(`Git Project:${name}`, messages, { projectId: workspace.projectId, gitUrl: input.repo });

    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`Import of ${input.repo} failed`, error);

    // No orphan: a project registered a moment ago that never received files is an empty card and a VM.
    await workspace?.rollback();
    reportBootFailure({ message, retryable: true });

    return { ok: false, message };
  } finally {
    /*
     * `endBootPhase`, never `bootProgress.set({step:'idle'})` — the literal reset would stomp the
     * `failed` phase this function may just have written, taking down the only sentence explaining what
     * went wrong a fraction of a second after it appeared.
     */
    endBootPhase();
  }
}
