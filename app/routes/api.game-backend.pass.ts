/**
 * `POST /api/game-backend/pass` — a developer's Game Backend asks for its signed pass (supabase-game-backend D36).
 *
 * There is no session and no CORS: the caller is a Supabase Edge Function in the developer's project, never a
 * browser. It sends `Authorization: Bearer <backend key>` and `{ projectRef, nonce }`; `issuePass` decides.
 *
 * Answers: 200 `{ pass }`; 401 `{ code: 'unknown_backend' }`; 403 `{ code: 'subscription_required' }`; 400, 429
 * and 503 with no `code`, which the backend takes as "try again later" and keeps its current pass.
 *
 * 🔴 The backend key and the pass are secrets: neither is logged, and only the pass is answered. This route never
 * sends email — the billing sweep does (D37), or many backends would mean many emails.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { issuePass, type PassDecision, type PassRequest } from '~/lib/.server/game-backend/pass-issuer';

const HTTP_BAD_REQUEST = 400;
const HTTP_METHOD_NOT_ALLOWED = 405;

const BEARER_PREFIX = 'Bearer ';

/** Every answer: a pass is never cached by anything between the backend and us. */
const NO_STORE = { 'Cache-Control': 'no-store' };

/** The backend key from the `Authorization` header, or an empty string. */
function readBackendKey(request: Request): string {
  const authorization = request.headers.get('Authorization') ?? '';

  return authorization.startsWith(BEARER_PREFIX) ? authorization.slice(BEARER_PREFIX.length).trim() : '';
}

/** The project ref and nonce of the body, or `null` when the body is not that JSON. */
async function readBody(request: Request): Promise<Pick<PassRequest, 'projectRef' | 'nonce'> | null> {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return null;
  }

  if (typeof body !== 'object' || body === null) {
    return null;
  }

  const { projectRef, nonce } = body as Record<string, unknown>;

  return typeof projectRef === 'string' && typeof nonce === 'string' ? { projectRef, nonce } : null;
}

/** The HTTP answer of a decision. */
function answer(decision: PassDecision): Response {
  if (decision.outcome === 'pass') {
    return json({ pass: decision.pass }, { headers: NO_STORE });
  }

  if (decision.outcome === 'refused') {
    return json({ code: decision.code }, { status: decision.status, headers: NO_STORE });
  }

  return json({}, { status: decision.status, headers: NO_STORE });
}

/**
 * Answers a backend's request for a pass. Never throws: every fault is a `retry` answer.
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  if (request.method !== 'POST') {
    return json({}, { status: HTTP_METHOD_NOT_ALLOWED, headers: NO_STORE });
  }

  const body = await readBody(request);

  if (!body) {
    return json({}, { status: HTTP_BAD_REQUEST, headers: NO_STORE });
  }

  return answer(await issuePass({ ...body, backendKey: readBackendKey(request) }, context));
}
