/**
 * The project type the CLIENT is allowed to know about (SPEC §4.5.5).
 *
 * The server's own types live in `app/lib/.server/projects/types.ts`, and Remix will not let client
 * code import from `.server/**` — correctly, since that module also reaches the admin Supabase client.
 * So this is the wire contract, written down once, on the public side of the seam.
 *
 * Keep it a SUBSET of what the routes actually return. It deliberately omits `userId` (the server
 * derives it from the session and never trusts it from the client).
 */
import type { CreationPlan } from '~/lib/agent/creation-plan';
import type { GamePlatformId } from '~/types/game-registry';

/** A project as `POST /api/projects` and `/api/projects/:id` return it. */
export interface Project {
  id: string;

  /** The `game_registry` entry this project was seeded from (§4.4). */
  templateId: string;

  /**
   * The game platform this project is built on (migration 0031). The server fills it in on every read,
   * so a project created before platforms existed arrives as `babylonjs`; absent only on an older response.
   */
  platform?: GamePlatformId;

  /** The project's first build, until it has finished: its steps, never the user's words (§4.4a). */
  creationHandoff?: { blankCanvas?: boolean; plan?: CreationPlan };

  createdAt: string;
  updatedAt: string;
}
