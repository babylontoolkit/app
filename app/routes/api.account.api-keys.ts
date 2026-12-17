/**
 * The caller's developer API keys (codewrx-api-key T1, D4).
 *
 *   GET  /api/account/api-keys             → { keys: { id, name, lastFour, createdAt, lastUsedAt, lastUsedBy }[] }
 *   POST /api/account/api-keys  { name }   → 201 { key, apiKey: { id, name, lastFour, … } }
 *
 * The full key is in the create answer once and never again; no answer carries a key's hash. Creating one needs a
 * verified account with an active monthly plan: 403 `plan_required` without one, 503 `plan_unavailable` when the
 * plan cannot be read (never a "no" on a fault), 409 `too_many_keys` at the limit, 400 `name_invalid`.
 *
 * 🔴 Every answer is `no-store`, and nothing here logs a key or a hash.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { apiKeyErrorResponse, createApiKey, listApiKeys, toApiKeySummary } from '~/lib/.server/api-keys/api-keys';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

const HTTP_CREATED = 201;
const HTTP_METHOD_NOT_ALLOWED = 405;

/** Every answer: a key list, and above all a new key, is never kept by anything between the browser and us. */
const NO_STORE = { 'Cache-Control': 'no-store' };

/** The `name` of the JSON body, or `undefined` when the body is not JSON. */
async function readKeyName(request: Request): Promise<unknown> {
  try {
    const body = (await request.json()) as { name?: unknown } | null;

    return body?.name;
  } catch {
    return undefined;
  }
}

/** GET: the caller's active keys. */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
  try {
    const user = await requireVerifiedUser(request, context);

    return json({ keys: await listApiKeys(user.id, context) }, { headers: NO_STORE });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}

/** POST: makes a key and answers it this once. */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ error: true, message: 'Use GET or POST.' }, { status: HTTP_METHOD_NOT_ALLOWED, headers: NO_STORE });
  }

  try {
    const user = await requireVerifiedUser(request, context);
    const { key, record } = await createApiKey(user.id, await readKeyName(request), context);

    return json({ key, apiKey: toApiKeySummary(record) }, { status: HTTP_CREATED, headers: NO_STORE });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
