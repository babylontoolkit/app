/**
 * Projects (SPEC §4.5.5, §4.5.4d).
 *
 * These are the rows the two-wall rule protects: a project belongs to exactly one user, and every
 * route that touches one proves ownership before doing anything else (§4.5.3).
 *
 * 🔴 **A row says that a project exists, whose it is and what it was made from. Nothing the user wrote.**
 * Its name, first request, Git link, files and conversations are in its folder on the user's computer
 * (`.btk/project.json`), and the browser sends what a request needs.
 */
import type { CreationPlan } from '~/lib/agent/creation-plan';
import type { GamePlatformId } from '~/types/game-registry';
import type { ProjectOrigin } from '~/lib/registry/import-origin';

/**
 * Where an unbuilt project stands in its first build. The row's PRESENCE means "created, never built".
 *
 * The user's own words are not here: the first request is kept in the project's folder (`buildBrief`)
 * until the first build has used it.
 */
export interface CreationHandoff {
  /** The user chose an empty scene, so the platform runs no build of its own (`projectOwesBuild`). */
  blankCanvas?: boolean;

  /**
   * The steps of the first build: their ids and results, no text. Present once the build has started,
   * and kept until the LAST step is complete, because it is the only record of which steps are owed.
   * Absent: no plan, so the build has not started.
   */
  plan?: CreationPlan;
}

export interface Project {
  id: string;
  userId: string;

  /** The `game_registry` entry this project was created from (§4.4). */
  templateId: string;

  /**
   * The game platform this project is built on (migration 0031): which starter it was cloned from and
   * which agent notes, read-only zones and game checks apply to it.
   *
   * Optional on the way IN (a create may omit it), always set on the way OUT: both stores read a missing
   * value — every row written before platforms existed — as `babylonjs`, which is what those projects are.
   */
  platform?: GamePlatformId;

  /**
   * How the project came to exist (migration 0032): absent for a project created from a starter (every row
   * written before 0032 reads the same way), `'import'` for an import that brought its own files. Written
   * only by `POST /api/projects`, and only for a create that is a real import; `PATCH /api/projects/:id`
   * reads it to let an import set its detected platform without the Desktop Client Bridge creation gate.
   */
  origin?: ProjectOrigin;

  /**
   * Game Backend (§4.15) — a pointer to the user's OWN Supabase project ref. Never a credential: the
   * anon key/URL are public-by-design and derived client-side, and the management PAT is never stored
   * server-side. This just lets the agent know a backend is connected so it scaffolds RLS-first.
   */
  gameBackendRef?: string;

  /**
   * The provider sandbox VM holding this project's workspace (`spec/sandbox-codesandbox.md`).
   *
   * A plain pointer following `gameBackendRef` — NEVER a credential, and not
   * part of the client wire contract (`app/types/project.ts`): the browser supplies a PROJECT id it
   * must own, and the server mints every scoped session from the platform API key.
   *
   * ⚠️ Absent from the wire TYPE is not absent from the wire — a TS type strips nothing at runtime,
   * and both project routes serialize the whole row. DECIDED (2026-07-27): it is stripped in one
   * place, `projects/wire.ts`'s `toWireProject`, which both routes call. Read that file for why the
   * pointer is withheld even though it is not a credential; do not read the omission from
   * `app/types/project.ts` as the guarantee — it never was one.
   *
   * It replaces the per-user registry (`sandboxes/{userId}.json`), which gave one VM to a user rather
   * than to a project — so opening project B warm-booted project A's filesystem with nothing to check
   * identity against. `undefined` = no VM has been created for this project yet.
   */
  sandboxId?: string;

  /**
   * The first build of a project that has not finished it (§4.4a, migration 0016). Absent once it has.
   *
   * On the row, not in the browser's body, because it decides a refund and which turns are build turns
   * (`projectOwesBuild`): a value the browser could assert may not do that.
   */
  creationHandoff?: CreationHandoff;

  createdAt: string;
  updatedAt: string;
}

export type NewProject = Omit<Project, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * 🔴 There is no store for files, conversations or versions here, and adding one back is the regression
 * (§4.5.4d): a project's content is in its folder on the user's computer. `no-project-content.spec.ts` fails
 * on a field that could hold content and on an object-storage write it does not know.
 */
export interface ProjectStore {
  create(project: NewProject): Promise<Project>;
  get(id: string): Promise<Project | null>;
  listByUser(userId: string): Promise<Project[]>;
  update(id: string, patch: Partial<Omit<Project, 'id' | 'userId' | 'createdAt'>>): Promise<Project>;
  delete(id: string): Promise<void>;
}
