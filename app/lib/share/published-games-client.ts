/**
 * The browser's door to shared games (SPEC §4.8): the caller's own, and the files of one being remixed.
 * Every call is `/api/published-games`.
 *
 * A request never carries project files: only the finished build, the card, and the id of the game it
 * belongs to.
 */
import { atom } from 'nanostores';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { GalleryStatus, PublishedGameCard, PublishedGamesResponse } from '~/types/published-game';
import type { ChecklistFinding } from '~/types/share';

const GAMES_URL = '/api/published-games';
const NOT_FOUND = 404;

/**
 * A shared game's state in our Gallery, in the words a user reads (D15, D17): `none` is Private.
 * The dashboard's cards and *Your games* in the Gallery both use them.
 */
export const GALLERY_STATE_LABELS: Record<GalleryStatus, string> = {
  none: 'Private',
  pending: 'Waiting for review',
  approved: 'In the Gallery',
  rejected: 'Not accepted',
};

/** Goes up when this tab takes a game offline, wherever it does so, so a list on screen can read again. */
export const offlineGamesCount = atom(0);

/** What the owner writes on a game's card. An absent field keeps what the game has. */
export interface GameCardFields {
  title?: string;
  description?: string;

  /** `null` removes the address, and with it the Remix button. */
  repositoryUrl?: string | null;

  /** Public (`true`) or Private (`false`) in our Gallery. A new build without it is shared as Private. */
  submitToGallery?: boolean;
}

/** A refusal from the server, with a sentence to show as it is. */
export class PublishedGameError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,

    /** Set when the sentence belongs beside one field of the card. */
    readonly field?: 'repositoryUrl',
  ) {
    super(message);
    this.name = 'PublishedGameError';
  }
}

interface ErrorBody {
  message?: string;
  field?: 'repositoryUrl';
}

/** The server could not be reached: no status to report. */
const NO_ANSWER = 0;

async function send(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { credentials: 'same-origin', ...init });
  } catch {
    throw new PublishedGameError('We could not reach the server. Check your connection and try again.', NO_ANSWER);
  }
}

function jsonRequest(method: 'POST' | 'PATCH', body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function refusalOf(response: Response, fallback: string): Promise<PublishedGameError> {
  const body = (await response.json().catch(() => undefined)) as ErrorBody | undefined;

  return new PublishedGameError(body?.message ?? fallback, response.status, body?.field);
}

/** The caller's own games, newest first, and the largest build that can be shared. */
export async function listPublishedGames(): Promise<PublishedGamesResponse> {
  const response = await send(GAMES_URL);

  if (!response.ok) {
    throw await refusalOf(response, 'Your shared games could not be loaded. Please try again.');
  }

  return response.json();
}

/**
 * Ask whether a repository can be used for remixing. It downloads the repository once on the server, so call
 * it when the user is done typing, never per keystroke.
 * @returns The address to save: the repository's page at its current name.
 * @throws {PublishedGameError} With `field: 'repositoryUrl'` when it cannot be used.
 */
export async function checkRepository(repositoryUrl: string): Promise<string> {
  const response = await send(GAMES_URL, jsonRequest('POST', { intent: 'check-repository', repositoryUrl }));

  if (!response.ok) {
    throw await refusalOf(response, 'That address could not be checked. Please try again.');
  }

  return ((await response.json()) as { repositoryUrl: string }).repositoryUrl;
}

export interface PublishRequest extends GameCardFields {
  /** The finished build. Source maps are left out again on the server. */
  dist: SerializedFileMap;

  /** The game this build replaces. Absent = a new game. */
  shareId?: string;

  /** Set once the user has seen and accepted the warnings. */
  acknowledgeWarnings?: boolean;
}

export type PublishAnswer =
  | { status: 'published'; game: PublishedGameCard }

  /** A secret is in the build. A refusal, not a warning (§4.8). */
  | { status: 'blocked'; findings: ChecklistFinding[] }

  /** The user must see these once, then may share anyway. */
  | { status: 'needs-acknowledgement'; findings: ChecklistFinding[] };

/**
 * Send a build.
 * @throws {PublishedGameError} For every other refusal. The old version of the game is still online.
 */
export async function publishGame(request: PublishRequest): Promise<PublishAnswer> {
  const response = await send(GAMES_URL, jsonRequest('POST', request));

  if (response.ok) {
    return { status: 'published', game: ((await response.json()) as { game: PublishedGameCard }).game };
  }

  const body = (await response
    .clone()
    .json()
    .catch(() => ({}))) as { findings?: ChecklistFinding[]; needsAcknowledgement?: boolean };

  if (body.findings) {
    return { status: body.needsAcknowledgement ? 'needs-acknowledgement' : 'blocked', findings: body.findings };
  }

  throw await refusalOf(response, 'Sharing failed. Please try again.');
}

/** Change a game's card without a new build. */
export async function updatePublishedGame(shareId: string, card: GameCardFields): Promise<PublishedGameCard> {
  const response = await send(`${GAMES_URL}/${encodeURIComponent(shareId)}`, jsonRequest('PATCH', card));

  if (!response.ok) {
    throw await refusalOf(response, 'The game could not be changed. Please try again.');
  }

  return ((await response.json()) as { game: PublishedGameCard }).game;
}

/** Take a game offline for good. A game that is already gone counts as done, so asking twice is harmless. */
export async function takePublishedGameOffline(shareId: string): Promise<void> {
  const response = await send(`${GAMES_URL}/${encodeURIComponent(shareId)}`, { method: 'DELETE' });

  if (!response.ok && response.status !== NOT_FOUND) {
    throw await refusalOf(response, 'The game could not be taken offline. Please try again.');
  }

  offlineGamesCount.set(offlineGamesCount.get() + 1);
}

/** The files of a copy, and the address they came from at its current name. */
export interface RemixSource {
  repositoryUrl: string;
  files: SerializedFileMap;
}

/**
 * Download the repository of somebody's game for a copy of it. Creates nothing, here or on the server.
 * @throws {PublishedGameError} With the server's sentence, e.g. when the repository became private.
 */
export async function downloadRemixSource(shareId: string): Promise<RemixSource> {
  const response = await send(`${GAMES_URL}/${encodeURIComponent(shareId)}/source`, { method: 'POST' });

  if (!response.ok) {
    throw await refusalOf(response, 'The files of this game could not be downloaded. Please try again.');
  }

  return response.json();
}
