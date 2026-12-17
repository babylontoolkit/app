/**
 * The Settings ▸ API Keys tab's calls to the App Builder (codewrx-api-key T3, D4).
 *
 *   GET    /api/account/api-keys        → the caller's active keys (never a key, never a hash)
 *   POST   /api/account/api-keys        → a new key, answered this once
 *   DELETE /api/account/api-keys/<id>   → the key stops at once
 *
 * Every call answers an `ApiKeyCallResult` and never throws: the tab shows the refusal's words and acts on its
 * `reason` (`plan_required` → the plans link). Nothing here keeps a key: the new key lives only in the tab's state
 * until its owner closes the one view of it.
 */

/** A service that presents a key: the Discord Game Server or the Unity Pro Tools. */
export type ApiKeyService = 'game_server' | 'unity_pro_tools';

/** What the owner sees of a key in the list: its name and last four characters, never the key. */
export interface ApiKeyListEntry {
  id: string;
  name: string;
  lastFour: string;

  /** ISO time the key was made. */
  createdAt: string;

  /** ISO time a service last presented it, or `null` when it was never used. */
  lastUsedAt: string | null;

  /** The service that last presented it, or `null` when it was never used. */
  lastUsedBy: ApiKeyService | null;
}

/** The answer of `POST /api/account/api-keys`: the full key, shown once, and its list entry. */
export interface CreatedApiKey {
  key: string;
  apiKey: ApiKeyListEntry;
}

/** A refused or failed call: the HTTP status (0 when the App Builder could not be reached), cause and words. */
export interface ApiKeyCallRefusal {
  ok: false;
  httpStatus: number;
  reason: string | null;
  message: string;
}

/** What every call answers. */
export type ApiKeyCallResult<Value> = { ok: true; value: Value } | ApiKeyCallRefusal;

/** The route of the caller's keys. */
export const API_KEYS_ROUTE = '/api/account/api-keys';

/** Every key starts with this; the list shows it before the last four characters. */
export const API_KEY_PREFIX = 'cwx_';

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** The sentence shown when a refusal carries no words of its own. */
const FALLBACK_MESSAGE = 'Something went wrong. Please try again.';

/** Where each service is named in the list, in plain words. */
export const API_KEY_SERVICE_LABELS: Record<ApiKeyService, string> = {
  game_server: 'Game server',
  unity_pro_tools: 'Unity Pro Tools',
};

/**
 * Calls a key route and reads its JSON answer.
 * @param url - The route.
 * @param init - The method and an optional JSON body.
 * @returns The value, or the refusal.
 */
async function callApiKeyRoute<Value>(
  url: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; json?: unknown },
): Promise<ApiKeyCallResult<Value>> {
  let response: Response;

  try {
    response = await fetch(url, {
      method: init.method,
      headers: init.json === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE };
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: body as Value };
  }

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof body?.reason === 'string' ? body.reason : null,
    message: typeof body?.message === 'string' ? body.message : FALLBACK_MESSAGE,
  };
}

/**
 * Reads the signed-in developer's active keys.
 * @returns The keys, newest as the route orders them, or the refusal.
 */
export async function fetchApiKeys(): Promise<ApiKeyCallResult<ApiKeyListEntry[]>> {
  const answer = await callApiKeyRoute<{ keys: ApiKeyListEntry[] }>(API_KEYS_ROUTE, { method: 'GET' });

  return answer.ok ? { ok: true, value: answer.value.keys } : answer;
}

/**
 * Makes a key. The full key is in the answer this once, and never again.
 * @param name - The name the developer gave it, 1 to 60 characters.
 * @returns The key and its list entry, or the refusal (403 `plan_required`, 503 `plan_unavailable`, 409
 *   `too_many_keys`, 400 `name_invalid`).
 */
export function createApiKey(name: string): Promise<ApiKeyCallResult<CreatedApiKey>> {
  return callApiKeyRoute<CreatedApiKey>(API_KEYS_ROUTE, { method: 'POST', json: { name } });
}

/**
 * Revokes a key at once: the very next check by a game server or Unity refuses it.
 * @param keyId - The key's id.
 * @returns `{ revoked: true }`, or the refusal.
 */
export function revokeApiKey(keyId: string): Promise<ApiKeyCallResult<{ revoked: true }>> {
  return callApiKeyRoute<{ revoked: true }>(`${API_KEYS_ROUTE}/${encodeURIComponent(keyId)}`, { method: 'DELETE' });
}

/**
 * How a key is shown once it is no longer on screen in full: the prefix, an ellipsis and its last four.
 * @param lastFour - The key's last four characters.
 * @returns E.g. `cwx_…a1B2`.
 */
export function maskedApiKey(lastFour: string): string {
  return `${API_KEY_PREFIX}…${lastFour}`;
}
