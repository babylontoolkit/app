/**
 * How a project came to exist, shared by the import flow (client) and `POST /api/projects` (server).
 *
 * An import brings its own files, so it is not a new project and the Desktop Client Bridge creation gate
 * does not cover it (SPEC §4.4a). The server records the origin on the row (migration 0032) so a later
 * `PATCH` to a gated platform can tell an import from a starter project (bridge-consent-import-gate T3).
 */

/** How a project came to exist, when it did not come from a starter: `import` brings its own files. */
export type ProjectOrigin = 'import';

/** The origin an import sends and the server records (validate-desktop-client-bridge F4). */
export const IMPORT_ORIGIN: ProjectOrigin = 'import';

/** The registry template an import registers with: imports have no starter of their own. */
export const IMPORT_TEMPLATE_ID = 'blank-canvas';
