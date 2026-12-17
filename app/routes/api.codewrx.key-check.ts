/**
 * `POST /api/codewrx/key-check` — a developer's game server or Unity Pro Tools check their `CODEWRX_API_KEY`
 * (codewrx-api-key D5, D9).
 *
 *   POST /api/codewrx/key-check
 *   Authorization: Bearer cwx_…
 *   { "service": "game_server" | "unity_pro_tools", "nonce": "<43 base64url characters>" }
 *
 *   → 200 { state: 'active' | 'notice', validForSeconds, noticeEndsAt, pass, plan?: 'SmallBusiness', backends? }
 *   → 401 { code: 'unknown_key' } · 403 { code: 'subscription_required' }
 *   → 400 / 429 (Retry-After) / 503: try again later, keep the current pass.
 *
 * There is no session and no CORS: the caller is a server or a Unity Editor, never a browser. `checkApiKey`
 * decides; this route only reads the request and sends the answer.
 *
 * 🔴 The key and the pass are secrets: neither is logged, and the key is read from headers only, never the URL.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { checkApiKey } from '~/lib/.server/api-keys/key-check';
import { callerFingerprint, presentedApiKey } from '~/lib/.server/licensing/unity-api-key';

const HTTP_METHOD_NOT_ALLOWED = 405;

/** Every answer: a pass is never kept by anything between the caller and us. */
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Answers a key check. Never throws: every fault is a 503 the caller retries.
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ code: 'method_not_allowed' }, { status: HTTP_METHOD_NOT_ALLOWED, headers: NO_STORE });
  }

  const answer = await checkApiKey(
    {
      presentedKey: presentedApiKey(request),
      fingerprint: callerFingerprint(request),
      readBody: () => request.json(),
    },
    context,
  );

  return json(answer.body, { status: answer.status, headers: { ...answer.headers, ...NO_STORE } });
}
