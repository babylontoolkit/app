/**
 * The active game registry (SPEC §4.4) — the game platforms with their availability, the cards on the
 * New Project screen (each naming its platform), and the keyword set the client scores a typed prompt
 * against (§4.4a Path A).
 *
 * Served rather than imported so that when the rows move to Supabase in Stage 3 the client does not
 * change at all. Public data: platform and genre copy, keywords and whether a starter is stored — no
 * secrets.
 */
import { json } from '@remix-run/cloudflare';
import { getObjectStore } from '~/lib/.server/storage';
import { configuredDefaultPlatform, getGameRegistry, listPlatformAvailability } from '~/lib/.server/templates/registry';
import { platformOfEntry } from '~/lib/registry/platforms';

/**
 * `GET /api/registry` → `{ defaultPlatform, platforms, entries }`.
 * @param args - The Remix loader arguments; only `context` is read (it selects the object store and the env).
 * @returns The default platform (`DEFAULT_GAME_PLATFORM`), the platforms with `available`, and every active entry
 *   with its platform filled in.
 */
export async function loader({ context }: { context?: unknown } = {}) {
  const [entries, platforms] = await Promise.all([
    getGameRegistry().list(),
    listPlatformAvailability(getObjectStore(context)),
  ]);

  return json({
    defaultPlatform: configuredDefaultPlatform(context),
    platforms,
    entries: entries.map((entry) => ({ ...entry, platform: platformOfEntry(entry) })),
  });
}
