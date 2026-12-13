/**
 * The active game registry, fetched rather than imported (SPEC §4.4).
 *
 * Going through `/api/registry` means Stage 3's move to a Supabase table changes the store and
 * nothing else — no client code knows where the rows come from.
 *
 * The route answers `{ defaultPlatform, platforms, entries }`: the platform new projects start on when the
 * user has picked none (the server's `DEFAULT_GAME_PLATFORM`), the four game platforms, each with whether its starter
 * can be served, and every active entry with its platform filled in. The default and the
 * platform availability are also handed to the game platform store, so the landing pill can mark an unservable platform
 * **Coming soon** and move a remembered choice off it.
 */
import { useEffect, useState } from 'react';
import type { GamePlatform, GameRegistryEntry } from '~/types/game-registry';
import { applyServerDefaultPlatform, reconcileGamePlatformAvailability } from '~/lib/stores/game-platform';

/** A platform row as `/api/registry` serves it — the table row plus whether its starter is served. */
export interface RegistryPlatform extends GamePlatform {
  /** False when the platform's starter is not stored yet (it shows as Coming soon). */
  available: boolean;
}

/** The `/api/registry` response body. Every field may be absent from an older server. */
interface RegistryResponse {
  defaultPlatform?: string;
  platforms?: RegistryPlatform[];
  entries?: GameRegistryEntry[];
}

/** What the hook returns. */
export interface GameRegistryState {
  /** Every active entry, each naming its platform. Empty while loading or after a failed fetch. */
  entries: GameRegistryEntry[];

  /** The platforms with availability. Empty while loading, after a failed fetch, or from an older server. */
  platforms: RegistryPlatform[];

  /** True until the first response (or failure) arrives. */
  loading: boolean;
}

/**
 * Fetches the registry once per mount.
 * @returns The entries, the platforms and whether the fetch is still in flight.
 */
export function useGameRegistry(): GameRegistryState {
  const [entries, setEntries] = useState<GameRegistryEntry[]>([]);
  const [platforms, setPlatforms] = useState<RegistryPlatform[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    fetch('/api/registry')
      .then((response) => (response.ok ? (response.json() as Promise<RegistryResponse>) : {}))
      .then((data: RegistryResponse) => {
        if (cancelled) {
          return;
        }

        setEntries(data.entries ?? []);
        setPlatforms(data.platforms ?? []);
        setLoading(false);
        applyServerDefaultPlatform(data.defaultPlatform);
        reconcileGamePlatformAvailability(data.platforms);
      })
      .catch(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return { entries, platforms, loading };
}
