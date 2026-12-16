/**
 * A project's sign-in settings in its own Supabase (supabase-game-backend T5).
 *
 *   POST /api/projects/:id/backend/sign-in { action: 'discord', clientId, clientSecret, answers?, gameId? }
 *   POST /api/projects/:id/backend/sign-in { action: 'addresses', addresses, publishedAddress, gameId? }
 *   POST /api/projects/:id/backend/sign-in { action: 'activity-mapping', done, gameId? }
 *        → BackendStatus (its `sharedWith` names the other projects on the same Supabase project)
 *
 * Every action is a change: a signed-in owner, Supabase access and an active plan. The Discord client secret is
 * sent to Supabase (Auth and the function's Vault) and never kept, logged or answered.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  requireBackendRef,
  requireBackendRequest,
  withAccessCookie,
  type BackendRequest,
} from '~/lib/.server/game-backend/backend-request';
import { callFunctionAdmin } from '~/lib/.server/game-backend/function-admin';
import { FIXED_ALLOWED_ADDRESSES, projectsSharing, readBackendStatus } from '~/lib/.server/game-backend/status';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import type { SetupAnswer } from '~/lib/game-backend/project-settings';

/** A Discord application's client id: a snowflake of digits. */
const DISCORD_CLIENT_ID_PATTERN = /^\d{5,25}$/;

/** The longest Discord client secret accepted, in characters. */
const MAXIMUM_CLIENT_SECRET_LENGTH = 256;

/** The most allowed addresses one save may name. */
const MAXIMUM_ADDRESSES = 50;

/** An allowed address: any `https://` address (Supabase wildcards allowed) or a `http://localhost:<port>` one. */
const ALLOWED_ADDRESS_PATTERN = /^(?:https:\/\/[^\s,]+|http:\/\/localhost:\d{1,5}(?:\/[^\s,]*)?)$/;

/** The body of a POST. */
interface SignInActionBody {
  action?: string;
  clientId?: unknown;
  clientSecret?: unknown;
  addresses?: unknown;
  publishedAddress?: unknown;
  done?: unknown;
  gameId?: unknown;
  answers?: { other_discord_application?: SetupAnswer };
}

/**
 * POST: one of the actions in the file header.
 */
export async function action(args: ActionFunctionArgs) {
  try {
    if (args.request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const user = await requireVerifiedUser(args.request, args.context);
    const project = await requireOwnedProject(user, args.params.projectId ?? '', args.context);
    const backend = await requireBackendRequest({ ...args, owner: { user, project } }, 'change');
    const body = (await args.request.json().catch(() => ({}))) as SignInActionBody;

    await applySignInChange(backend, body, args.context);

    const gameId = typeof body.gameId === 'string' ? body.gameId : null;

    return withAccessCookie(json(await readBackendStatus(backend, args.context, { gameId })), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * Runs one action.
 * @param backend - The guarded request.
 * @param body - The POST body.
 * @param context - The Remix load context.
 * @throws BackendRefusal (400 `action_unknown`) for an action this route does not have.
 */
async function applySignInChange(backend: BackendRequest, body: SignInActionBody, context: unknown): Promise<void> {
  switch (body.action) {
    case 'discord':
      return saveDiscord(backend, body, context);
    case 'addresses':
      return saveAddresses(backend, body);
    case 'activity-mapping':
      return saveActivityMapping(backend, body);
    default:
      throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
  }
}

/**
 * Turns on Discord sign-in with the developer's application. When other projects share this Supabase project
 * and it already signs in with another Discord application, the developer must answer `replace` first.
 * @param backend - The guarded request.
 * @param body - `clientId`, `clientSecret` and, for the question, `answers`.
 * @param context - The Remix load context.
 * @throws BackendRefusal (400 `discord_invalid`, 409 `setup_question`).
 */
async function saveDiscord(backend: BackendRequest, body: SignInActionBody, context: unknown): Promise<void> {
  const projectRef = requireBackendRef(backend.project);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';

  if (
    !DISCORD_CLIENT_ID_PATTERN.test(clientId) ||
    clientSecret.length === 0 ||
    clientSecret.length > MAXIMUM_CLIENT_SECRET_LENGTH
  ) {
    throw new BackendRefusal(400, 'discord_invalid', "Paste the Discord application's Client ID and Client Secret.");
  }

  const authConfig = await backend.api.getAuthConfig(projectRef);
  const currentClientId = authConfig.external_discord_enabled ? (authConfig.external_discord_client_id ?? '') : '';
  const sharedWith = await projectsSharing(backend, projectRef, context);
  const replacesShared = currentClientId.length > 0 && currentClientId !== clientId && sharedWith.length > 0;

  if (replacesShared && body.answers?.other_discord_application !== 'replace') {
    throw new BackendRefusal(409, 'setup_question', 'Answer the question before anything changes.', {
      questions: [{ id: 'other_discord_application', clientId: currentClientId }],
      sharedWith,
    });
  }

  await backend.api.updateAuthConfig(projectRef, {
    external_discord_enabled: true,
    external_discord_client_id: clientId,
    external_discord_secret: clientSecret,
  });
  await callFunctionAdmin(backend, '/admin/discord-secret', { clientId, clientSecret });
}

/**
 * Checks one address.
 * @param address - The address.
 * @returns The trimmed address.
 * @throws BackendRefusal (400 `address_invalid`, naming it).
 */
function requireAllowedAddress(address: unknown): string {
  const trimmed = typeof address === 'string' ? address.trim() : '';

  if (!ALLOWED_ADDRESS_PATTERN.test(trimmed)) {
    throw new BackendRefusal(
      400,
      'address_invalid',
      'An address must start with https:// or be http://localhost:<port>.',
      { address: typeof address === 'string' ? address : String(address) },
    );
  }

  return trimmed;
}

/**
 * Sets the addresses Supabase Auth may send players back to: the App Builder's own origin (the preview), the
 * project's live published game, the two local servers, and the developer's own list.
 * @param backend - The guarded request.
 * @param body - `addresses` (the developer's list) and `publishedAddress` (the live game's origin, or `null`).
 * @throws BackendRefusal (400 `address_invalid`).
 */
async function saveAddresses(backend: BackendRequest, body: SignInActionBody): Promise<void> {
  const projectRef = requireBackendRef(backend.project);
  const given = Array.isArray(body.addresses) ? body.addresses : [];

  if (given.length > MAXIMUM_ADDRESSES) {
    throw new BackendRefusal(400, 'address_invalid', `Name at most ${MAXIMUM_ADDRESSES} addresses.`);
  }

  const addresses = given.map(requireAllowedAddress);
  const published =
    body.publishedAddress === null || body.publishedAddress === undefined
      ? []
      : [requireAllowedAddress(body.publishedAddress)];
  const allowList = new Set([new URL(backend.appUrl).origin, ...published, ...FIXED_ALLOWED_ADDRESSES, ...addresses]);

  await backend.api.updateAuthConfig(projectRef, { uri_allow_list: [...allowList].join(',') });
}

/**
 * Records whether the developer added the Activity URL mapping in Discord's portal.
 * @param backend - The guarded request.
 * @param body - `done`.
 */
async function saveActivityMapping(backend: BackendRequest, body: SignInActionBody): Promise<void> {
  const projectRef = requireBackendRef(backend.project);
  const done = body.done === true;

  await backend.api.runSql(
    projectRef,
    `insert into codewrx_private.settings (name, value) values ('activity_mapping_done', to_jsonb(${done}::boolean))
on conflict (name) do update set value = excluded.value`,
  );
}
