/**
 * `POST /account/delete` — a player deletes their own account, from every game of this backend.
 *
 * The player's token is checked with Supabase Auth, `codewrx.delete_my_account` runs with that token (so
 * the database erases exactly that player), then the Auth account itself is deleted. It works while the
 * backend is offline (D58): leaving is never blocked by a missing pass.
 */
import { answerOk, bearerTokenOf, HTTP_STATUS, refuse, statusForDatabaseCode, type RouteAnswer } from './answers';
import { deleteAccount, readAccountOfToken } from './auth-admin';
import type { FunctionEnvironment } from './environment';
import { callRpc } from './postgrest';

/**
 * Handles `POST /account/delete` with `Authorization: Bearer <player token>`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true }`, or a refusal (`sign_in_required` when the token is missing or not valid).
 */
export async function deleteOwnAccount(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const accessToken = bearerTokenOf(request);
  const account = accessToken ? await readAccountOfToken(environment, accessToken) : null;

  if (!accessToken || !account) {
    return refuse(HTTP_STATUS.unauthorized, 'sign_in_required');
  }

  const erased = await callRpc<null>(environment, 'codewrx', 'delete_my_account', {}, accessToken);

  if (!erased.ok) {
    return refuse(statusForDatabaseCode(erased.code), erased.code);
  }

  const isDeleted = await deleteAccount(environment, account.id);

  return isDeleted ? answerOk() : refuse(HTTP_STATUS.serverError, 'server_error');
}
