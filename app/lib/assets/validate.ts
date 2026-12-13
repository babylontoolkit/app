/**
 * User asset upload validation (SPEC §4.9).
 *
 * Real game builders bring their own models, so users can add GLTF/GLB/textures/audio. The file goes straight
 * into the open project on the user's own computer (local-project-creator T7) — nothing is sent to the server,
 * so this rule runs in the browser. It protects the PROJECT: a file that is too big to work with, or is not
 * what its name says, would break the game later with no hint of why.
 *
 * Three gates, in cost order:
 *
 * 1. **Type allow-list.** An allow-list, not a deny-list: an unknown type is refused, because "everything
 *    except the bad ones" is one new file format away from a hole.
 * 2. **Size cap**, per file. There is no total: the disk is the user's.
 * 3. **Content sniff** for the formats that have one, so a `.glb` that is really something else is rejected
 *    rather than kept as a model the agent will trust (§4.9 introspection).
 */
import { looksLikeGlb } from './glb';

export type AssetKind = 'model' | 'texture' | 'audio' | 'scene' | 'other';

/** Largest file one upload may add: a large character model with 4K textures. */
export const MAX_ASSET_FILE_BYTES = 50 * 1024 * 1024;

interface AllowedType {
  kind: AssetKind;

  /** Magic-byte sniff, when the format has one. Null = trust the extension (text/loose formats). */
  sniff: ((bytes: Uint8Array) => boolean) | null;
}

/** Extension → kind + optional content sniff. The allow-list; anything not here is refused. */
const ALLOWED: Record<string, AllowedType> = {
  glb: { kind: 'model', sniff: looksLikeGlb },
  gltf: { kind: 'model', sniff: null }, // JSON glTF — structural check happens in introspection
  png: { kind: 'texture', sniff: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47]) },
  jpg: { kind: 'texture', sniff: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  jpeg: { kind: 'texture', sniff: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  webp: { kind: 'texture', sniff: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) },
  ktx2: { kind: 'texture', sniff: (b) => startsWith(b, [0xab, 0x4b, 0x54, 0x58]) },
  mp3: { kind: 'audio', sniff: null },
  ogg: { kind: 'audio', sniff: (b) => startsWith(b, [0x4f, 0x67, 0x67, 0x53]) },
  wav: { kind: 'audio', sniff: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) },
  m4a: { kind: 'audio', sniff: null },
};

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.byteLength < prefix.length) {
    return false;
  }

  return prefix.every((byte, i) => bytes[i] === byte);
}

export interface AssetUpload {
  filename: string;
  bytes: Uint8Array;
}

export type ValidationResult =
  | { ok: true; kind: AssetKind; extension: string }
  | { ok: false; code: 'type' | 'file-too-large' | 'structure' | 'empty'; message: string };

/** May this file go into the project, and as what kind? Every refusal is a sentence for the user. */
export function validateAssetUpload({ filename, bytes }: AssetUpload): ValidationResult {
  if (bytes.byteLength === 0) {
    return { ok: false, code: 'empty', message: 'That file is empty.' };
  }

  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  const allowed = ALLOWED[extension];

  if (!allowed) {
    return {
      ok: false,
      code: 'type',
      message: `${extension ? `.${extension}` : 'That'} files are not supported. Upload a model (.glb/.gltf), texture (.png/.jpg/.webp/.ktx2), or audio (.mp3/.ogg/.wav).`,
    };
  }

  // Size before bytes-inspection — reject the giant upload cheaply.
  if (bytes.byteLength > MAX_ASSET_FILE_BYTES) {
    return {
      ok: false,
      code: 'file-too-large',
      message: `That file is ${mb(bytes.byteLength)} MB. The limit is ${mb(MAX_ASSET_FILE_BYTES)} MB per file.`,
    };
  }

  // The content must agree with the extension. A `.png` whose bytes are not a PNG is refused.
  if (allowed.sniff && !allowed.sniff(bytes)) {
    return {
      ok: false,
      code: 'structure',
      message: `That file does not look like a valid .${extension} — its contents do not match its type.`,
    };
  }

  return { ok: true, kind: allowed.kind, extension };
}

function mb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}
