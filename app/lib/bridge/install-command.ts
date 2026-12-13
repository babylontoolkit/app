/**
 * The one Desktop Client Bridge install command the dialog shows (SPEC §4.17).
 *
 *   npx @codewrx/bolt-desktop-agent@latest bridge --install-service --pair <code> [--server <origin>]
 *
 * It names no folder: a new companion project goes to its editor's own default folder, a project the user already has
 * stays where it is, and any other place is named in the chat.
 *
 * `@latest` is part of it: without a version, npx may run an older copy that is installed globally, and that copy would
 * install an older service, which the server then refuses.
 *
 * Pure and client-safe.
 */

/**
 * The `--server` origin of the command, when it needs one.
 * @param pageOrigin - The origin this page is served from.
 * @param productionOrigin - The production origin (the helper's default), or null when the server does not know it.
 * @returns Null on the production origin, else the page's own origin.
 */
export function serverOriginFor(pageOrigin: string, productionOrigin: string | null): string | null {
  return productionOrigin === pageOrigin ? null : pageOrigin;
}

/**
 * The exact install command.
 * @param options - The single-use install code and the `--server` origin, if any.
 * @returns The command, ready to paste into a terminal on any system.
 */
export function installCommand({ code, serverOrigin }: { code: string; serverOrigin: string | null }): string {
  const base = `npx @codewrx/bolt-desktop-agent@latest bridge --install-service --pair ${code}`;

  return serverOrigin ? `${base} --server ${serverOrigin}` : base;
}
