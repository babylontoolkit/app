#!/usr/bin/env node
/**
 * Operator script for CODEWRX Player Services: sign-in and simple leaderboards, inside the Platform Services database
 * (codewrx-player-services D12; one-platform-database D1, D4, D6).
 *
 * Platform Services is the one CODEWRX-owned Supabase project of a site. It holds the developers' accounts, credits and
 * payments in `public`, and Player Services in two schemas of their own, `codewrx` and `codewrx_private`: "the store"
 * in this script. The store is the Game Backend kit's SQL plus one overlay file
 * (`game-backend-kit/player-services/100_player_services.sql`). It gets no Edge Function, no access-token hook and no
 * schedule, so `090_schedule.sql` is skipped.
 *
 *   node scripts/player-services-store.mjs setup
 *     → run it after `supabase db push --remote`. Runs the kit's SQL files in name order and then the overlay, exposes the
 *       `codewrx` schemas to the project's API, and prints the overlay version. Safe to run again after a kit or overlay
 *       change. It stops, before any change, on a project that holds the old, separate store (overlay version 1 or 2).
 *       🔴 It deletes every score over the platform's limit (each board's top 10); run `check` first to see how many.
 *   node scripts/player-services-store.mjs check
 *     → prints the overlay version, then proves that the overlay can act as a player (`acting as a player: ok`) and
 *       that players are apart from accounts and closed to browsers (`players are apart from accounts: ok`). When one
 *       of them does not hold it says why and exits 1. Last, it prints how many stored scores are over the limit. It
 *       changes nothing.
 *   node scripts/player-services-store.mjs delete-player <discordId>
 *     → removes everything Player Services hold about one player.
 *   node scripts/player-services-store.mjs sql
 *     → prints the SQL that `setup` runs, for a local database: pipe it into `psql -v ON_ERROR_STOP=1`. Needs no
 *       settings and sends nothing.
 *
 * Settings come from the environment (for local work: `node --env-file=.env.local scripts/…`):
 *   SUPABASE_URL               the address of the Platform Services project (setup, check, delete-player)
 *   SUPABASE_ACCESS_TOKEN      a personal access token of the account that owns the project (setup, check)
 *   SUPABASE_SERVICE_ROLE_KEY  the project's service-role key (delete-player)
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
  "  setup                     install the kit's SQL and the Player Services overlay on Platform Services, after",
  '                            `supabase db push --remote`; deletes the scores over the limit (each board keeps its top 10)',
  '  check                     print the installed overlay version, prove it can act as a player and that players are',
  '                            apart from accounts, and count the scores over the limit; changes nothing',
  '  delete-player <discordId> remove everything Player Services hold about one player',
  '  sql                       print the SQL that setup runs, for a local database; needs no settings',
  '',
  'Settings (environment):',
  '  SUPABASE_URL               the Platform Services address, https://<ref>.supabase.co (setup, check, delete-player)',
  '  SUPABASE_ACCESS_TOKEN      personal access token of the account that owns the project (setup, check)',
  "  SUPABASE_SERVICE_ROLE_KEY  the project's service-role key (delete-player)",
].join('\n');

/** The Supabase Management API, which runs SQL on a project for its owner. */
const MANAGEMENT_API_URL = 'https://api.supabase.com';

/** The kit file the store does not get: it has no pass to refresh and no Edge Function to call. */
const SKIPPED_KIT_FILE = '090_schedule.sql';

/** The schemas the project's API must expose. The same list as `api.schemas` in `supabase/config.jsonc`. */
const EXPOSED_SCHEMAS = 'public,graphql_public,codewrx,codewrx_private';

/** Reads the overlay version the store runs. */
const VERSION_QUERY = 'select codewrx_private.platform_store_version() as version';

/** Answers whether a project has an overlay at all; on one without it, `VERSION_QUERY` would fail. */
const OVERLAY_INSTALLED_QUERY =
  "select to_regprocedure('codewrx_private.platform_store_version()') is not null as installed";

/** The first overlay version made for Platform Services. Older ones gave every player a Supabase Auth account. */
const FIRST_SHARED_OVERLAY_VERSION = 3;

/** What `setup` answers on a project with an older overlay (one-platform-database D6). */
const OLD_STORE_MESSAGE =
  'This project holds the old, separate player-services store. Use a new, empty project for Platform Services.';

/**
 * Counts what would mix players with accounts or open them to browsers: foreign keys from the two schemas to
 * `auth.users`, and pairs of a browser role and a schema it may use. Both are 0 after `setup`.
 */
export const SEPARATION_QUERY = `select
  (select count(*)::int
     from pg_catalog.pg_constraint as link
     join pg_catalog.pg_namespace as home on home.oid = link.connamespace
    where link.contype = 'f' and link.confrelid = 'auth.users'::regclass
      and home.nspname in ('codewrx', 'codewrx_private')) as account_links,
  (select count(*)::int
     from unnest(array['anon', 'authenticated']) as browser(role_name)
    cross join unnest(array['codewrx', 'codewrx_private']) as home(schema_name)
    where has_schema_privilege(browser.role_name, home.schema_name, 'usage')) as open_schemas`;

/** What `check` prints when players are apart from accounts and closed to browsers. */
const SEPARATION_OK = 'players are apart from accounts: ok';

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

/** How many scores one simple board keeps. The same number as `MAXIMUM_SIMPLE_BOARD_ENTRIES`; a spec compares them. */
export const MOST_BOARD_ENTRIES = 10;

/**
 * Counts the stored scores, and those `setup` would delete: below a board's top 10, only marked removed, of an old
 * season, or on an archived board. It uses no overlay function, so it also answers on a store from before the limit.
 */
export const SCORES_OVER_LIMIT_QUERY = `select coalesce(sum(per_board.stored), 0)::int as stored,
       coalesce(sum(per_board.stored - per_board.kept), 0)::int as over_limit
  from (select count(*) as stored,
               case when board.visibility = 'archived' then 0
                    else least(count(*) filter (where entry.removed_at is null
                                                  and entry.season = board.current_season), ${MOST_BOARD_ENTRIES})
               end as kept
          from codewrx_private.scores as entry
          join codewrx_private.boards as board
            on board.game_id = entry.game_id and board.board_id = entry.board_id
         group by board.game_id, board.board_id) as per_board`;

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
 * The project ref a Supabase address names.
 * @param {string} projectUrl - The address, `https://<ref>.supabase.co`.
 * @returns {string} The ref.
 * @throws {OperatorError} When the address is not a Supabase project address.
 */
export function projectRefOf(projectUrl) {
  const match = SUPABASE_PROJECT_URL.exec(projectUrl);

  if (!match) {
    throw new OperatorError('SUPABASE_URL is not a Supabase project address (https://<ref>.supabase.co)');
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
 * Sends one request to the Management API for the Platform Services project.
 * @param {string} projectRef - The project's ref.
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
 * @param {string} projectRef - The project's ref.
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
 * Stops on a project that holds the old, separate store. A project without an overlay goes on. It only reads.
 * @param {string} projectRef - The project's ref.
 * @param {string} accessToken - The owner's personal access token.
 * @returns {Promise<void>} Resolves when `setup` may change the project.
 * @throws {OperatorError} On overlay version 1 or 2, or when the project does not answer.
 */
async function refuseOldStore(projectRef, accessToken) {
  const response = await sendToManagementApi(projectRef, accessToken, 'POST', '/database/query', {
    query: OVERLAY_INSTALLED_QUERY,
  });
  const rows = response.ok ? await response.json().catch(() => null) : null;
  const isInstalled = Array.isArray(rows) ? rows[0]?.installed : undefined;

  if (typeof isInstalled !== 'boolean') {
    throw new OperatorError(`The project did not answer (HTTP ${response.status}). Nothing was changed.`);
  }

  if (isInstalled && (await readOverlayVersion(projectRef, accessToken)) < FIRST_SHARED_OVERLAY_VERSION) {
    throw new OperatorError(OLD_STORE_MESSAGE);
  }
}

/**
 * Proves that no player depends on an account and that no browser role reaches the store.
 * @param {string} projectRef - The project's ref.
 * @param {string} accessToken - The owner's personal access token.
 * @returns {Promise<void>} Resolves when players are apart from accounts.
 * @throws {OperatorError} When a link or a grant is left, or the project does not answer.
 */
async function provePlayersAreApart(projectRef, accessToken) {
  const response = await sendToManagementApi(projectRef, accessToken, 'POST', '/database/query', {
    query: SEPARATION_QUERY,
  });
  const rows = response.ok ? await response.json().catch(() => null) : null;
  const counts = Array.isArray(rows) ? rows[0] : undefined;

  if (typeof counts?.account_links !== 'number' || typeof counts?.open_schemas !== 'number') {
    throw new OperatorError(`players are apart from accounts: no answer (HTTP ${response.status})`);
  }

  if (counts.account_links > 0 || counts.open_schemas > 0) {
    throw new OperatorError(
      `players are apart from accounts: NO. Links to accounts: ${counts.account_links}; ` +
        `schemas open to browser roles: ${counts.open_schemas}. Run setup again.`,
    );
  }
}

/**
 * Runs the act-as-a-player statement on the store.
 * @param {string} projectRef - The project's ref.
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
 * Counts the scores the store holds and those over the limit, which `setup` would delete.
 * @param {string} projectRef - The project's ref.
 * @param {string} accessToken - The owner's personal access token.
 * @returns {Promise<{ stored: number, overLimit: number }>} The two counts.
 * @throws {OperatorError} When the store does not answer them.
 */
async function countScoresOverLimit(projectRef, accessToken) {
  const response = await sendToManagementApi(projectRef, accessToken, 'POST', '/database/query', {
    query: SCORES_OVER_LIMIT_QUERY,
  });
  const rows = response.ok ? await response.json().catch(() => null) : null;
  const counts = Array.isArray(rows) ? rows[0] : undefined;

  if (typeof counts?.stored !== 'number' || typeof counts?.over_limit !== 'number') {
    throw new OperatorError(`The store did not answer its score counts (HTTP ${response.status}).`);
  }

  return { stored: counts.stored, overLimit: counts.over_limit };
}

/**
 * `setup`: installs the kit and the overlay on Platform Services and exposes the kit's schemas. The overlay also
 * deletes the scores over the limit.
 * @returns {Promise<void>}
 * @throws {OperatorError} On a project with the old, separate store, before any change; otherwise at the first file or
 *   call the project refuses, naming it and the HTTP status.
 */
export async function setUpStore() {
  const accessToken = requireSetting('SUPABASE_ACCESS_TOKEN');
  const projectRef = projectRefOf(requireSetting('SUPABASE_URL'));

  await refuseOldStore(projectRef, accessToken);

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

  console.log(`Player Services ready in Platform Services (overlay version ${version})`);
}

/**
 * `check`: prints the overlay version the store runs, then proves that it can act as a player and that players are apart
 * from accounts.
 * @returns {Promise<void>}
 * @throws {OperatorError} When a setting is missing, the store answers no version, it cannot act as a player (the
 *   message is then the database's own), or a player still depends on an account or is open to a browser role.
 */
export async function checkStore() {
  const accessToken = requireSetting('SUPABASE_ACCESS_TOKEN');
  const projectRef = projectRefOf(requireSetting('SUPABASE_URL'));
  const version = await readOverlayVersion(projectRef, accessToken);

  console.log(`Player Services overlay version ${version}`);

  await proveActingAsPlayer(projectRef, accessToken);

  console.log(ACT_AS_PLAYER_OK);

  await provePlayersAreApart(projectRef, accessToken);

  console.log(SEPARATION_OK);

  const { stored, overLimit } = await countScoresOverLimit(projectRef, accessToken);

  console.log(`Leaderboard scores stored: ${stored}; over the limit of ${MOST_BOARD_ENTRIES} a board: ${overLimit}`);
}

/**
 * `delete-player`: removes everything Player Services hold about a player, in one call.
 * @param {string | undefined} discordId - The player's Discord id, from the command line.
 * @returns {Promise<void>}
 * @throws {OperatorError} When the id is missing or malformed, a setting is missing, or the store refuses.
 */
export async function deletePlayer(discordId) {
  if (!discordId || !DISCORD_ID.test(discordId)) {
    throw new OperatorError(`delete-player needs a Discord id (digits only).\n\n${USAGE}`);
  }

  const projectUrl = requireSetting('SUPABASE_URL').replace(/\/+$/, '');
  const serviceRoleKey = requireSetting('SUPABASE_SERVICE_ROLE_KEY');

  const removal = await fetch(`${projectUrl}/rest/v1/rpc/platform_delete_player`, {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
      'content-type': 'application/json',
      'content-profile': 'codewrx_private',
      'accept-profile': 'codewrx_private',
    },
    body: JSON.stringify({ discord_id: discordId }),
  });

  if (!removal.ok) {
    throw new OperatorError(`Removing player ${discordId} failed (HTTP ${removal.status}). Nothing was removed.`);
  }

  const wasKnown = await removal.json().catch(() => null);

  console.log(
    wasKnown === true
      ? `Removed the profile, agreements, sessions, sign-ins and scores of player ${discordId}.`
      : `Player Services did not know player ${discordId}. Nothing is left about them.`,
  );
}

/**
 * `sql`: prints the files `setup` runs, in the order it runs them.
 */
function printStoreSql() {
  for (const file of listStoreSqlFiles()) {
    process.stdout.write(`-- ${file.name}\n${file.sql}\n`);
  }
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

  if (command === 'sql') {
    return printStoreSql();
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
