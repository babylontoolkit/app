/**
 * Calls the kit's database functions through PostgREST (`POST /rest/v1/rpc/<name>`), the function's only
 * way into the database (D34: no client library).
 *
 * A call made with the secret key runs as `service_role`; one made with a player's token runs as that
 * player, so the database's own checks apply to them.
 */
import type { FunctionEnvironment } from './environment';

/** The two kit schemas a call can name. */
export type KitSchema = 'codewrx' | 'codewrx_private';

/** What a call answers: the function's result, or a code saying why not. */
export type RpcResult<T> = { ok: true; data: T } | { ok: false; code: string };

/** The code of an exception the kit raises itself (`raise exception using errcode = 'P0001'`). */
const KIT_ERROR_CODE = 'P0001';

/** The code answered when PostgREST could not be reached at all. */
const UNREACHABLE_CODE = 'unreachable';

/** The code answered when PostgREST said yes with a body that is not JSON. */
const INVALID_ANSWER_CODE = 'invalid_answer';

/** The body PostgREST sends with an error. */
interface PostgrestError {
  code?: string;
  message?: string;
}

/**
 * Calls one database function.
 *
 * @param environment - The function's settings.
 * @param schema - The schema the function lives in.
 * @param name - The function's name.
 * @param args - Its arguments by name.
 * @param bearer - The secret key (runs as `service_role`) or a player's access token.
 * @returns The result; on a kit refusal `code` is the snake_case code the database raised (e.g.
 * `backend_offline`), on any other failure a PostgREST code (`PGRST202`), `http_<status>` or `unreachable`.
 */
export async function callRpc<T>(
  environment: FunctionEnvironment,
  schema: KitSchema,
  name: string,
  args: Record<string, unknown>,
  bearer: string,
): Promise<RpcResult<T>> {
  let response: Response;

  try {
    response = await environment.fetchFunction(`${environment.supabaseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: environment.secretKey,
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        'content-profile': schema,
        'accept-profile': schema,
      },
      body: JSON.stringify(args),
    });
  } catch {
    return { ok: false, code: UNREACHABLE_CODE };
  }

  const text = await response.text().catch(() => '');

  if (!response.ok) {
    return { ok: false, code: errorCodeOf(text, response.status) };
  }

  try {
    return { ok: true, data: (text.length === 0 ? null : JSON.parse(text)) as T };
  } catch {
    return { ok: false, code: INVALID_ANSWER_CODE };
  }
}

/**
 * The code of a PostgREST error body.
 *
 * @param text - The body.
 * @param status - The HTTP status, used when the body says nothing.
 * @returns The kit's own code, PostgREST's code, or `http_<status>`.
 */
function errorCodeOf(text: string, status: number): string {
  let error: PostgrestError = {};

  try {
    error = JSON.parse(text) as PostgrestError;
  } catch {
    return `http_${status}`;
  }

  if (error.code === KIT_ERROR_CODE && error.message) {
    return error.message;
  }

  return error.code || `http_${status}`;
}
