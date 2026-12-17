/**
 * Revokes one of the caller's developer API keys at once (codewrx-api-key T1, D4).
 *
 *   DELETE /api/account/api-keys/<keyId> → { revoked: true }
 *
 * Another account's key, an unknown id and a key already revoked are the same 404, so nobody learns which key ids
 * exist. A revoked key is refused by the very next key check. Every answer is `no-store`.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { apiKeyErrorResponse, revokeApiKey } from '~/lib/.server/api-keys/api-keys';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

const HTTP_METHOD_NOT_ALLOWED = 405;

/** Every answer is kept by nothing between the browser and us. */
const NO_STORE = { 'Cache-Control': 'no-store' };

/** DELETE: revokes the key. */
export async function action({ request, context, params }: ActionFunctionArgs): Promise<Response> {
  if (request.method !== 'DELETE') {
    return json({ error: true, message: 'Use DELETE.' }, { status: HTTP_METHOD_NOT_ALLOWED, headers: NO_STORE });
  }

  try {
    const user = await requireVerifiedUser(request, context);

    await revokeApiKey(user.id, params.keyId ?? '', context);

    return json({ revoked: true }, { headers: NO_STORE });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
