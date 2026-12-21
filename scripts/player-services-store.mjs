#!/usr/bin/env node
/**
 * Operator script for the CODEWRX Player Services store (codewrx-player-services D12).
 *
 * The store is a CODEWRX-owned Supabase project that runs the Game Backend kit's SQL plus one overlay file
 * (`game-backend-kit/player-services/100_player_services.sql`). It gets no Edge Function, no access-token hook
 * and no schedule, so `090_schedule.sql` is skipped.
 *
 *   node scripts/player-services-store.mjs setup
 *     → runs the kit's SQL files in name order and then the overlay, exposes the `codewrx` schemas to the
 *       store's API, and prints the overlay version. Safe to run again after a kit or overlay change.
 *   node scripts/player-services-store.mjs check
 *     → prints the overlay version the store runs, then proves the store lets the overlay act as a player
 *       (`acting as a player: ok`). On a store that does not, it prints the database's message and exits 1.
 *   node scripts/player-services-store.mjs delete-player <discordId>
 *     → removes everything the store holds about one player, then their store account.
 *
 * Settings come from the environment (for local work: `node --env-file=.env.local scripts/…`):
 *   PLAYER_SERVICES_SUPABASE_URL         the store's address, for every command
 *   SUPABASE_ACCESS_TOKEN                a personal access token of the account that owns the store (setup, check)
 *   PLAYER_SERVICES_SUPABASE_SECRET_KEY  the store's secret key (delete-player)
 *
 * Both keys are SECRETS. This script sends them only to Supabase and never prints one. It also never prints
 * a response body, only a file name and an HTTP status. The one exception is `check`, which prints the
 * database's own error message when the store cannot act as a player; that message holds no key.
 *
 * Node built-ins only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** What the script prints when it is run without a command it knows. */
const USAGE = [
  'Usage: node scripts/player-services-store.mjs <command>',
  '',
  'Commands:',
  "  setup                     install the kit's SQL and the Player Services overlay on the store",
  '  check                     print the overlay version the store runs, and prove it can act as a player',
  '  delete-player <discordId> remove one player from the store, with their store account',
  '',
  'Settings (environment):',
  "  PLAYER_SERVICES_SUPABASE_URL         the store's address (https://<ref>.supabase.co)",
  '  SUPABASE_ACCESS_TOKEN                personal access token of the account that owns the store (setup, check)',
  "  PLAYER_SERVICES_SUPABASE_SECRET_KEY  the store's secret key (delete-player)",
].join('\n');

/** The Supabase Management API, which runs SQL on a project for its owner. */
const MANAGEMENT_API_URL = 'https://api.supabase.com';

/** The kit file the store does not get: it has no pass to refresh and no Edge Function to call. */
const SKIPPED_KIT_FILE = '090_schedule.sql';

/** The schemas the store's API must expose, as the kit's own setup sets them. */
const EXPOSED_SCHEMAS = 'public,graphql_public,codewrx,codewrx_private';

/** Reads the overlay version the store runs. */
const VERSION_QUERY = 'select codewrx_private.platform_store_version() as version';

/**
 * Proves on the real store what the tests prove on PGlite (D13): a claim set for one transaction is what
 * `auth.uid()` reads, which is how the overlay posts a score as the player. It changes nothing in the store.
 */
const ACT_AS_PLAYER_STATEMENT = `do $$
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001"}', true);
  if auth.uid() is distinct from '00000000-0000-0000-0000-000000000001'::uuid then
    raise exception 'act_as_unsupported';
  end if;
end
$$;`;

/** What `check` prints when the store can act as a player. */
const ACT_AS_PLAYER_OK = 'acting as a player: ok';

/** Matches a Supabase project address and captures its ref. */
const SUPABASE_PROJECT_URL = /^https?:\/\/([a-z0-9-]+)\.supabase\./i;

/** A Discord id: digits only, as the kit checks it. */
const DISCORD_ID = /^[0-9]{1,25}$/;

/** The kit's SQL folder and the overlay file, found from this script's own place. */
const KIT_SQL_FOLDER = fileURLToPath(new URL('../game-backend-kit/sql/', import.meta.url));
const OVERLAY_PATH = fileURLToPath(
  new URL('../game-backend-kit/player-services/100_player_services.sql', import.meta.url),
);

/** A mistake the operator can fix. Its message is printed as it is, and the script exits with code 1. */
class OperatorError extends Error {}

/**
 * Reads one required setting.
 * @param {string} name - The environment variable's name.
 * @returns {string} Its value.
 * @throws {OperatorError} When it is not set; the message names the variable and never a value.
 */
function requireSetting(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new OperatorError(`Missing setting: ${name}`);
  }

  return value;
}

/**
 * The project ref a store address names.
 * @param {string} storeUrl - The address, `https://<ref>.supabase.co`.
 * @returns {string} The ref.
 * @throws {OperatorError} When the address is not a Supabase project address.
 */
export function projectRefOf(storeUrl) {
  const match = SUPABASE_PROJECT_URL.exec(storeUrl);

  if (!match) {
    throw new OperatorError(
      'PLAYER_SERVICES_SUPABASE_URL is not a Supabase project address (https://<ref>.supabase.co)',
    );
  }

  return match[1].toLowerCase();
}

/**
 * The SQL files `setup` runs, in the order it runs them: the kit's files by name without the schedule, then
 * the overlay.
 * @returns {{ name: string, sql: string }[]} Each file's name and text.
 */
export function listStoreSqlFiles() {
  const kitFiles = readdirSync(KIT_SQL_FOLDER)
    .filter((fileName) => fileName.endsWith('.sql') && fileName !== SKIPPED_KIT_FILE)
    .sort()
    .map((fileName) => ({ name: fileName, sql: readFileSync(`${KIT_SQL_FOLDER}${fileName}`, 'utf8') }));

  return [...kitFiles, { name: 'player-services/100_player_services.sql', sql: readFileSync(OVERLAY_PATH, 'utf8') }];
}

/**
 * Sends one request to the Management API for the store's project.
 * @param {string} projectRef - The store's project ref.
 * @param {string} accessToken - The owner's personal access token.
 * @param {'POST' | 'PATCH'} method - The HTTP method.
 * @param {string} path - The path under the project, e.g. `/database/query`.
 * @param {Record<string, unknown>} body - The JSON body.
 * @returns {Promise<Response>} The answer.
 */
function sendToManagementApi(projectRef, accessToken, method, path, body) {
  return fetch(`${MANAGEMENT_API_URL}/v1/projects/${projectRef}${path}`, {
    method,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * Reads the overlay version the store runs.
 * @param {string} projectRef - The store's project ref.
 * @param {string} accessToken - The owner's personal access token.
 * @returns {Promise<number>} The version.
 * @throws {OperatorError} When the store does not answer one (the overlay is not installed, or the token is refused).
 */
async function readOverlayVersion(projectRef, accessToken) {
  const response = await sendToManagementApi(projectRef, accessToken, 'POST', '/database/query', {
    query: VERSION_QUERY,
  });

  if (!response.ok) {
    throw new OperatorError(`The store did not answer its overlay version (HTTP ${response.status}). Run setup first.`);
  }

  const rows = await response.json().catch(() => null);
  const version = Array.isArray(rows) ? rows[0]?.version : undefined;

  if (typeof version !== 'number') {
    throw new OperatorError('The store answered no overlay version. Run setup first.');
  }

  return version;
}

/**
 * Runs the act-as-a-player statement on the store.
 * @param {string} projectRef - The store's project ref.
 * @param {string} accessToken - The owner's personal access token.
 * @returns {Promise<void>} Resolves when the store can act as a player.
 * @throws {OperatorError} With the database's own message when the statement fails, or the HTTP status when the
 *   answer carries none.
 */
async function proveActingAsPlayer(projectRef, accessToken) {
  const response = await sendToManagementApi(projectRef, accessToken, 'POST', '/database/query', {
    query: ACT_AS_PLAYER_STATEMENT,
  });

  if (response.ok) {
    return;
  }

  const answer = await response.json().catch(() => null);
  const databaseMessage = typeof answer?.message === 'string' ? answer.message : `HTTP ${response.status}`;

  throw new OperatorError(`acting as a player: ${databaseMessage}`);
}

/**
 * `setup`: installs the kit and the overlay on the store and exposes the kit's schemas.
 * @returns {Promise<void>}
 * @throws {OperatorError} At the first file or call the store refuses, naming it and the HTTP status.
 */
async function setUpStore() {
  const accessToken = requireSetting('SUPABASE_ACCESS_TOKEN');
  const projectRef = projectRefOf(requireSetting('PLAYER_SERVICES_SUPABASE_URL'));

  for (const file of listStoreSqlFiles()) {
    const response = await sendToManagementApi(projectRef, accessToken, 'POST', '/database/query', {
      query: file.sql,
    });

    if (!response.ok) {
      throw new OperatorError(`${file.name} failed (HTTP ${response.status}). Nothing after it was run.`);
    }

    console.log(`ran ${file.name}`);
  }

  const exposed = await sendToManagementApi(projectRef, accessToken, 'PATCH', '/postgrest', {
    db_schema: EXPOSED_SCHEMAS,
  });

  if (!exposed.ok) {
    throw new OperatorError(`Exposing the store's schemas failed (HTTP ${exposed.status}).`);
  }

  const version = await readOverlayVersion(projectRef, accessToken);

  console.log(`Player-services store ready (overlay version ${version})`);
}

/**
 * `check`: prints the overlay version the store runs, then proves the store can act as a player.
 * @returns {Promise<void>}
 * @throws {OperatorError} When a setting is missing, the store answers no version, or it cannot act as a player
 *   (the message is then the database's own).
 */
export async function checkStore() {
  const accessToken = requireSetting('SUPABASE_ACCESS_TOKEN');
  const projectRef = projectRefOf(requireSetting('PLAYER_SERVICES_SUPABASE_URL'));
  const version = await readOverlayVersion(projectRef, accessToken);

  console.log(`Player-services store overlay version ${version}`);

  await proveActingAsPlayer(projectRef, accessToken);

  console.log(ACT_AS_PLAYER_OK);
}

/**
 * `delete-player`: removes a player's agreements, sessions, sign-ins and scores, then their store account.
 * @param {string | undefined} discordId - The player's Discord id, from the command line.
 * @returns {Promise<void>}
 * @throws {OperatorError} When the id is missing or malformed, a setting is missing, or the store refuses.
 */
async function deletePlayer(discordId) {
  if (!discordId || !DISCORD_ID.test(discordId)) {
    throw new OperatorError(`delete-player needs a Discord id (digits only).\n\n${USAGE}`);
  }

  const storeUrl = requireSetting('PLAYER_SERVICES_SUPABASE_URL').replace(/\/+$/, '');
  const secretKey = requireSetting('PLAYER_SERVICES_SUPABASE_SECRET_KEY');
  const keyHeaders = { apikey: secretKey, authorization: `Bearer ${secretKey}` };

  const removal = await fetch(`${storeUrl}/rest/v1/rpc/platform_delete_player`, {
    method: 'POST',
    headers: {
      ...keyHeaders,
      'content-type': 'application/json',
      'content-profile': 'codewrx_private',
      'accept-profile': 'codewrx_private',
    },
    body: JSON.stringify({ discord_id: discordId }),
  });

  if (!removal.ok) {
    throw new OperatorError(`Removing player ${discordId} failed (HTTP ${removal.status}). Nothing was removed.`);
  }

  console.log(`Removed the agreements, sessions, sign-ins and scores of player ${discordId}.`);

  const accountId = await removal.json().catch(() => null);

  if (typeof accountId !== 'string') {
    console.log('The store holds no account for this player.');
    return;
  }

  const accountRemoval = await fetch(`${storeUrl}/auth/v1/admin/users/${encodeURIComponent(accountId)}`, {
    method: 'DELETE',
    headers: keyHeaders,
  });

  if (!accountRemoval.ok) {
    throw new OperatorError(
      `Removing store account ${accountId} failed (HTTP ${accountRemoval.status}). Run it again.`,
    );
  }

  console.log(`Removed store account ${accountId}.`);
}

/**
 * Runs the command named on the command line.
 * @param {string[]} commandLine - The arguments after the script's name.
 * @returns {Promise<void>}
 * @throws {OperatorError} With the usage text when the command is missing or unknown.
 */
async function main(commandLine) {
  const [command, argument] = commandLine;

  if (command === 'setup') {
    return setUpStore();
  }

  if (command === 'check') {
    return checkStore();
  }

  if (command === 'delete-player') {
    return deletePlayer(argument);
  }

  throw new OperatorError(USAGE);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => {
    // An operator mistake prints its own sentence; anything else (the network) prints its message, never a key.
    console.error(error instanceof OperatorError ? error.message : `player-services-store: ${error.message}`);
    process.exit(1);
  });
}
