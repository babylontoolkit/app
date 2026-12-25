import type { ProjectSource } from '~/lib/local-project/undo-history';
import { atom, map, type MapStore, type ReadableAtom, type WritableAtom } from 'nanostores';
import type { EditorDocument, ScrollPosition } from '~/components/editor/codemirror/CodeMirrorEditor';
import { ActionRunner } from '~/lib/runtime/action-runner';
import type { ActionCallbackData, ArtifactCallbackData } from '~/lib/runtime/message-parser';
import { sandbox, type SandboxFileSystem } from '~/lib/sandbox';
import type { ITerminal } from '~/types/terminal';
import { unreachable } from '~/utils/unreachable';
import { EditorStore } from './editor';
import { FilesStore, type FileMap } from './files';
import { PreviewsStore } from './previews';
import { requestPreviewReload } from './preview-reload';
import { TerminalStore } from './terminal';
import JSZip from 'jszip';
import fileSaver from 'file-saver';
import { Octokit, type RestEndpointMethodTypes } from '@octokit/rest';
import { path } from '~/utils/path';
import { extractRelativePath } from '~/utils/diff';
import { description } from '~/lib/persistence';
import { refreshSavedCopiesSoon } from '~/lib/persistence/refresh-saved-copies';
import Cookies from 'js-cookie';
import { createSampler } from '~/utils/sampler';
import type { ActionAlert, DeployAlert, SupabaseAlert } from '~/types/actions';
import { PREVIEW_RECOVERY_SETTLE_MS, shouldClearStalePreviewAlert } from './preview-alert';
import type { GitLabCommitAction } from '~/types/GitLab';
import { bytesToBase64, type SerializedFileMap } from '~/lib/binary/binary-files';
import { createScopedLogger } from '~/utils/logger';
import { toast } from 'react-toastify';
import { createExecutionQueue } from './execution-queue';
import { toProjectRelativePath, toSandboxStoreKey } from '~/lib/common/sandbox-paths';
import { WORK_DIR } from '~/utils/constants';

const logger = createScopedLogger('WorkbenchStore');

const { saveAs } = fileSaver;

export interface ArtifactState {
  id: string;
  title: string;
  type?: string;
  closed: boolean;
  runner: ActionRunner;
}

export type ArtifactUpdateState = Pick<ArtifactState, 'title' | 'closed'>;

type Artifacts = MapStore<Record<string, ArtifactState>>;

export type WorkbenchViewType = 'code' | 'diff' | 'preview';

/** The project's own `.env` files, in its root. Vite restarts its server whenever one is written. */
const ROOT_ENV_FILE = /^\.env(\..+)?$/;

/**
 * Whether a write would leave a root `.env` file exactly as it is. Writing it anyway would restart the
 * dev server for nothing.
 * @param files - The sandbox's file system.
 * @param projectRelativePath - The file about to be written.
 * @param content - The content about to be written.
 * @returns True when the file is a root `.env` file that already has this content.
 */
async function isUnchangedEnvFile(
  files: SandboxFileSystem,
  projectRelativePath: string,
  content: string,
): Promise<boolean> {
  if (!ROOT_ENV_FILE.test(projectRelativePath)) {
    return false;
  }

  try {
    return (await files.readFile(projectRelativePath, 'utf-8')) === content;
  } catch {
    // The file does not exist yet.
    return false;
  }
}

export class WorkbenchStore {
  #previewsStore = new PreviewsStore(sandbox);
  #filesStore = new FilesStore(sandbox);
  #editorStore = new EditorStore(this.#filesStore);
  #terminalStore = new TerminalStore(sandbox);

  #reloadedMessages = new Set<string>();

  /** Pending settle timer for `notePreviewLoaded` — a rapid reload restarts it rather than stacking. */
  #previewRecoveryTimer: ReturnType<typeof setTimeout> | undefined;

  artifacts: Artifacts = import.meta.hot?.data.artifacts ?? map({});

  showWorkbench: WritableAtom<boolean> = import.meta.hot?.data.showWorkbench ?? atom(false);
  currentView: WritableAtom<WorkbenchViewType> = import.meta.hot?.data.currentView ?? atom('code');
  unsavedFiles: WritableAtom<Set<string>> = import.meta.hot?.data.unsavedFiles ?? atom(new Set<string>());
  actionAlert: WritableAtom<ActionAlert | undefined> =
    import.meta.hot?.data.actionAlert ?? atom<ActionAlert | undefined>(undefined);
  supabaseAlert: WritableAtom<SupabaseAlert | undefined> =
    import.meta.hot?.data.supabaseAlert ?? atom<SupabaseAlert | undefined>(undefined);
  deployAlert: WritableAtom<DeployAlert | undefined> =
    import.meta.hot?.data.deployAlert ?? atom<DeployAlert | undefined>(undefined);
  modifiedFiles = new Set<string>();
  artifactIdList: string[] = [];

  /**
   * The serial queue every artifact action runs through — see `execution-queue.ts` for why it is a
   * module rather than the one-line `.then` chain it used to be (a single throwing action poisoned it
   * permanently and silently stopped every later action from running).
   */
  #globalExecutionQueue = createExecutionQueue({
    onError: (error) => {
      /*
       * LOUD, both ways. The log is for us; the toast is because the user is looking at an artifact row
       * that is about to stop moving, and an action that did not run must never pass for one that did
       * (`spec/fail-loud.md`).
       */
      logger.error('An artifact action failed', error);
      toast.error(
        `An action in this artifact could not be completed: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
  constructor() {
    if (import.meta.hot) {
      import.meta.hot.data.artifacts = this.artifacts;
      import.meta.hot.data.unsavedFiles = this.unsavedFiles;
      import.meta.hot.data.showWorkbench = this.showWorkbench;
      import.meta.hot.data.currentView = this.currentView;
      import.meta.hot.data.actionAlert = this.actionAlert;
      import.meta.hot.data.supabaseAlert = this.supabaseAlert;
      import.meta.hot.data.deployAlert = this.deployAlert;

      // Ensure binary files are properly preserved across hot reloads
      const filesMap = this.files.get();

      for (const [path, dirent] of Object.entries(filesMap)) {
        if (dirent?.type === 'file' && dirent.isBinary && dirent.content) {
          // Make sure binary content is preserved
          this.files.setKey(path, { ...dirent });
        }
      }
    }
  }

  addToExecutionQueue(callback: () => Promise<void>) {
    this.#globalExecutionQueue.add(callback);
  }

  get previews() {
    return this.#previewsStore.previews;
  }

  /**
   * The URL to (re)load a preview with — re-minted first if its credential is close to expiring.
   *
   * The reload button used to assign `iframe.src = iframe.src`, which re-requests the same, possibly
   * dead, token; on a provider with expiring preview credentials that reloads the 401 page.
   */
  currentPreviewUrl(port: number): Promise<string | undefined> {
    return this.#previewsStore.currentPreviewUrl(port);
  }

  /**
   * Re-render every running preview (§4.16).
   *
   * Exists for ASSETS that appear WITHOUT a module graph change. Vite's HMR is driven by module
   * invalidation, so writing a new file into `public/` invalidates nothing and reloads nothing — and
   * an `<img>` whose request already 404'd is never retried by the browser. That is the exact shape
   * of a media render (§4.16 async-enqueue): the model writes `<img src="/assets/generated/x.png">`
   * in the same turn it commissions the art, so the page renders and 404s the image ~30 seconds
   * BEFORE the bytes exist. Nothing then asks for it again, so the finished render is invisible until
   * the user manually reloads the preview — which reads as "image generation is broken".
   */
  refreshPreviews() {
    /*
     * ⚠️ `refreshAllPreviews()` alone does NOT refresh THIS tab — it only posts to the
     * BroadcastChannel, and a BroadcastChannel never delivers to the context that posted it. So the
     * local reload has to be driven here, and the broadcast is what carries it to any other tab.
     */
    /*
     * 🔴 THIS USED TO CALL `refreshPreview` PER PREVIEW, AND THAT DID NOTHING (fixed 2026-08-22).
     *
     * That method flips `PreviewInfo.ready` false→true inside a `requestAnimationFrame` — and `ready`
     * has **no readers**: it is written in three places in `previews.ts` and read nowhere in the app.
     * The iframe carries no `key` and its `src` was unchanged, so React re-rendered an identical
     * element and the browser was never asked for anything. The comment above described a "local
     * remount" that had never happened, which is why §4.16's generated media stayed invisible until a
     * manual reload and why a branch switch showed the previous branch's page.
     *
     * `requestPreviewReload()` is answered by `Preview.tsx`, which owns the iframe ref and re-mints an
     * expiring preview URL before assigning `src` — the only path that genuinely reloads.
     */
    requestPreviewReload();

    this.#previewsStore.refreshAllPreviews();
  }

  get files() {
    return this.#filesStore.files;
  }

  /**
   * Serialize the project for transport (snapshots, share builds, GitHub sync), reading
   * real bytes for binaries from the sandbox (SPEC §1.3 principle 10).
   */
  /** The project file by file, for a checkpoint — see `FilesStore.openForReading`. */
  openForReading(): Promise<ProjectSource> {
    return this.#filesStore.openForReading();
  }

  /** `strict` refuses a map missing binaries it could not read — see `FilesStore.serializeFiles`. */
  serializeFiles(options?: { strict?: boolean }): Promise<SerializedFileMap> {
    return this.#filesStore.serializeFiles(options);
  }

  /** Materialize a serialized project back into the sandbox, byte-faithfully. */
  restoreFiles(
    files: SerializedFileMap,
    options?: { protect?: (path: string) => boolean; onProgress?: (done: number, total: number) => void },
  ): Promise<void> {
    return this.#filesStore.restoreFiles(files, options);
  }

  /** Read a binary file's real bytes. `File.content` is always empty for binaries. */
  readBinaryFile(filePath: string): Promise<Uint8Array> {
    return this.#filesStore.readBinaryFile(filePath);
  }

  /** Force a full re-scan of the sandbox FS, rebuilding the file map from disk truth. */
  refreshFiles(onProgress?: (done: number, total: number) => void): Promise<void> {
    return this.#filesStore.refreshFiles(onProgress);
  }

  get currentDocument(): ReadableAtom<EditorDocument | undefined> {
    return this.#editorStore.currentDocument;
  }

  get selectedFile(): ReadableAtom<string | undefined> {
    return this.#editorStore.selectedFile;
  }

  get firstArtifact(): ArtifactState | undefined {
    return this.#getArtifact(this.artifactIdList[0]);
  }

  get filesCount(): number {
    return this.#filesStore.filesCount;
  }

  get showTerminal() {
    return this.#terminalStore.showTerminal;
  }
  get boltTerminal() {
    return this.#terminalStore.boltTerminal;
  }
  get alert() {
    return this.actionAlert;
  }
  clearAlert() {
    this.actionAlert.set(undefined);
  }

  /**
   * The preview iframe finished loading a document — a candidate RECOVERY.
   *
   * A preview alert describes one page load, and until now nothing ever retired it: a transient error
   * (a module request answered with the SPA fallback HTML while Vite reloaded after a git sync) left a
   * permanent banner — carrying a PAID "Ask" button — beside a preview that had already healed.
   *
   * We do not clear immediately. An error thrown *during* this new document's load fires BEFORE its
   * `load` event, so clearing on the event itself would silence a live failure — much worse than
   * showing a stale one. Instead we settle: after `PREVIEW_RECOVERY_SETTLE_MS`, clear only if the
   * alert still predates this load. A genuinely broken preview re-raises within that window (with a
   * newer `raisedAt`) and its banner correctly survives.
   */
  notePreviewLoaded() {
    const loadCompletedAt = Date.now();

    if (this.#previewRecoveryTimer !== undefined) {
      clearTimeout(this.#previewRecoveryTimer);
    }

    this.#previewRecoveryTimer = setTimeout(() => {
      this.#previewRecoveryTimer = undefined;

      if (shouldClearStalePreviewAlert(this.actionAlert.get(), loadCompletedAt)) {
        this.actionAlert.set(undefined);
      }
    }, PREVIEW_RECOVERY_SETTLE_MS);
  }

  get SupabaseAlert() {
    return this.supabaseAlert;
  }

  clearSupabaseAlert() {
    this.supabaseAlert.set(undefined);
  }

  get DeployAlert() {
    return this.deployAlert;
  }

  clearDeployAlert() {
    this.deployAlert.set(undefined);
  }

  toggleTerminal(value?: boolean) {
    this.#terminalStore.toggleTerminal(value);
  }

  attachTerminal(terminal: ITerminal) {
    this.#terminalStore.attachTerminal(terminal);
  }
  attachBoltTerminal(terminal: ITerminal) {
    this.#terminalStore.attachBoltTerminal(terminal);
  }

  detachTerminal(terminal: ITerminal) {
    this.#terminalStore.detachTerminal(terminal);
  }

  onTerminalResize(cols: number, rows: number) {
    this.#terminalStore.onTerminalResize(cols, rows);
  }

  setDocuments(files: FileMap) {
    this.#editorStore.setDocuments(files);

    if (this.#filesStore.filesCount > 0 && this.currentDocument.get() === undefined) {
      // we find the first file and select it
      for (const [filePath, dirent] of Object.entries(files)) {
        if (dirent?.type === 'file') {
          this.setSelectedFile(filePath);
          break;
        }
      }
    }
  }

  setShowWorkbench(show: boolean) {
    this.showWorkbench.set(show);
  }

  setCurrentDocumentContent(newContent: string) {
    const filePath = this.currentDocument.get()?.filePath;

    if (!filePath) {
      return;
    }

    const originalContent = this.#filesStore.getFile(filePath)?.content;
    const unsavedChanges = originalContent !== undefined && originalContent !== newContent;

    this.#editorStore.updateFile(filePath, newContent);

    const currentDocument = this.currentDocument.get();

    if (currentDocument) {
      const previousUnsavedFiles = this.unsavedFiles.get();

      if (unsavedChanges && previousUnsavedFiles.has(currentDocument.filePath)) {
        return;
      }

      const newUnsavedFiles = new Set(previousUnsavedFiles);

      if (unsavedChanges) {
        newUnsavedFiles.add(currentDocument.filePath);
      } else {
        newUnsavedFiles.delete(currentDocument.filePath);
      }

      this.unsavedFiles.set(newUnsavedFiles);
    }
  }

  setCurrentDocumentScrollPosition(position: ScrollPosition) {
    const editorDocument = this.currentDocument.get();

    if (!editorDocument) {
      return;
    }

    const { filePath } = editorDocument;

    this.#editorStore.updateScrollPosition(filePath, position);
  }

  setSelectedFile(filePath: string | undefined) {
    this.#editorStore.setSelectedFile(filePath);
  }

  /**
   * Write the open document to the store and the sandbox FS. NO persistence trigger.
   *
   * Split out because the agent's action runner saves files through this class too (`_runAction`), and
   * an agent write must NOT schedule a top-up: the generation is about to checkpoint both saved copies
   * itself (`checkpointProject`), so a trigger here would append a redundant top-up row ~4s later — a
   * second whole-project strict serialize and upload per generation, and a 20-slot history that holds
   * ten undo points instead of twenty. Which of the two callers is a USER action is the whole question,
   * and it is answerable here and nowhere further down (`FilesStore.saveFile` cannot tell them apart).
   */
  async #writeDocument(filePath: string) {
    const documents = this.#editorStore.documents.get();
    const document = documents[filePath];

    if (document === undefined) {
      return false;
    }

    /*
     * For scoped locks, we would need to implement diff checking here
     * to determine if the user is modifying existing code or just adding new code
     * This is a more complex feature that would be implemented in a future update
     */

    await this.#filesStore.saveFile(filePath, document.value);

    const newUnsavedFiles = new Set(this.unsavedFiles.get());
    newUnsavedFiles.delete(filePath);

    this.unsavedFiles.set(newUnsavedFiles);

    return true;
  }

  /**
   * Write one TEXT file on the agent's behalf — the tool loop's `write_file` / `edit_file` (tool-loop
   * plan D6).
   *
   * 🔴 **An agent write must NOT trigger a persistence top-up.** Never `createFile`/`saveFile`/
   * `refreshSavedCopiesSoon` here: the generation checkpoints both saved copies itself when it finishes.
   * The sandbox FS write is followed by `recordAgentWrite` (write-through into the file map, keyed via
   * `toSandboxStoreKey`), so anything that serializes the map right after the turn sees these bytes.
   *
   * No `setSelectedFile` and no switch to the code view: the preview stays in front. An editor
   * document that is already open is updated so it does not show stale text.
   *
   * Text only — binaries come from the media tools and never travel through this path.
   */
  async writeAgentFile(projectRelativePath: string, content: string): Promise<void> {
    const rel = toProjectRelativePath(projectRelativePath);

    if (!rel || rel.split('/').some((segment) => segment === '..' || segment === '')) {
      throw new Error(`Invalid project path: ${projectRelativePath}`);
    }

    const sb = await sandbox;
    const dir = path.dirname(rel);

    if (dir && dir !== '.') {
      await sb.fs.mkdir(dir, { recursive: true });
    }

    if (!(await isUnchangedEnvFile(sb.fs, rel, content))) {
      await sb.fs.writeFile(rel, content);
    }

    this.#filesStore.recordAgentWrite(rel, content);

    const key = toSandboxStoreKey(rel, WORK_DIR);

    if (this.#editorStore.documents.get()[key]) {
      this.#editorStore.updateFile(key, content);
    }
  }

  async saveFile(filePath: string) {
    if (!(await this.#writeDocument(filePath))) {
      return;
    }

    /*
     * 🔴 A MANUAL SAVE USED TO REACH NEITHER PERSISTENCE STORE (SPEC §4.5.4c, §4.12).
     *
     * `FilesStore.saveFile` writes the sandbox FS and the file map and stops — and `#modifiedFiles` is
     * diff-tracking for the LLM context (cleared wholesale by `resetAllFileModifications`), not a dirty
     * flag anybody persists from. So a hand-edited file existed on the sandbox disk and in no checkpoint,
     * and the next reload restored the last checkpoint with `protectNothing`, which treats its map as the
     * whole truth: the edit was not merely un-backed-up, it was overwritten. That is the "edits on source
     * files are GONE" half of the report.
     *
     * Debounced and coalesced downstream, so `saveAllFiles`' loop below needs no call of its own.
     */
    refreshSavedCopiesSoon('editor save');
  }

  async saveCurrentDocument() {
    const currentDocument = this.currentDocument.get();

    if (currentDocument === undefined) {
      return;
    }

    await this.saveFile(currentDocument.filePath);
  }

  resetCurrentDocument() {
    const currentDocument = this.currentDocument.get();

    if (currentDocument === undefined) {
      return;
    }

    const { filePath } = currentDocument;
    const file = this.#filesStore.getFile(filePath);

    if (!file) {
      return;
    }

    this.setCurrentDocumentContent(file.content);
  }

  async saveAllFiles() {
    /*
     * No top-up call of its own: every iteration goes through `saveFile`, whose scheduling is a trailing
     * debounce, so N files collapse into ONE write of the project. Adding a second call here would be a
     * second "when do we save" rule for one user action — §4.5.4c invariant 4's failure shape exactly.
     */
    for (const filePath of this.unsavedFiles.get()) {
      await this.saveFile(filePath);
    }
  }

  getFileModifcations() {
    return this.#filesStore.getFileModifications();
  }

  getModifiedFiles() {
    return this.#filesStore.getModifiedFiles();
  }

  /**
   * Drop every recorded "original content" baseline (§4.13a).
   *
   * The baselines feed the `<bolt_file_modifications>` block the model is shown, so after a door
   * that REPLACES the whole tree they describe files that no longer exist — and every later
   * `type="edit"` is computed against fiction. Nothing throws; the diffs are just wrong.
   *
   * ⚠️ **It is the USER-EDIT path whose baselines go stale, not the agent-write path** — worth
   * stating because the reverse is the intuitive reading. `#modifiedFiles` is written by `saveFile`
   * (an editor save) and `createFile`, and NOT by `recordAgentWrite`: the model already knows what
   * it wrote, so the block exists to tell it what the *user* changed underneath it. A branch switch
   * therefore strands exactly the edits the model has not seen.
   */
  resetAllFileModifications() {
    this.#filesStore.resetFileModifications();
  }

  /**
   * Forget every recorded deletion — see `FilesStore.clearDeletedPaths`.
   *
   * Owed by any door that REPLACES the whole tree (a branch switch, a discard, a pull), because
   * `#deletedPaths` describes the tree that is being thrown away and is otherwise applied to its
   * replacement forever.
   */
  clearDeletedPaths() {
    this.#filesStore.clearDeletedPaths();
  }

  /**
   * Lock a file to prevent edits
   * @param filePath Path to the file to lock
   * @returns True if the file was successfully locked
   */
  lockFile(filePath: string) {
    return this.#filesStore.lockFile(filePath);
  }

  /**
   * Lock a folder and all its contents to prevent edits
   * @param folderPath Path to the folder to lock
   * @returns True if the folder was successfully locked
   */
  lockFolder(folderPath: string) {
    return this.#filesStore.lockFolder(folderPath);
  }

  /**
   * Unlock a file to allow edits
   * @param filePath Path to the file to unlock
   * @returns True if the file was successfully unlocked
   */
  unlockFile(filePath: string) {
    return this.#filesStore.unlockFile(filePath);
  }

  /**
   * Unlock a folder and all its contents to allow edits
   * @param folderPath Path to the folder to unlock
   * @returns True if the folder was successfully unlocked
   */
  unlockFolder(folderPath: string) {
    return this.#filesStore.unlockFolder(folderPath);
  }

  /**
   * Check if a file is locked
   * @param filePath Path to the file to check
   * @returns Object with locked status, lock mode, and what caused the lock
   */
  isFileLocked(filePath: string) {
    return this.#filesStore.isFileLocked(filePath);
  }

  /**
   * Check if a folder is locked
   * @param folderPath Path to the folder to check
   * @returns Object with locked status, lock mode, and what caused the lock
   */
  isFolderLocked(folderPath: string) {
    return this.#filesStore.isFolderLocked(folderPath);
  }

  async createFile(filePath: string, content: string | Uint8Array = '') {
    try {
      const success = await this.#filesStore.createFile(filePath, content);

      if (success) {
        this.setSelectedFile(filePath);

        /*
         * For empty files, we need to ensure they're not marked as unsaved
         * Only check for empty string, not empty Uint8Array
         */
        if (typeof content === 'string' && content === '') {
          const newUnsavedFiles = new Set(this.unsavedFiles.get());
          newUnsavedFiles.delete(filePath);
          this.unsavedFiles.set(newUnsavedFiles);
        }

        refreshSavedCopiesSoon('file created');
      }

      return success;
    } catch (error) {
      console.error('Failed to create file:', error);
      throw error;
    }
  }

  async createFolder(folderPath: string) {
    try {
      const success = await this.#filesStore.createFolder(folderPath);

      if (success) {
        refreshSavedCopiesSoon('folder created');
      }

      return success;
    } catch (error) {
      console.error('Failed to create folder:', error);
      throw error;
    }
  }

  async deleteFile(filePath: string) {
    try {
      const currentDocument = this.currentDocument.get();
      const isCurrentFile = currentDocument?.filePath === filePath;

      const success = await this.#filesStore.deleteFile(filePath);

      if (success) {
        const newUnsavedFiles = new Set(this.unsavedFiles.get());

        if (newUnsavedFiles.has(filePath)) {
          newUnsavedFiles.delete(filePath);
          this.unsavedFiles.set(newUnsavedFiles);
        }

        if (isCurrentFile) {
          const files = this.files.get();
          let nextFile: string | undefined = undefined;

          for (const [path, dirent] of Object.entries(files)) {
            if (dirent?.type === 'file') {
              nextFile = path;
              break;
            }
          }

          this.setSelectedFile(nextFile);
        }

        /*
         * 🔴 A DELETION IS THE MIRROR BUG, AND THE LOUDER ONE. An un-checkpointed CREATE is a file that
         * vanishes on reload; an un-checkpointed DELETE is a file that comes BACK, because the restore
         * writes the last checkpoint's map and that map still contains it. Either way the user's action
         * silently did not happen — and `FilesStore.deleteFile` persists only the deleted-paths list,
         * which is watcher bookkeeping, not a checkpoint.
         */
        refreshSavedCopiesSoon('file deleted');
      }

      return success;
    } catch (error) {
      console.error('Failed to delete file:', error);
      throw error;
    }
  }

  async deleteFolder(folderPath: string) {
    try {
      const currentDocument = this.currentDocument.get();
      const isInCurrentFolder = currentDocument?.filePath?.startsWith(folderPath + '/');

      const success = await this.#filesStore.deleteFolder(folderPath);

      if (success) {
        const unsavedFiles = this.unsavedFiles.get();
        const newUnsavedFiles = new Set<string>();

        for (const file of unsavedFiles) {
          if (!file.startsWith(folderPath + '/')) {
            newUnsavedFiles.add(file);
          }
        }

        if (newUnsavedFiles.size !== unsavedFiles.size) {
          this.unsavedFiles.set(newUnsavedFiles);
        }

        if (isInCurrentFolder) {
          const files = this.files.get();
          let nextFile: string | undefined = undefined;

          for (const [path, dirent] of Object.entries(files)) {
            if (dirent?.type === 'file') {
              nextFile = path;
              break;
            }
          }

          this.setSelectedFile(nextFile);
        }

        refreshSavedCopiesSoon('folder deleted');
      }

      return success;
    } catch (error) {
      console.error('Failed to delete folder:', error);
      throw error;
    }
  }

  abortAllActions() {
    // TODO: what do we wanna do and how do we wanna recover from this?
  }

  setReloadedMessages(messages: string[]) {
    this.#reloadedMessages = new Set(messages);
  }

  addArtifact({ messageId, title, id, type }: ArtifactCallbackData) {
    const artifact = this.#getArtifact(id);

    if (artifact) {
      return;
    }

    if (!this.artifactIdList.includes(id)) {
      this.artifactIdList.push(id);
    }

    this.artifacts.setKey(id, {
      id,
      title,
      closed: false,
      type,
      runner: new ActionRunner(
        sandbox,
        () => this.boltTerminal,
        (alert) => {
          if (this.#reloadedMessages.has(messageId)) {
            return;
          }

          this.actionAlert.set(alert);
        },
        (alert) => {
          if (this.#reloadedMessages.has(messageId)) {
            return;
          }

          this.supabaseAlert.set(alert);
        },
        (alert) => {
          if (this.#reloadedMessages.has(messageId)) {
            return;
          }

          this.deployAlert.set(alert);
        },

        /*
         * Write-through: the runner just put these bytes on the sandbox FS, so the map records them
         * NOW rather than a watcher round-trip later. On a server provider that lag is real (network
         * per file), and everything that serializes the map — checkpoints, exports, pushes —
         * otherwise captures a stale prefix of the generation (see FilesStore.recordAgentWrite).
         */
        (filePath, content) => this.#filesStore.recordAgentWrite(filePath, content),
      ),
    });
  }

  updateArtifact({ artifactId }: ArtifactCallbackData, state: Partial<ArtifactUpdateState>) {
    if (!artifactId) {
      return;
    }

    const artifact = this.#getArtifact(artifactId);

    if (!artifact) {
      return;
    }

    this.artifacts.setKey(artifactId, { ...artifact, ...state });
  }
  addAction(data: ActionCallbackData) {
    // this._addAction(data);

    this.addToExecutionQueue(() => this._addAction(data));
  }
  async _addAction(data: ActionCallbackData) {
    const { artifactId } = data;

    const artifact = this.#getArtifact(artifactId);

    if (!artifact) {
      unreachable('Artifact not found');
    }

    return artifact.runner.addAction(data);
  }

  /**
   * Show an action that already happened, without running it (§4.5.4b).
   *
   * Used only when replaying a TRANSCRIPT — a conversation restored alongside a project mounted from
   * the user's own repository. The files are already correct; running the actions again would write
   * stale bodies over them. See `ActionRunner.addAction`'s `asCompleted`.
   */
  addCompletedAction(data: ActionCallbackData) {
    this.addToExecutionQueue(async () => {
      const artifact = this.#getArtifact(data.artifactId);

      if (!artifact) {
        // A transcript is cosmetic. Never `unreachable()` over it — it must not break a mount.
        return;
      }

      artifact.runner.addAction(data, { asCompleted: true });
    });
  }

  runAction(data: ActionCallbackData, isStreaming: boolean = false) {
    if (isStreaming) {
      this.actionStreamSampler(data, isStreaming);
    } else {
      this.addToExecutionQueue(() => this._runAction(data, isStreaming));
    }
  }
  async _runAction(data: ActionCallbackData, isStreaming: boolean = false) {
    const { artifactId } = data;

    const artifact = this.#getArtifact(artifactId);

    if (!artifact) {
      unreachable('Artifact not found');
    }

    const action = artifact.runner.actions.get()[data.actionId];

    if (!action || action.executed) {
      return;
    }

    if (data.action.type === 'file') {
      const activeSandbox = await sandbox;
      const fullPath = path.join(activeSandbox.workdir, data.action.filePath);

      /*
       * For scoped locks, we would need to implement diff checking here
       * to determine if the AI is modifying existing code or just adding new code
       * This is a more complex feature that would be implemented in a future update
       */

      if (this.selectedFile.value !== fullPath) {
        this.setSelectedFile(fullPath);
      }

      if (this.currentView.value !== 'code') {
        this.currentView.set('code');
      }

      const doc = this.#editorStore.documents.get()[fullPath];

      if (!doc) {
        await artifact.runner.runAction(data, isStreaming);
      }

      this.#editorStore.updateFile(fullPath, data.action.content);

      if (!isStreaming && data.action.content) {
        /*
         * `#writeDocument`, NOT `saveFile`: an agent write must not schedule a persistence top-up. The
         * generation checkpoints both saved copies when it finishes — see `#writeDocument`.
         */
        await this.#writeDocument(fullPath);
      }

      if (!isStreaming) {
        await artifact.runner.runAction(data);
        this.resetAllFileModifications();
      }
    } else if (data.action.type === 'edit') {
      /*
       * An edit action is a search/replace patch (§4.2.8), so — unlike a file action — there is no
       * content to stream into the editor as it arrives; half a SEARCH block patches nothing. The
       * runner applies it to the sandbox FS in one shot when the action closes, and the file
       * watcher carries the result back into the file map and the open document.
       *
       * All we do here is show the user WHERE it landed.
       */
      const activeSandbox = await sandbox;
      const fullPath = path.join(activeSandbox.workdir, data.action.filePath);

      if (this.selectedFile.value !== fullPath) {
        this.setSelectedFile(fullPath);
      }

      if (this.currentView.value !== 'code') {
        this.currentView.set('code');
      }

      await artifact.runner.runAction(data);
      this.resetAllFileModifications();
    } else {
      await artifact.runner.runAction(data);
    }
  }

  actionStreamSampler = createSampler(async (data: ActionCallbackData, isStreaming: boolean = false) => {
    return await this._runAction(data, isStreaming);
  }, 100); // TODO: remove this magic number to have it configurable

  #getArtifact(id: string) {
    const artifacts = this.artifacts.get();
    return artifacts[id];
  }

  async downloadZip() {
    const zip = new JSZip();
    const files = this.files.get();

    // Get the project name from the description input, or use a default name
    const projectName = (description.value ?? 'project').toLocaleLowerCase().split(' ').join('_');

    // Generate a simple 6-character hash based on the current timestamp
    const timestampHash = Date.now().toString(36).slice(-6);
    const uniqueProjectName = `${projectName}_${timestampHash}`;

    for (const [filePath, dirent] of Object.entries(files)) {
      if (dirent?.type !== 'file') {
        continue;
      }

      const relativePath = extractRelativePath(filePath);

      /**
       * Binary files carry no content in the store — read their real bytes back from the
       * WebContainer. Exporting a game without its textures, models, and audio would ship
       * a broken project (SPEC §4.8: export is never a lossy path).
       */
      let content: string | Uint8Array;

      if (dirent.isBinary) {
        try {
          content = await this.#filesStore.readBinaryFile(filePath);
        } catch (error) {
          logger.error(`Failed to read binary file for export: ${filePath}`, error);
          continue;
        }
      } else {
        content = dirent.content;
      }

      // split the path into segments
      const pathSegments = relativePath.split('/');

      // if there's more than one segment, we need to create folders
      if (pathSegments.length > 1) {
        let currentFolder = zip;

        for (let i = 0; i < pathSegments.length - 1; i++) {
          currentFolder = currentFolder.folder(pathSegments[i])!;
        }
        currentFolder.file(pathSegments[pathSegments.length - 1], content);
      } else {
        // if there's only one segment, it's a file in the root
        zip.file(relativePath, content);
      }
    }

    // Generate the zip file and save it
    const content = await zip.generateAsync({ type: 'blob' });
    saveAs(content, `${uniqueProjectName}.zip`);
  }

  async syncFiles(targetHandle: FileSystemDirectoryHandle) {
    const files = this.files.get();
    const syncedFiles = [];

    for (const [filePath, dirent] of Object.entries(files)) {
      if (dirent?.type !== 'file') {
        continue;
      }

      // Binaries sync as bytes, not as an empty string (see downloadZip).
      let content: string | Uint8Array;

      if (dirent.isBinary) {
        try {
          content = await this.#filesStore.readBinaryFile(filePath);
        } catch (error) {
          logger.error(`Failed to read binary file for sync: ${filePath}`, error);
          continue;
        }
      } else {
        content = dirent.content;
      }

      const relativePath = extractRelativePath(filePath);
      const pathSegments = relativePath.split('/');
      let currentHandle = targetHandle;

      for (let i = 0; i < pathSegments.length - 1; i++) {
        currentHandle = await currentHandle.getDirectoryHandle(pathSegments[i], { create: true });
      }

      // create or get the file
      const fileHandle = await currentHandle.getFileHandle(pathSegments[pathSegments.length - 1], {
        create: true,
      });

      // write the file content
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();

      syncedFiles.push(relativePath);
    }

    return syncedFiles;
  }

  async pushToRepository(
    provider: 'github' | 'gitlab',
    repoName: string,
    commitMessage?: string,
    username?: string,
    token?: string,
    isPrivate: boolean = false,
    branchName: string = 'main',
  ) {
    try {
      const isGitHub = provider === 'github';
      const isGitLab = provider === 'gitlab';

      const authToken = token || Cookies.get(isGitHub ? 'githubToken' : 'gitlabToken');
      const owner = username || Cookies.get(isGitHub ? 'githubUsername' : 'gitlabUsername');

      if (!authToken || !owner) {
        throw new Error(`${provider} token or username is not set in cookies or provided.`);
      }

      const files = this.files.get();

      if (!files || Object.keys(files).length === 0) {
        throw new Error('No files found to push');
      }

      if (isGitHub) {
        // Initialize Octokit with the auth token
        const octokit = new Octokit({ auth: authToken });

        // Check if the repository already exists before creating it
        let repo: RestEndpointMethodTypes['repos']['get']['response']['data'];
        let visibilityJustChanged = false;

        try {
          const resp = await octokit.repos.get({ owner, repo: repoName });
          repo = resp.data;
          console.log('Repository already exists, using existing repo');

          // Check if we need to update visibility of existing repo
          if (repo.private !== isPrivate) {
            console.log(
              `Updating repository visibility from ${repo.private ? 'private' : 'public'} to ${isPrivate ? 'private' : 'public'}`,
            );

            try {
              // Update repository visibility using the update method
              const { data: updatedRepo } = await octokit.repos.update({
                owner,
                repo: repoName,
                private: isPrivate,
              });

              console.log('Repository visibility updated successfully');
              repo = updatedRepo;
              visibilityJustChanged = true;

              // Add a delay after changing visibility to allow GitHub to fully process the change
              console.log('Waiting for visibility change to propagate...');
              await new Promise((resolve) => setTimeout(resolve, 3000)); // 3 second delay
            } catch (visibilityError) {
              console.error('Failed to update repository visibility:', visibilityError);

              // Continue with push even if visibility update fails
            }
          }
        } catch (error) {
          if (error instanceof Error && 'status' in error && error.status === 404) {
            // Repository doesn't exist, so create a new one
            console.log(`Creating new repository with private=${isPrivate}`);

            // Create new repository with specified privacy setting
            const createRepoOptions = {
              name: repoName,
              private: isPrivate,
              auto_init: true,
            };

            console.log('Create repo options:', createRepoOptions);

            const { data: newRepo } = await octokit.repos.createForAuthenticatedUser(createRepoOptions);

            console.log('Repository created:', newRepo.html_url, 'Private:', newRepo.private);
            repo = newRepo;

            // Add a small delay after creating a repository to allow GitHub to fully initialize it
            console.log('Waiting for repository to initialize...');
            await new Promise((resolve) => setTimeout(resolve, 2000)); // 2 second delay
          } else {
            console.error('Cannot create repo:', error);
            throw error; // Some other error occurred
          }
        }

        // Get all files
        const files = this.files.get();

        if (!files || Object.keys(files).length === 0) {
          throw new Error('No files found to push');
        }

        // Function to push files with retry logic
        const pushFilesToRepo = async (attempt = 1): Promise<string> => {
          const maxAttempts = 3;

          try {
            console.log(`Pushing files to repository (attempt ${attempt}/${maxAttempts})...`);

            // Create blobs for each file
            const blobs = await Promise.all(
              Object.entries(files).map(async ([filePath, dirent]) => {
                if (dirent?.type !== 'file') {
                  return null;
                }

                /**
                 * Binaries have no content in the store — read their bytes and base64 them
                 * for the Git Data API. Upstream's `dirent.content` truthiness check silently
                 * dropped every texture/model/audio file from the pushed repo (SPEC §4.13:
                 * a user's repo must be a complete, buildable project).
                 */
                let base64Content: string;

                if (dirent.isBinary) {
                  try {
                    base64Content = bytesToBase64(await this.#filesStore.readBinaryFile(filePath));
                  } catch (error) {
                    logger.error(`Failed to read binary file for push: ${filePath}`, error);
                    return null;
                  }
                } else if (dirent.content) {
                  base64Content = Buffer.from(dirent.content, 'utf8').toString('base64');
                } else {
                  return null;
                }

                const { data: blob } = await octokit.git.createBlob({
                  owner: repo.owner.login,
                  repo: repo.name,
                  content: base64Content,
                  encoding: 'base64',
                });

                return { path: extractRelativePath(filePath), sha: blob.sha };
              }),
            );

            const validBlobs = blobs.filter(Boolean); // Filter out any undefined blobs

            if (validBlobs.length === 0) {
              throw new Error('No valid files to push');
            }

            // Refresh repository reference to ensure we have the latest data
            const repoRefresh = await octokit.repos.get({ owner, repo: repoName });
            repo = repoRefresh.data;

            // Get the latest commit SHA (assuming main branch, update dynamically if needed)
            const { data: ref } = await octokit.git.getRef({
              owner: repo.owner.login,
              repo: repo.name,
              ref: `heads/${repo.default_branch || 'main'}`, // Handle dynamic branch
            });
            const latestCommitSha = ref.object.sha;

            // Create a new tree
            const { data: newTree } = await octokit.git.createTree({
              owner: repo.owner.login,
              repo: repo.name,
              base_tree: latestCommitSha,
              tree: validBlobs.map((blob) => ({
                path: blob!.path,
                mode: '100644',
                type: 'blob',
                sha: blob!.sha,
              })),
            });

            // Create a new commit
            const { data: newCommit } = await octokit.git.createCommit({
              owner: repo.owner.login,
              repo: repo.name,
              message: commitMessage || 'Initial commit from your app',
              tree: newTree.sha,
              parents: [latestCommitSha],
            });

            // Update the reference
            await octokit.git.updateRef({
              owner: repo.owner.login,
              repo: repo.name,
              ref: `heads/${repo.default_branch || 'main'}`, // Handle dynamic branch
              sha: newCommit.sha,
            });

            console.log('Files successfully pushed to repository');

            return repo.html_url;
          } catch (error) {
            console.error(`Error during push attempt ${attempt}:`, error);

            // If we've just changed visibility and this is not our last attempt, wait and retry
            if ((visibilityJustChanged || attempt === 1) && attempt < maxAttempts) {
              const delayMs = attempt * 2000; // Increasing delay with each attempt
              console.log(`Waiting ${delayMs}ms before retry...`);
              await new Promise((resolve) => setTimeout(resolve, delayMs));

              return pushFilesToRepo(attempt + 1);
            }

            throw error; // Rethrow if we're out of attempts
          }
        };

        // Execute the push function with retry logic
        const repoUrl = await pushFilesToRepo();

        // Return the repository URL
        return repoUrl;
      }

      if (isGitLab) {
        const { GitLabApiService: gitLabApiServiceClass } = await import('~/lib/services/gitlabApiService');
        const gitLabApiService = new gitLabApiServiceClass(authToken, 'https://gitlab.com');

        // Check or create repo
        let repo = await gitLabApiService.getProject(owner, repoName);

        if (!repo) {
          repo = await gitLabApiService.createProject(repoName, isPrivate);
          await new Promise((r) => setTimeout(r, 2000)); // Wait for repo initialization
        }

        // Check if branch exists, create if not
        const branchRes = await gitLabApiService.getFile(repo.id, 'README.md', branchName).catch(() => null);

        if (!branchRes || !branchRes.ok) {
          // Create branch from default
          await gitLabApiService.createBranch(repo.id, branchName, repo.default_branch);
          await new Promise((r) => setTimeout(r, 1000));
        }

        const actions: GitLabCommitAction[] = [];

        for (const [filePath, dirent] of Object.entries(files)) {
          if (dirent?.type !== 'file') {
            continue;
          }

          // Binaries commit base64-encoded; GitLab's commit API takes an explicit encoding.
          if (dirent.isBinary) {
            try {
              actions.push({
                action: 'create',
                file_path: extractRelativePath(filePath),
                content: bytesToBase64(await this.#filesStore.readBinaryFile(filePath)),
                encoding: 'base64',
              });
            } catch (error) {
              logger.error(`Failed to read binary file for push: ${filePath}`, error);
            }
          } else if (dirent.content) {
            actions.push({
              action: 'create',
              file_path: extractRelativePath(filePath),
              content: dirent.content,
              encoding: 'text',
            });
          }
        }

        // Check which files exist and update action accordingly
        for (const action of actions) {
          const fileCheck = await gitLabApiService.getFile(repo.id, action.file_path, branchName);

          if (fileCheck.ok) {
            action.action = 'update';
          }
        }

        // Commit all files
        await gitLabApiService.commitFiles(repo.id, {
          branch: branchName,
          commit_message: commitMessage || 'Commit multiple files',
          actions,
        });

        return repo.web_url;
      }

      // Should not reach here since we only handle GitHub and GitLab
      throw new Error(`Unsupported provider: ${provider}`);
    } catch (error) {
      console.error('Error pushing to repository:', error);
      throw error; // Rethrow the error for further handling
    }
  }
}

export const workbenchStore = new WorkbenchStore();

/*
 * Dev-only handle for driving the real UI from a browser session (`CLAUDE.md`: "DRIVE THE REAL UI
 * BEFORE CLAIMING A USER-FACING FEATURE WORKS"). Every sandbox-provider defect found so far lived in
 * the wiring BETWEEN correctly-tested units, which is only reachable from a running page. Gated on
 * `import.meta.env.DEV`, so it is absent from a production bundle.
 */
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __workbenchStore: WorkbenchStore }).__workbenchStore = workbenchStore;
}
