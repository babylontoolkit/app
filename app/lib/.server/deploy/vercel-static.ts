/**
 * Sending a finished build to Vercel (SPEC §2.3).
 *
 * The build ran in the user's browser, so Vercel only has to serve it. Nothing but the build is sent: the
 * project's source and its `.env` stay on the user's computer, and Vercel never runs a build of its own.
 *
 * Each file is uploaded by itself as raw bytes and the deployment names it by its SHA-1. Vercel takes inline
 * files only when they are small, and one BabylonJS bundle is about 15 MB.
 */
import { createHash } from 'node:crypto';
import { deployFileToBytes, type DeployFile } from '~/lib/binary/binary-files';

const VERCEL_FILES_URL = 'https://api.vercel.com/v2/files';

/** The file that tells Vercel how to serve the site. A build that brings its own keeps it. */
const VERCEL_CONFIG_FILE = 'vercel.json';

/** Files uploaded at the same time: enough to be quick, few enough to stay clear of Vercel's rate limits. */
const UPLOAD_CONCURRENCY = 6;

const MAX_UPLOAD_ATTEMPTS = 3;
const UPLOAD_RETRY_DELAY_MS = 1000;

/**
 * Project settings for a site that is already built. Sent with every deployment, because Vercel saves them on
 * the project: one made before this change still says "Vite", which would start a build.
 */
export const STATIC_PROJECT_SETTINGS = {
  framework: null,
  buildCommand: null,
  installCommand: null,
  outputDirectory: null,
} as const;

/**
 * A game is a single-page app, so an address with no file behind it (`/play`) opens `index.html`. Vercel looks
 * for a real file first.
 */
const SINGLE_PAGE_APP_CONFIG = {
  framework: null,
  rewrites: [{ source: '/(.*)', destination: '/index.html' }],
};

/** An uploaded file, as a deployment refers to it. */
export interface VercelFileReference {
  file: string;
  sha: string;
  size: number;
}

/** A file Vercel did not accept. The message is shown to the user. */
export class VercelUploadError extends Error {
  constructor(filePath: string, detail?: string) {
    super(`Failed to upload ${filePath} to Vercel${detail ? `: ${detail}` : ''}`);
    this.name = 'VercelUploadError';
  }
}

/** Vercel's own explanation of a refused request, or `undefined` when it gave none. */
export async function readVercelError(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { message?: string } } | null;

    return body?.error?.message;
  } catch {
    return undefined;
  }
}

/** Only a busy or broken server is worth asking again. A refused token or file is refused every time. */
function isWorthRetrying(status: number): boolean {
  return status === 429 || status >= 500;
}

async function uploadFile(filePath: string, bytes: Uint8Array, token: string): Promise<VercelFileReference> {
  const sha = createHash('sha1').update(bytes).digest('hex');
  let failure: string | undefined;

  for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(VERCEL_FILES_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'x-vercel-digest': sha,
          'x-now-size': String(bytes.byteLength),
        },
        body: bytes,
      });

      if (response.ok) {
        return { file: filePath, sha, size: bytes.byteLength };
      }

      failure = (await readVercelError(response)) ?? `HTTP ${response.status}`;

      if (!isWorthRetrying(response.status)) {
        break;
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : 'the connection failed';
    }

    if (attempt < MAX_UPLOAD_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, UPLOAD_RETRY_DELAY_MS * attempt));
    }
  }

  throw new VercelUploadError(filePath, failure);
}

/**
 * Upload a finished build and return the file list its deployment needs.
 * @param build The files of `dist/`, by their path inside it.
 * @param token The user's own Vercel token.
 * @throws {VercelUploadError} When Vercel does not accept a file. No deployment exists yet at that point.
 */
export async function uploadBuildToVercel(
  build: Record<string, DeployFile | string>,
  token: string,
): Promise<VercelFileReference[]> {
  // Vercel wants paths without a slash at the start.
  const files = new Map(Object.entries(build).map(([filePath, file]) => [filePath.replace(/^\/+/, ''), file]));

  if (!files.has(VERCEL_CONFIG_FILE)) {
    files.set(VERCEL_CONFIG_FILE, JSON.stringify(SINGLE_PAGE_APP_CONFIG));
  }

  const queue = [...files];
  const uploaded: VercelFileReference[] = [];

  // Decoded a few at a time, so a large build is not held in memory twice.
  for (let start = 0; start < queue.length; start += UPLOAD_CONCURRENCY) {
    const batch = queue.slice(start, start + UPLOAD_CONCURRENCY);

    uploaded.push(
      ...(await Promise.all(batch.map(([filePath, file]) => uploadFile(filePath, deployFileToBytes(file), token)))),
    );
  }

  return uploaded;
}
