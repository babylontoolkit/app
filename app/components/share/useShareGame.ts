/**
 * The client half of Share (SPEC §4.8).
 *
 * Publishing is: run `npm run build` in the user's sandbox (the server NEVER executes user code, §5), read the
 * resulting `dist/` as a byte-faithful `SerializedFileMap`, and send it with the game's card. The build is all
 * that leaves the computer: no project file travels, and source maps are left behind because they carry the
 * source (`~/lib/share/source-maps`).
 *
 * The build-and-read machinery is the SAME one the deploy buttons use (`useVercelDeploy`) — a `build`
 * action through the artifact runner, then a recursive read of the output directory as bytes. Reusing
 * it is deliberate: the binary-faithfulness (base64 for every image/font/wasm) is already proven there,
 * and a share that shipped corrupted assets would be worse than no share (§4.8).
 *
 * This hook owns the async flow; the dialog renders its outcomes. `project-game.ts` owns the tie between the
 * project's folder and its game.
 */
import { useState } from 'react';
import { toast } from 'react-toastify';
import { sandbox } from '~/lib/sandbox';
import { workbenchStore } from '~/lib/stores/workbench';
import { path } from '~/utils/path';
import { bytesToBase64, isBinaryPath } from '~/lib/binary/binary-files';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { ActionCallbackData } from '~/lib/runtime/message-parser';
import type { ChecklistFinding } from '~/types/share';
import { buildOutputCandidates } from '~/lib/sandbox/build-output';
import { ActionRunner } from '~/lib/runtime/action-runner';
import { SHARE_BUILD_COMMAND } from '~/lib/runtime/build-command';
import { streamingState } from '~/lib/stores/streaming';
import { decidePublishReadiness } from '~/lib/chat/publish-readiness';
import { syncListedSimpleBoards } from '~/lib/game-backend/simple-board-sync';
import { gameServicesEnabledInFiles } from '~/lib/game-backend/player-services-stamp';
import { describeBuildFailure } from '~/lib/share/build-failure';
import {
  checkRepository,
  publishGame,
  PublishedGameError,
  type GameCardFields,
} from '~/lib/share/published-games-client';
import { isSourceMap } from '~/lib/share/source-maps';
import { REMIX_SETTING_FILE_PATH, readRemixRepository, writeRemixRepository } from '~/lib/share/remix-setting';
import { refreshSavedCopiesSoon } from '~/lib/persistence/refresh-saved-copies';
import { toSandboxStoreKey } from '~/lib/common/sandbox-paths';
import { WORK_DIR } from '~/utils/constants';
import type { PublishedGameCard } from '~/types/published-game';
import { rememberProjectGame } from './project-game';

/**
 * A build that failed, carrying the compiler log.
 *
 * A plain `Error` has one string, and the whole defect being fixed here is that one string was all
 * the user ever got (`build-failure.ts`). The class exists so the log survives the throw.
 */
class BuildFailedError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'BuildFailedError';
  }
}

export interface PublishOptions {
  projectId: string;
  card: GameCardFields;

  /** The game to update. Absent = a new game. */
  game?: PublishedGameCard;

  /** The largest build the server takes, in MB, so an oversized one is refused before it is sent. */
  maxBuildMb: number;

  /** Set once the user has seen and accepted non-blocking warnings. */
  acknowledgeWarnings?: boolean;
}

export type ShareOutcome =
  | {
      status: 'published';
      game: PublishedGameCard;

      /**
       * Set when the game is online but the project's folder could not write down which game it is. The user
       * must be told: the next publish would make a second game.
       */
      linkProblem?: string;

      /**
       * Set when the game's remix setting (`src/config/codewrx.ts`) could not be written before the build, so
       * the game's own badge still shows the old address (D16).
       */
      badgeProblem?: string;
    }
  | { status: 'blocked'; findings: ChecklistFinding[] }
  | { status: 'needs-acknowledgement'; findings: ChecklistFinding[] }

  /** The repository address was refused. Shown beside its field; nothing was built or sent. */
  | { status: 'repository-refused'; message: string }

  /**
   * `detail` is the build log when the build is what failed — the compiler's own words, which name
   * the file and line. It is ADDITIVE: `message` always stands alone, so a surface that renders only
   * the message is still correct, merely less useful.
   */
  | { status: 'error'; message: string; detail?: string; buildFailed?: boolean };

const BYTES_PER_MB = 1024 * 1024;

/** Read a built output directory into a byte-faithful SerializedFileMap, without its source maps. */
async function readDist(finalBuildPath: string): Promise<SerializedFileMap> {
  const container = await sandbox;
  const files: SerializedFileMap = {};

  async function walk(dirPath: string): Promise<void> {
    const entries = await container.fs.readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);

      if (entry.isFile()) {
        const bytes = await container.fs.readFile(fullPath);
        const relative = fullPath.replace(finalBuildPath, '').replace(/^\/+/, '');
        const binary = isBinaryPath(fullPath);
        const content = binary ? bytesToBase64(bytes) : new TextDecoder().decode(bytes);

        if (!isSourceMap(relative, binary ? undefined : content)) {
          files[relative] = { type: 'file', isBinary: binary, content, size: bytes.byteLength };
        }
      } else if (entry.isDirectory()) {
        await walk(fullPath);
      }
    }
  }

  await walk(finalBuildPath);

  return files;
}

/**
 * Run the SHARE build in the sandbox and return the output directory, or throw with the log.
 *
 * `SHARE_BUILD_COMMAND` passes `--base=./` on the CLI (T17b): a share is served under `/play/<id>/`,
 * and the template's `base: "/"` made every published game request `/index.js` at the origin root —
 * a 404 whose body is the builder's own HTML shell, i.e. a game that publishes fine and never boots.
 * The CLI flag overrides the project's vite config, so this repairs existing projects too.
 */
async function buildProject(): Promise<string> {
  const artifact = workbenchStore.firstArtifact;

  // A project opened from its folder, with no reply of the agent in the chat, has no runner of its own.
  const runner = artifact?.runner ?? new ActionRunner(sandbox, () => workbenchStore.boltTerminal);
  const actionId = 'share-build-' + Date.now();
  const actionData: ActionCallbackData = {
    messageId: 'share build',
    artifactId: artifact?.id ?? 'share build',
    actionId,
    action: { type: 'build' as const, content: SHARE_BUILD_COMMAND },
  };

  runner.addAction(actionData);
  await runner.runAction(actionData);

  const buildOutput = runner.buildOutput;

  if (!buildOutput || buildOutput.exitCode !== 0) {
    /*
     * 🔴 The compiler log travels. This used to throw a hardcoded sentence and drop `buildOutput`
     * entirely, so a project that simply did not compile produced "fix the errors in the editor"
     * with nothing naming the error — and the only conclusion available to the user was that Share
     * was broken (`build-failure.ts` records the live case). A stalled build is still NOT a broken
     * project (`build-stall.ts`); `describeBuildFailure` keeps the two apart.
     */
    const failure = describeBuildFailure({
      exitCode: buildOutput?.exitCode ?? 1,
      output: buildOutput?.output ?? '',
      stalledReason: buildOutput?.stalledReason,
    });

    throw new BuildFailedError(failure.message, failure.detail);
  }

  const container = await sandbox;

  for (const dir of buildOutputCandidates(buildOutput.path)) {
    try {
      await container.fs.readdir(dir);
      return dir;
    } catch {
      continue;
    }
  }

  throw new Error('Could not find the build output directory.');
}

/** Refuse an oversized build here: sending it only to have it refused could take minutes. */
function assertFits(dist: SerializedFileMap, maxBuildMb: number): void {
  const bytes = Object.values(dist).reduce(
    (total, dirent) => total + (dirent?.type === 'file' ? (dirent.size ?? 0) : 0),
    0,
  );

  if (bytes > maxBuildMb * BYTES_PER_MB) {
    throw new Error(
      `Your finished game is ${(bytes / BYTES_PER_MB).toFixed(1)} MB. The limit is ${maxBuildMb} MB, so make its ` +
        'models, textures or audio smaller and try again.',
    );
  }
}

/** The address to publish with: checked before the build, which takes minutes. */
async function checkedCard({ card, game }: PublishOptions): Promise<GameCardFields> {
  if (!card.repositoryUrl || card.repositoryUrl === game?.repositoryUrl) {
    return card;
  }

  return { ...card, repositoryUrl: await checkRepository(card.repositoryUrl) };
}

/**
 * The text of the project's remix setting file, from the file list, or `undefined` when the project has none.
 * @returns The file's text.
 */
export function readProjectRemixSource(): string | undefined {
  const file = workbenchStore.files.get()[toSandboxStoreKey(REMIX_SETTING_FILE_PATH, WORK_DIR)];

  return file?.type === 'file' && !file.isBinary ? file.content : undefined;
}

/**
 * The repository address written in the project's game, to fill an empty field of the Share window (D16).
 * @returns The address, or `undefined` when the project has no such setting or it is empty.
 */
export function readProjectRemixRepository(): string | undefined {
  const source = readProjectRemixSource();

  return (source && readRemixRepository(source)) || undefined;
}

/** The address the game will have once this share is stored: the card's, or the one it already has. */
function repositoryAfterShare(card: GameCardFields, game: PublishedGameCard | undefined): string {
  return card.repositoryUrl === undefined ? (game?.repositoryUrl ?? '') : (card.repositoryUrl ?? '');
}

/**
 * Write the repository address into the game's `REMIX_REPOSITORY_URL` before the build, so its badge says the
 * same as our Gallery (D16). Saved like an editor save: the sandbox, the file list and the project's folder all
 * get it. A project without the file or the line is shared as it is.
 * @param repositoryUrl - The checked address, or `''` to clear the setting.
 * @returns Why the file could not be written, or `undefined` when it was written or needed no change.
 */
export async function saveRemixSetting(repositoryUrl: string): Promise<string | undefined> {
  const source = readProjectRemixSource();
  const updated = source === undefined ? undefined : writeRemixRepository(source, repositoryUrl);

  if (updated === undefined || updated === source) {
    return undefined;
  }

  try {
    await workbenchStore.writeAgentFile(REMIX_SETTING_FILE_PATH, updated);
    refreshSavedCopiesSoon('share remix setting');

    return undefined;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'The file could not be written.';

    return `${REMIX_SETTING_FILE_PATH} could not be saved (${reason}), so your game's badge still shows the old remix address.`;
  }
}

/** Write the game into the project's folder. Returns why it could not, if it could not. */
async function describeLinkProblem(projectId: string, shareId: string): Promise<string | undefined> {
  try {
    await rememberProjectGame(projectId, shareId);

    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : 'The project folder could not be written.';
  }
}

/**
 * Check the address, write it into the game, build, send and link. Throws for everything that is not an answer
 * of the checklist.
 */
async function buildAndPublish(options: PublishOptions): Promise<ShareOutcome> {
  const card = await checkedCard(options);

  /*
   * The game's listed default leaderboards exist before its first player posts to them. Never blocks the publish, and
   * sends nothing while the project's game services are off (game-services-gate D3).
   */
  if (gameServicesEnabledInFiles(workbenchStore.files.get())) {
    await syncListedSimpleBoards(options.projectId, { force: true });
  }

  const badgeProblem = await saveRemixSetting(repositoryAfterShare(card, options.game));
  const dist = await readDist(await buildProject());

  assertFits(dist, options.maxBuildMb);

  const answer = await publishGame({
    ...card,
    dist,
    shareId: options.game?.shareId,
    acknowledgeWarnings: options.acknowledgeWarnings,
  });

  if (answer.status !== 'published') {
    return answer;
  }

  return { ...answer, linkProblem: await describeLinkProblem(options.projectId, answer.game.shareId), badgeProblem };
}

function outcomeOfFailure(error: unknown): ShareOutcome {
  if (error instanceof PublishedGameError && error.field === 'repositoryUrl') {
    return { status: 'repository-refused', message: error.message };
  }

  const buildFailed = error instanceof BuildFailedError;

  return {
    status: 'error',
    message: error instanceof Error ? error.message : 'Sharing failed.',
    detail: buildFailed ? error.detail : undefined,
    buildFailed,
  };
}

/** Share the open project. `isPublishing` covers the check, the remix setting, the build and the upload. */
export function useShareGame() {
  const [isPublishing, setIsPublishing] = useState(false);

  const publish = async (options: PublishOptions): Promise<ShareOutcome> => {
    /*
     * Refuse to build while a generation is streaming or file actions are still applying (T17):
     * publishing mid-write ships a half-written game with a green "Build Completed" over it.
     */
    const readiness = decidePublishReadiness({
      streaming: streamingState.get(),
      actions: Object.values(workbenchStore.firstArtifact?.runner.actions.get() ?? {}).map((action) => ({
        status: action.status,
        type: action.type,
      })),
    });

    if (!readiness.ready) {
      toast.warn(readiness.reason);

      return { status: 'error', message: readiness.reason ?? 'The project is still being written.' };
    }

    setIsPublishing(true);

    try {
      return await buildAndPublish(options);
    } catch (error) {
      return outcomeOfFailure(error);
    } finally {
      setIsPublishing(false);
    }
  };

  return { isPublishing, publish };
}
