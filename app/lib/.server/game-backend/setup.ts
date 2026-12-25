/**
 * Plans and applies a project's Game Backend setup in the developer's own Supabase (supabase-game-backend T5,
 * *Control flow — Setup*).
 *
 * `planSetup` changes nothing: it reads the Supabase project and lists, in plain words, what setup will add or
 * update, the kit SQL behind each SQL step, the other projects that already use this Supabase project, and any
 * question that must be answered first. `applySetup` plans again, stops before any change while a question is
 * unanswered, then runs every step in order. Each step is idempotent, so a setup that failed part way is
 * finished by running it again, and nothing outside the kit's own objects is deleted or rewritten.
 *
 * codewrx keeps only the Supabase project ref (on the project row) and the SHA-256 of the backend key
 * (`game_backends`); every key lives in the developer's Supabase.
 */
import { createPublicKey } from 'node:crypto';
import { getGameBackendStore, hashBackendKey, type GameBackendRecord } from './backends';
import { BackendRefusal, functionUrlOf, sqlLiteral, supabaseUrlOf, type BackendRequest } from './backend-request';
import { ADMIN_KEY_HEADER, ADMIN_KEY_VAULT_NAME } from './function-admin';
import { KIT_FUNCTION_FILES, KIT_SQL_FILES, KIT_VERSION } from './kit-manifest';
import { deliverLocalPass } from './local-pass';
import { BACKEND_KEY_BYTES } from './pass-issuer';
import { loadPassPrivateKey } from './signed-pass';
import {
  KIT_ACCESS_TOKEN_HOOK_URI,
  KIT_FUNCTION_SLUG,
  KIT_SECRET_NAMES,
  otherAccessTokenHook,
  projectsSharing,
  readBackendStatus,
  readKitState,
  type KitState,
} from './status';
import { toBase64Url } from './supabase-access';
import type { AuthConfigSubset, SupabaseProjectSummary } from './management-api';
import { getProjectStore } from '~/lib/.server/projects/store';
import { isValidGameId } from '~/lib/game-backend/game-id';
import type {
  BackendStatus,
  SetupAnswer,
  SetupPlan,
  SetupQuestion,
  SetupStep,
} from '~/lib/game-backend/project-settings';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.setup');

/** The schemas PostgREST must expose: players call `codewrx`, the function calls `codewrx_private` (README). */
export const KIT_API_SCHEMAS = ['codewrx', 'codewrx_private'] as const;

/** The name of the Supabase secret API key setup creates for the function. */
export const KIT_SECRET_KEY_NAME = 'codewrx';

/** The Vault name of the function's address, read by the `codewrx-pass` cron job. */
const FUNCTION_URL_VAULT_NAME = 'codewrx:function_url';

/** The last kit SQL file, which schedules the pass job; it runs after the function and its secrets exist. */
const SCHEDULE_SQL_FILE = '090_schedule.sql';

/** The longest display name of a game, in characters. */
const MAXIMUM_GAME_NAME_LENGTH = 100;

/** A Supabase project ref: lowercase letters and digits. */
const PROJECT_REF_PATTERN = /^[a-z0-9]{1,64}$/;

/** Supabase project statuses that mean the project is not running. */
const PAUSED_STATUSES: readonly SupabaseProjectSummary['status'][] = ['INACTIVE', 'PAUSING', 'RESTORING'];

/** What the developer asked for. */
export interface SetupInput {
  supabaseRef: string;
  gameId: string;
  gameName: string;
}

/** What setup reads before deciding anything; `applySetup` reuses it. */
interface SetupSurvey {
  project: SupabaseProjectSummary;
  kit: KitState;
  authConfig: AuthConfigSubset;
  apiSchemas: string[];
  hasFunction: boolean;
  missingSecrets: string[];
  record: GameBackendRecord | null;

  /** The project's publishable key, or `null` when it has none: recorded with the backend (D10). */
  publishableKey: string | null;
}

/**
 * Checks the developer's input.
 * @param input - The body's fields.
 * @returns The trimmed input.
 * @throws BackendRefusal (400) naming the field that is wrong.
 */
function validateInput(input: Partial<SetupInput>): SetupInput {
  const supabaseRef = typeof input.supabaseRef === 'string' ? input.supabaseRef.trim() : '';
  const gameId = typeof input.gameId === 'string' ? input.gameId : '';
  const gameName = typeof input.gameName === 'string' ? input.gameName.trim() : '';

  if (!PROJECT_REF_PATTERN.test(supabaseRef)) {
    throw new BackendRefusal(400, 'supabase_ref_invalid', 'Choose a Supabase project.');
  }

  if (!isValidGameId(gameId)) {
    throw new BackendRefusal(
      400,
      'game_id_invalid',
      'A game ID is 1 to 64 lowercase letters and digits joined by single dashes, like my-kart-racer.',
    );
  }

  if (gameName.length === 0 || gameName.length > MAXIMUM_GAME_NAME_LENGTH) {
    throw new BackendRefusal(400, 'game_name_invalid', 'Give the game a name of up to 100 characters.');
  }

  return { supabaseRef, gameId, gameName };
}

/**
 * Reads the Supabase project as setup needs it.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param context - The Remix load context.
 * @returns The survey.
 * @throws BackendRefusal (409 `supabase_paused`) when the Supabase project is not running.
 */
async function surveySupabase(backend: BackendRequest, input: SetupInput, context: unknown): Promise<SetupSurvey> {
  const project = await backend.api.getProject(input.supabaseRef);

  if (PAUSED_STATUSES.includes(project.status)) {
    throw new BackendRefusal(
      409,
      'supabase_paused',
      'This Supabase project is paused. Restore it in Supabase, then set up again.',
    );
  }

  const [kit, authConfig, apiSchemas, functions, secretNames, record, apiKeys] = await Promise.all([
    readKitState(backend.api, input.supabaseRef, input.gameId),
    backend.api.getAuthConfig(input.supabaseRef),
    backend.api.getPostgrestSchemas(input.supabaseRef),
    backend.api.listFunctions(input.supabaseRef),
    backend.api.listSecretNames(input.supabaseRef),
    getGameBackendStore(context).get(input.supabaseRef),
    backend.api.listApiKeys(input.supabaseRef, true),
  ]);

  return {
    project,
    kit,
    authConfig,
    apiSchemas,
    hasFunction: functions.some((edgeFunction) => edgeFunction.slug === KIT_FUNCTION_SLUG),
    missingSecrets: KIT_SECRET_NAMES.filter((name) => !secretNames.includes(name)),
    record,
    publishableKey: apiKeys.find((key) => key.type === 'publishable')?.apiKey ?? null,
  };
}

/**
 * The SQL that records the installed kit version.
 * @returns The statement.
 */
function kitInfoSql(): string {
  return `insert into codewrx_private.kit_info (id, version) values (1, ${KIT_VERSION})
on conflict (id) do update set version = excluded.version, updated_at = now();`;
}

/**
 * The SQL that registers the game; an existing row is left as it is.
 * @param input - The checked input.
 * @returns The statement.
 */
function registerGameSql(input: SetupInput): string {
  return `insert into codewrx_private.games (game_id, name) values (${sqlLiteral(input.gameId)}, ${sqlLiteral(input.gameName)})
on conflict (game_id) do nothing;`;
}

/** The kit SQL files that run before the function exists (all but the schedule). */
function kitTableFiles(): typeof KIT_SQL_FILES {
  return KIT_SQL_FILES.filter((file) => file.name !== SCHEDULE_SQL_FILE);
}

/** The schedule file's SQL. */
function scheduleSql(): string {
  return KIT_SQL_FILES.find((file) => file.name === SCHEDULE_SQL_FILE)?.sql ?? '';
}

/**
 * Whether this project already uses this Supabase project, so its game row is its own.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @returns `true` when the project row already points at the ref.
 */
function isOwnBackend(backend: BackendRequest, input: SetupInput): boolean {
  return backend.project.gameBackendRef === input.supabaseRef;
}

/**
 * The blocking questions of a survey.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param survey - The survey.
 * @returns The questions, in the order the panel asks them.
 */
function questionsOf(backend: BackendRequest, input: SetupInput, survey: SetupSurvey): SetupQuestion[] {
  const questions: SetupQuestion[] = [];

  if (survey.record && survey.record.userId !== backend.user.id) {
    questions.push({ id: 'owned_by_other_account' });
  }

  const otherHook = otherAccessTokenHook(survey.authConfig);

  if (otherHook) {
    questions.push({ id: 'other_access_token_hook', uri: otherHook });
  }

  if (survey.kit.game && !isOwnBackend(backend, input)) {
    questions.push({ id: 'game_id_taken', gameId: input.gameId, name: survey.kit.game.name });
  }

  return questions;
}

/**
 * Whether the kit or the function is behind or missing.
 * @param survey - The survey.
 * @returns The kind of the function step.
 */
function functionStepKind(survey: SetupSurvey): SetupStep['kind'] {
  if (!survey.hasFunction) {
    return 'add';
  }

  const isBehind = (survey.kit.version ?? 0) < KIT_VERSION;

  return isBehind || survey.missingSecrets.length > 0 ? 'update' : 'unchanged';
}

/**
 * The plain-words steps of a survey.
 * @param input - The checked input.
 * @param survey - The survey.
 * @returns The steps in the order the panel lists them.
 */
function stepsOf(input: SetupInput, survey: SetupSurvey): SetupStep[] {
  const kitKind: SetupStep['kind'] = !survey.kit.installed
    ? 'add'
    : (survey.kit.version ?? 0) < KIT_VERSION
      ? 'update'
      : 'unchanged';
  const hasApiSchemas = KIT_API_SCHEMAS.every((schema) => survey.apiSchemas.includes(schema));
  const hasOwnHook =
    survey.authConfig.hook_custom_access_token_enabled &&
    survey.authConfig.hook_custom_access_token_uri === KIT_ACCESS_TOKEN_HOOK_URI;
  const hasPass = survey.missingSecrets.length === 0 && survey.kit.installed;

  return [
    {
      id: 'kit',
      description: 'Add the codewrx tables and functions',
      kind: kitKind,
      sql: [...kitTableFiles().map((file) => file.sql), kitInfoSql()].join('\n\n'),
    },
    { id: 'api', description: 'Turn on the codewrx API', kind: hasApiSchemas ? 'unchanged' : 'add', sql: null },
    { id: 'function', description: 'Install the codewrx function', kind: functionStepKind(survey), sql: null },
    { id: 'pass', description: 'Keep the subscription pass', kind: hasPass ? 'unchanged' : 'add', sql: scheduleSql() },
    { id: 'hook', description: 'Add the player ID to sign-ins', kind: hasOwnHook ? 'unchanged' : 'add', sql: null },
    {
      id: 'game',
      description: `Register the game "${input.gameName}" (${input.gameId})`,
      kind: survey.kit.game ? 'unchanged' : 'add',
      sql: registerGameSql(input),
    },
  ];
}

/**
 * What setup will add or change; changes nothing.
 * @param backend - The guarded request.
 * @param rawInput - The body's `supabaseRef`, `gameId` and `gameName`.
 * @param context - The Remix load context.
 * @returns The plan.
 * @throws BackendRefusal (400) for bad input, (409 `supabase_paused`) for a paused Supabase project;
 *   PlatformProjectError (403) for the platform's own project, before any request.
 */
export async function planSetup(
  backend: BackendRequest,
  rawInput: Partial<SetupInput>,
  context?: unknown,
): Promise<SetupPlan> {
  const input = validateInput(rawInput);
  const survey = await surveySupabase(backend, input, context);

  return {
    supabaseRef: input.supabaseRef,
    gameId: input.gameId,
    steps: stepsOf(input, survey),
    sharedWith: await projectsSharing(backend, input.supabaseRef, context),
    questions: questionsOf(backend, input, survey),
  };
}

/** The answers each question accepts. */
const ACCEPTED_ANSWERS: Readonly<Record<SetupQuestion['id'], readonly SetupAnswer[]>> = {
  owned_by_other_account: ['take_over'],
  other_access_token_hook: ['keep', 'replace'],
  other_discord_application: ['keep', 'replace'],
  game_id_taken: ['same_game'],
};

/**
 * Stops before any change while a question has no usable answer.
 * @param questions - The fresh plan's questions.
 * @param answers - The developer's answers.
 * @throws BackendRefusal (409 `setup_question`) carrying the open questions.
 */
function requireAnswers(questions: SetupQuestion[], answers: Partial<Record<SetupQuestion['id'], SetupAnswer>>): void {
  const open = questions.filter((question) => {
    const answer = answers[question.id];
    return !answer || !ACCEPTED_ANSWERS[question.id].includes(answer);
  });

  if (open.length > 0) {
    throw new BackendRefusal(409, 'setup_question', 'Answer the question before setup changes anything.', {
      questions: open,
    });
  }
}

/** Random bytes as base64url: the backend key and the admin key. */
function randomKey(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(BACKEND_KEY_BYTES)));
}

/**
 * Step 2: the `game_backends` row, with the backend's public address (D10). A new backend, a takeover, or a lost
 * key secret gets a new backend key; otherwise only an address that changed is written.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param survey - The survey.
 * @param context - The Remix load context.
 * @returns The new backend key to store in Supabase, or `null` when the stored one is kept.
 */
async function saveBackendRecord(
  backend: BackendRequest,
  input: SetupInput,
  survey: SetupSurvey,
  context: unknown,
): Promise<string | null> {
  const store = getGameBackendStore(context);
  const supabaseUrl = supabaseUrlOf(input.supabaseRef);
  const keepsKey = survey.record?.userId === backend.user.id && !survey.missingSecrets.includes('CODEWRX_BACKEND_KEY');

  if (keepsKey) {
    const addressChanged =
      survey.record?.supabaseUrl !== supabaseUrl || survey.record?.publishableKey !== survey.publishableKey;

    if (addressChanged) {
      await store.setAddress(input.supabaseRef, supabaseUrl, survey.publishableKey);
    }

    return null;
  }

  const backendKey = randomKey();

  await store.save({
    projectRef: input.supabaseRef,
    userId: backend.user.id,
    keyHash: await hashBackendKey(backendKey),
    supabaseUrl,
    publishableKey: survey.publishableKey,
  });

  return backendKey;
}

/**
 * Steps 3 and 4: every kit SQL file but the schedule, the kit version, then the game row.
 * @param backend - The guarded request.
 * @param input - The checked input.
 */
async function installKitTables(backend: BackendRequest, input: SetupInput): Promise<void> {
  for (const file of kitTableFiles()) {
    await backend.api.runSql(input.supabaseRef, file.sql);
  }

  await backend.api.runSql(input.supabaseRef, kitInfoSql());
  await backend.api.runSql(input.supabaseRef, registerGameSql(input));
}

/**
 * Step 5: exposes the kit's schemas to PostgREST, keeping every schema the developer already exposes.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param survey - The survey.
 */
async function exposeKitSchemas(backend: BackendRequest, input: SetupInput, survey: SetupSurvey): Promise<void> {
  const missing = KIT_API_SCHEMAS.filter((schema) => !survey.apiSchemas.includes(schema));

  if (missing.length > 0) {
    await backend.api.setPostgrestSchemas(input.supabaseRef, [...survey.apiSchemas, ...missing]);
  }
}

/**
 * Step 6: the secret API key named `codewrx`, created when missing.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @returns The key's value.
 */
async function ensureSecretApiKey(backend: BackendRequest, input: SetupInput): Promise<string> {
  const keys = await backend.api.listApiKeys(input.supabaseRef, true);
  const existing = keys.find((key) => key.type === 'secret' && key.name === KIT_SECRET_KEY_NAME);

  if (existing?.apiKey) {
    return existing.apiKey;
  }

  return backend.api.createSecretApiKey(input.supabaseRef, KIT_SECRET_KEY_NAME);
}

/**
 * SQL that sets a Vault secret, creating it when missing. The value is sent, never logged.
 * @param name - The secret's name.
 * @param value - Its value.
 * @returns The statements.
 */
function upsertVaultSecretSql(name: string, value: string): string {
  const nameLiteral = sqlLiteral(name);
  const valueLiteral = sqlLiteral(value);

  return `select vault.update_secret(secret.id, ${valueLiteral}) from vault.secrets as secret where secret.name = ${nameLiteral};
select vault.create_secret(${valueLiteral}, ${nameLiteral})
 where not exists (select 1 from vault.secrets as secret where secret.name = ${nameLiteral});`;
}

/**
 * Step 7: the admin key from Vault, created when missing.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @returns The admin key.
 */
async function ensureAdminKey(backend: BackendRequest, input: SetupInput): Promise<string> {
  const [row] = await backend.api.runSql(
    input.supabaseRef,
    `select decrypted_secret from vault.decrypted_secrets where name = ${sqlLiteral(ADMIN_KEY_VAULT_NAME)}`,
  );

  if (typeof row?.decrypted_secret === 'string' && row.decrypted_secret.length > 0) {
    return row.decrypted_secret;
  }

  const adminKey = randomKey();
  await backend.api.runSql(input.supabaseRef, upsertVaultSecretSql(ADMIN_KEY_VAULT_NAME, adminKey));

  return adminKey;
}

/**
 * The public half of the pass key, as the function reads it: base64 SPKI DER.
 * @param context - The Remix load context.
 * @returns The key.
 * @throws NotConfiguredError when `GAME_BACKEND_PASS_PRIVATE_KEY` is missing.
 */
function passPublicKey(context: unknown): string {
  const publicKey = createPublicKey(loadPassPrivateKey(context));

  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

/**
 * Steps 8 to 10: the function's secrets, the function itself, and its address in Vault and `settings`.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param keys - The keys the function runs with; `backendKey` is `null` when the stored one is kept.
 * @param context - The Remix load context.
 */
async function installFunction(
  backend: BackendRequest,
  input: SetupInput,
  keys: { secretKey: string; adminKey: string; backendKey: string | null },
  context: unknown,
): Promise<void> {
  const secrets = [
    { name: 'CODEWRX_SECRET_KEY', value: keys.secretKey },
    { name: 'CODEWRX_ADMIN_KEY', value: keys.adminKey },
    { name: 'CODEWRX_PASS_PUBLIC_KEY', value: passPublicKey(context) },
    { name: 'CODEWRX_APP_URL', value: new URL(backend.appUrl).origin },
  ];

  if (keys.backendKey) {
    secrets.push({ name: 'CODEWRX_BACKEND_KEY', value: keys.backendKey });
  }

  await backend.api.setSecrets(input.supabaseRef, secrets);
  await backend.api.deployFunction(input.supabaseRef, KIT_FUNCTION_SLUG, [...KIT_FUNCTION_FILES], 'index.ts');

  const functionUrl = functionUrlOf(input.supabaseRef);

  await backend.api.runSql(
    input.supabaseRef,
    `${upsertVaultSecretSql(FUNCTION_URL_VAULT_NAME, functionUrl)}
insert into codewrx_private.settings (name, value) values ('function_url', to_jsonb(${sqlLiteral(functionUrl)}::text))
on conflict (name) do update set value = excluded.value;`,
  );
}

/**
 * Step 11: the access-token hook, only when none is set or the developer chose to replace another one.
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param survey - The survey.
 * @param answer - The answer to `other_access_token_hook`, if it was asked.
 */
async function installAccessTokenHook(
  backend: BackendRequest,
  input: SetupInput,
  survey: SetupSurvey,
  answer: SetupAnswer | undefined,
): Promise<void> {
  if (otherAccessTokenHook(survey.authConfig) && answer !== 'replace') {
    return;
  }

  await backend.api.updateAuthConfig(input.supabaseRef, {
    hook_custom_access_token_enabled: true,
    hook_custom_access_token_uri: KIT_ACCESS_TOKEN_HOOK_URI,
  });
}

/**
 * Step 13: asks the function for a pass once now. A failure is logged and left to the cron job. An App Builder on
 * this computer cannot be asked, so it stores the pass itself (`local-pass.ts`).
 * @param backend - The guarded request.
 * @param input - The checked input.
 * @param adminKey - The admin key.
 */
async function refreshPassNow(backend: BackendRequest, input: SetupInput, adminKey: string): Promise<void> {
  try {
    const response = await fetch(`${functionUrlOf(input.supabaseRef)}/pass/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ADMIN_KEY_HEADER]: adminKey },
      body: '{}',
    });

    logger.info(`POST /pass/refresh → ${response.status} (project ${backend.project.id})`);
  } catch {
    logger.warn(`POST /pass/refresh → unreachable (project ${backend.project.id}); the cron job tries again`);
  }
}

/**
 * Applies every step in order; each step is idempotent, so a failure part way is completed by running it again.
 * A question of the fresh plan without an answer stops before any change with 409 `{ reason: 'setup_question' }`.
 * @param backend - The guarded request (mode `change`).
 * @param rawInput - The body's `supabaseRef`, `gameId`, `gameName` and `answers`.
 * @param context - The Remix load context.
 * @returns The live status after setup.
 */
export async function applySetup(
  backend: BackendRequest,
  rawInput: Partial<SetupInput> & { answers?: Partial<Record<SetupQuestion['id'], SetupAnswer>> },
  context: unknown,
): Promise<BackendStatus> {
  const input = validateInput(rawInput);
  const answers = rawInput.answers ?? {};
  const survey = await surveySupabase(backend, input, context);

  requireAnswers(questionsOf(backend, input, survey), answers);

  const backendKey = await saveBackendRecord(backend, input, survey, context);

  await installKitTables(backend, input);
  await exposeKitSchemas(backend, input, survey);

  const secretKey = await ensureSecretApiKey(backend, input);
  const adminKey = await ensureAdminKey(backend, input);

  await installFunction(backend, input, { secretKey, adminKey, backendKey }, context);
  await installAccessTokenHook(backend, input, survey, answers.other_access_token_hook);
  await backend.api.runSql(input.supabaseRef, scheduleSql());
  await refreshPassNow(backend, input, adminKey);
  await deliverLocalPass(backend, input.supabaseRef, context);

  const project = await getProjectStore(context).update(backend.project.id, { gameBackendRef: input.supabaseRef });

  logger.info(`Setup finished for project ${backend.project.id}`);

  return readBackendStatus({ ...backend, project }, context, { gameId: input.gameId });
}
