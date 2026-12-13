/**
 * *Upload asset* (SPEC §4.9): a file from the user's computer goes straight into the open project.
 *
 * Nothing is sent to the server. The file is checked here, written through `workbenchStore.createFile` — the
 * door the file tree uses, which brings it to the folder on disk and into the next undo point — and, when it
 * is a model, read for Toolkit components so the AI learns what it contains.
 */
import { addAssetNote, removeAssetNote } from '~/lib/stores/assetNotes';
import { workbenchStore } from '~/lib/stores/workbench';
import { WORK_DIR } from '~/utils/constants';
import { createScopedLogger } from '~/utils/logger';
import { glbToJson, looksLikeGlb } from './glb';
import { introspectGltf, renderComponentReference } from './introspect';
import { validateAssetUpload, type AssetKind } from './validate';

const logger = createScopedLogger('assets-upload');

/** Where uploads live in the project — beside `public/assets/generated/`, so the game can load them by path. */
export const UPLOADS_FOLDER = 'public/assets/uploads';

const UPLOADS_PATH = `${WORK_DIR}/${UPLOADS_FOLDER}`;

/** One uploaded file, as the Assets tab lists it. */
export interface UploadedAsset {
  /** Project-relative path: what the game loads, and what the AI's component note calls it. */
  destPath: string;
  filename: string;

  /** Bytes; unknown for a file whose size the file map does not carry. */
  byteSize?: number;
}

export type AddAssetResult =
  | { ok: true; destPath: string; kind: AssetKind; hasComponents: boolean }
  | { ok: false; message: string };

type ProjectFiles = ReturnType<typeof workbenchStore.files.get>;

/** The files in the project's uploads folder, by name. */
export function uploadedAssets(files: ProjectFiles): UploadedAsset[] {
  return Object.entries(files)
    .flatMap(([filePath, entry]) =>
      entry?.type === 'file' && filePath.startsWith(`${UPLOADS_PATH}/`)
        ? [
            {
              destPath: filePath.slice(WORK_DIR.length + 1),
              filename: filePath.slice(UPLOADS_PATH.length + 1),
              byteSize: entry.size,
            },
          ]
        : [],
    )
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

/**
 * A name no upload uses yet: `car.glb`, then `car-2.glb`. Compared without case, because `Car.glb` and
 * `car.glb` are one file on most disks — and an upload must never replace a file the user already has.
 */
function freeFilename(filename: string, files: ProjectFiles): string {
  const taken = new Set(uploadedAssets(files).map((asset) => asset.filename.toLowerCase()));
  const dot = filename.lastIndexOf('.');
  const stem = filename.slice(0, dot);
  const extension = filename.slice(dot);
  let candidate = filename;

  for (let copy = 2; taken.has(candidate.toLowerCase()); copy++) {
    candidate = `${stem}-${copy}${extension}`;
  }

  return candidate;
}

/** The model's Toolkit components as a note for the AI, or null when it has none or cannot be read. */
function componentReference(filename: string, bytes: Uint8Array): string | null {
  try {
    const gltf = looksLikeGlb(bytes) ? glbToJson(bytes) : JSON.parse(new TextDecoder().decode(bytes));

    return renderComponentReference(filename, introspectGltf(gltf));
  } catch (error) {
    // A model we cannot read is still a valid upload — the AI just gets no note about it.
    logger.info(`Could not introspect ${filename}: ${(error as Error).message}`);

    return null;
  }
}

/**
 * Checks a file and writes it into the open project.
 * @param filename - The name of the file the user picked.
 * @param bytes - Its content.
 * @returns Where it went, or the sentence that says why it was refused.
 * @throws When the project cannot be written to.
 */
export async function addAssetToProject(filename: string, bytes: Uint8Array): Promise<AddAssetResult> {
  const validation = validateAssetUpload({ filename, bytes });

  if (!validation.ok) {
    return { ok: false, message: validation.message };
  }

  const destPath = `${UPLOADS_FOLDER}/${freeFilename(filename, workbenchStore.files.get())}`;

  if (!(await workbenchStore.createFile(`${WORK_DIR}/${destPath}`, bytes))) {
    return { ok: false, message: 'Upload failed.' };
  }

  /* Named by its path, so the AI can load the model it is told about. */
  const reference = validation.kind === 'model' ? componentReference(destPath, bytes) : null;

  if (reference) {
    addAssetNote(reference);
  }

  return { ok: true, destPath, kind: validation.kind, hasComponents: reference !== null };
}

/** Removes an uploaded file from the project, and its component note with it. */
export async function removeUploadedAsset(destPath: string): Promise<void> {
  await workbenchStore.deleteFile(`${WORK_DIR}/${destPath}`);
  removeAssetNote(destPath);
}
