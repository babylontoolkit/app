/**
 * The one Supabase Management API client of the App Builder (supabase-game-backend D32).
 *
 * Calls `https://api.supabase.com/v1/…` with plain `fetch` and the developer's own access from the session
 * cookie. Three rules hold for every call:
 * - **It logs method, path and status only** — never a body, SQL text, token, key or secret.
 * - **It refuses the platform's own Supabase project before any request** (`PlatformProjectError`), so no game
 *   code or setup step can ever reach codewrx's database (SPEC §4.15).
 * - **Every non-2xx answer becomes a `ManagementApiError`** carrying the status and path, never the body.
 */
import { isPlatformBackend } from '~/lib/.server/game-backend/separation';
import { ManagementApiError, PlatformProjectError, type ManagementApiFailure } from '~/lib/.server/game-backend/errors';
import type { SupabaseAccess } from '~/lib/.server/game-backend/supabase-access';
import { createScopedLogger } from '~/utils/logger';

export { ManagementApiError } from '~/lib/.server/game-backend/errors';

const logger = createScopedLogger('game-backend.management');

/** Supabase's Management API origin; every path below starts with `/v1`. */
export const MANAGEMENT_API_ORIGIN = 'https://api.supabase.com';

/** The longest `accountLabel` kept, in characters. */
const ACCOUNT_LABEL_MAX_LENGTH = 80;

/** The label shown when the access can see no organisation at all. */
const FALLBACK_ACCOUNT_LABEL = 'Supabase account';

/** The project statuses the panel understands; anything else reads as `'UNKNOWN'`. */
const KNOWN_PROJECT_STATUSES = ['ACTIVE_HEALTHY', 'INACTIVE', 'COMING_UP', 'PAUSING', 'RESTORING'] as const;

/** The organisation plans the panel understands; anything else reads as `'unknown'`. */
const KNOWN_ORGANIZATION_PLANS = ['free', 'pro', 'team', 'enterprise'] as const;

/** The auth settings the kit reads or changes, with Supabase's own field names. */
const AUTH_CONFIG_FIELDS = [
  'site_url',
  'uri_allow_list',
  'external_discord_enabled',
  'external_discord_client_id',
  'hook_custom_access_token_enabled',
  'hook_custom_access_token_uri',
] as const;

/** One Supabase project as the panel lists it. */
export interface SupabaseProjectSummary {
  ref: string;
  name: string;
  region: string;
  organizationId: string;

  /** Any status Supabase adds later reads as `'UNKNOWN'`. */
  status: 'ACTIVE_HEALTHY' | 'INACTIVE' | 'COMING_UP' | 'PAUSING' | 'RESTORING' | 'UNKNOWN';
}

/** The auth settings the kit reads or changes, with Supabase's own field names. */
export interface AuthConfigSubset {
  site_url: string;
  uri_allow_list: string;
  external_discord_enabled: boolean;
  external_discord_client_id: string;
  hook_custom_access_token_enabled: boolean;
  hook_custom_access_token_uri: string;
}

/** A Supabase organisation's plan; anything Supabase adds later reads as `'unknown'`. */
export type SupabaseOrganizationPlan = 'free' | 'pro' | 'team' | 'enterprise' | 'unknown';

/** One API key of a project. `apiKey` is `null` unless the keys were listed with `reveal`. */
export interface SupabaseApiKey {
  name: string;
  type: 'publishable' | 'secret' | 'legacy';
  apiKey: string | null;
}

/** A project as `GET /v1/projects` answers it (only the fields read here). */
interface RawProject {
  id?: string;
  ref?: string;
  name?: string;
  region?: string;
  organization_id?: string;
  status?: string;
}

/** An API key as `GET /v1/projects/{ref}/api-keys` answers it. */
interface RawApiKey {
  name?: string;
  type?: string | null;
  api_key?: string | null;
}

/** What one request sends: a JSON body, a multipart form, or nothing. */
type RequestBody = { json: unknown } | { form: FormData } | null;

/**
 * Joins organisation names into the label the panel shows for a connected account.
 * @param organizations - The organisations the access can see.
 * @returns The names joined with ", " and cut to 80 characters, or a generic label when there are none.
 */
export function accountLabelFromOrganizations(organizations: { name: string }[]): string {
  const joined = organizations
    .map((organization) => organization.name.trim())
    .filter((name) => name.length > 0)
    .join(', ');

  if (joined.length === 0) {
    return FALLBACK_ACCOUNT_LABEL;
  }

  return joined.length > ACCOUNT_LABEL_MAX_LENGTH ? `${joined.slice(0, ACCOUNT_LABEL_MAX_LENGTH - 1)}…` : joined;
}

/**
 * Reads Supabase's cause from a non-2xx status.
 * @param status - The HTTP status.
 * @param bodyText - The answer's text, read only to recognise a paused project; never logged or kept.
 * @returns The failure reason.
 */
function failureFromStatus(status: number, bodyText: string): ManagementApiFailure {
  switch (status) {
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 429:
      return 'rate_limited';
    case 400:
      return /paused/i.test(bodyText) ? 'paused' : 'failed';
    default:
      return 'failed';
  }
}

/**
 * Maps a raw project to the panel's summary.
 * @param project - The project as Supabase answers it.
 * @returns The summary; an unknown status reads as `'UNKNOWN'`.
 */
function toProjectSummary(project: RawProject): SupabaseProjectSummary {
  const status = KNOWN_PROJECT_STATUSES.find((known) => known === project.status) ?? 'UNKNOWN';

  return {
    ref: project.ref ?? project.id ?? '',
    name: project.name ?? '',
    region: project.region ?? '',
    organizationId: project.organization_id ?? '',
    status,
  };
}

/**
 * Maps a raw API key to the panel's shape.
 * @param key - The key as Supabase answers it.
 * @returns The key; a key without a known type (the anon / service_role pair) reads as `'legacy'`.
 */
function toApiKey(key: RawApiKey): SupabaseApiKey {
  const type = key.type === 'publishable' || key.type === 'secret' ? key.type : 'legacy';

  return { name: key.name ?? '', type, apiKey: typeof key.api_key === 'string' ? key.api_key : null };
}

/** Typed Management API (D32). Every method refuses the platform's own ref with `PlatformProjectError` before any call. */
export class ManagementApi {
  /**
   * @param _access - The developer's Supabase access from the session cookie.
   * @param _context - The Remix load context (used to recognise the platform's own project).
   * @param _fetcher - The `fetch` to use; tests pass the fake Management API.
   */
  constructor(
    private readonly _access: SupabaseAccess,
    private readonly _context: unknown,
    private readonly _fetcher: typeof fetch = fetch,
  ) {}

  /**
   * Lists every project the access can see.
   * @returns The projects, including the platform's own if the access could see it (callers filter it out).
   */
  async listProjects(): Promise<SupabaseProjectSummary[]> {
    const projects = await this._request<RawProject[]>('GET', '/v1/projects');

    return projects.map(toProjectSummary);
  }

  /**
   * `GET /v1/organizations`; their names, joined with ", " and cut to 80 characters, make `accountLabel`.
   * @returns The organisations' ids and names.
   */
  async listOrganizations(): Promise<{ id: string; name: string }[]> {
    const organizations = await this._request<{ id?: string; slug?: string; name?: string }[]>(
      'GET',
      '/v1/organizations',
    );

    return organizations.map((organization) => ({
      id: organization.id ?? organization.slug ?? '',
      name: organization.name ?? '',
    }));
  }

  /**
   * `GET /v1/organizations/{id}` → its `plan`; anything else reads as `'unknown'`.
   * @param organizationId - The organisation id (or slug).
   * @returns The plan.
   */
  async getOrganizationPlan(organizationId: string): Promise<SupabaseOrganizationPlan> {
    const organization = await this._request<{ plan?: string }>(
      'GET',
      `/v1/organizations/${encodeURIComponent(organizationId)}`,
    );

    return KNOWN_ORGANIZATION_PLANS.find((plan) => plan === organization.plan) ?? 'unknown';
  }

  /**
   * Reads one project.
   * @param projectRef - The project ref.
   * @returns The project summary.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async getProject(projectRef: string): Promise<SupabaseProjectSummary> {
    const project = await this._request<RawProject>('GET', this._projectPath(projectRef, ''));

    return toProjectSummary(project);
  }

  /**
   * Runs SQL in the project's database. The SQL is sent, never logged.
   * @param projectRef - The project ref.
   * @param query - The SQL text.
   * @returns The rows of the last statement.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async runSql(projectRef: string, query: string): Promise<Record<string, unknown>[]> {
    const rows = await this._request<Record<string, unknown>[] | null>(
      'POST',
      this._projectPath(projectRef, '/database/query'),
      { json: { query } },
    );

    return Array.isArray(rows) ? rows : [];
  }

  /**
   * Reads the auth settings the kit uses.
   * @param projectRef - The project ref.
   * @returns The subset of the auth config.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async getAuthConfig(projectRef: string): Promise<AuthConfigSubset> {
    const config = await this._request<Record<string, unknown>>('GET', this._projectPath(projectRef, '/config/auth'));
    const subset: Record<string, unknown> = {};

    for (const field of AUTH_CONFIG_FIELDS) {
      subset[field] = config[field];
    }

    return subset as unknown as AuthConfigSubset;
  }

  /**
   * Changes auth settings; only the fields given are sent.
   * @param projectRef - The project ref.
   * @param patch - The fields to change; `external_discord_secret` is write-only.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async updateAuthConfig(
    projectRef: string,
    patch: Partial<AuthConfigSubset> & { external_discord_secret?: string },
  ): Promise<void> {
    await this._request('PATCH', this._projectPath(projectRef, '/config/auth'), { json: patch });
  }

  /**
   * Lists the names of the project's Edge Function secrets (never their values).
   * @param projectRef - The project ref.
   * @returns The secret names.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async listSecretNames(projectRef: string): Promise<string[]> {
    const secrets = await this._request<{ name?: string }[]>('GET', this._projectPath(projectRef, '/secrets'));

    return secrets.map((secret) => secret.name ?? '').filter((name) => name.length > 0);
  }

  /**
   * Creates or replaces Edge Function secrets.
   * @param projectRef - The project ref.
   * @param secrets - The secrets to set.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async setSecrets(projectRef: string, secrets: { name: string; value: string }[]): Promise<void> {
    await this._request('POST', this._projectPath(projectRef, '/secrets'), { json: secrets });
  }

  /**
   * Lists the project's Edge Functions.
   * @param projectRef - The project ref.
   * @returns Each function's slug, version and status.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async listFunctions(projectRef: string): Promise<{ slug: string; version: number; status: string }[]> {
    const functions = await this._request<{ slug?: string; version?: number; status?: string }[]>(
      'GET',
      this._projectPath(projectRef, '/functions'),
    );

    return functions.map((edgeFunction) => ({
      slug: edgeFunction.slug ?? '',
      version: edgeFunction.version ?? 0,
      status: edgeFunction.status ?? '',
    }));
  }

  /**
   * Deploys an Edge Function from source files (multipart: one `metadata` part, one `file` part per file).
   * @param projectRef - The project ref.
   * @param slug - The function's slug and name.
   * @param files - The source files; each `name` is its path inside the function.
   * @param entrypoint - The entrypoint path, e.g. `index.ts`.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async deployFunction(
    projectRef: string,
    slug: string,
    files: { name: string; content: string }[],
    entrypoint: string,
  ): Promise<void> {
    const form = new FormData();

    form.append('metadata', JSON.stringify({ entrypoint_path: entrypoint, name: slug, verify_jwt: false }));

    for (const file of files) {
      form.append('file', new Blob([file.content], { type: 'application/typescript' }), file.name);
    }

    await this._request('POST', this._projectPath(projectRef, `/functions/deploy?slug=${encodeURIComponent(slug)}`), {
      form,
    });
  }

  /**
   * Lists the project's API keys.
   * @param projectRef - The project ref.
   * @param reveal - Whether Supabase should include the full key values.
   * @returns The keys; `apiKey` is `null` when not revealed.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async listApiKeys(projectRef: string, reveal: boolean): Promise<SupabaseApiKey[]> {
    const keys = await this._request<RawApiKey[]>('GET', this._projectPath(projectRef, `/api-keys?reveal=${reveal}`));

    return keys.map(toApiKey);
  }

  /**
   * Creates a secret API key and returns its value (asked for with `reveal=true`, or Supabase masks it).
   * @param projectRef - The project ref.
   * @param name - The key's name.
   * @returns The new key's value.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   * @throws {ManagementApiError} When Supabase returns no key value.
   */
  async createSecretApiKey(projectRef: string, name: string): Promise<string> {
    const path = this._projectPath(projectRef, '/api-keys?reveal=true');
    const key = await this._request<RawApiKey>('POST', path, { json: { type: 'secret', name } });

    if (typeof key.api_key !== 'string' || key.api_key.length === 0) {
      throw new ManagementApiError(200, path, 'failed', 'POST');
    }

    return key.api_key;
  }

  /**
   * Reads the schemas PostgREST exposes.
   * @param projectRef - The project ref.
   * @returns The schema names.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async getPostgrestSchemas(projectRef: string): Promise<string[]> {
    const config = await this._request<{ db_schema?: string }>('GET', this._projectPath(projectRef, '/postgrest'));

    return (config.db_schema ?? '')
      .split(',')
      .map((schema) => schema.trim())
      .filter((schema) => schema.length > 0);
  }

  /**
   * Sets the schemas PostgREST exposes.
   * @param projectRef - The project ref.
   * @param schemas - The schema names, in order.
   * @throws {PlatformProjectError} When the ref is the platform's own project.
   */
  async setPostgrestSchemas(projectRef: string, schemas: string[]): Promise<void> {
    await this._request('PATCH', this._projectPath(projectRef, '/postgrest'), {
      json: { db_schema: schemas.join(',') },
    });
  }

  /**
   * Builds a project path after refusing the platform's own project.
   * @param projectRef - The project ref the caller named.
   * @param suffix - The path after `/v1/projects/{ref}`.
   * @returns The full path.
   * @throws {PlatformProjectError} When the ref is the platform's own project — before any request.
   */
  private _projectPath(projectRef: string, suffix: string): string {
    if (isPlatformBackend(projectRef, this._context)) {
      logger.error('Refused a Management API call naming the platform Supabase project (§4.15).');
      throw new PlatformProjectError();
    }

    return `/v1/projects/${encodeURIComponent(projectRef)}${suffix}`;
  }

  /**
   * Sends one request and reads its JSON answer. Logs `method path → status` only.
   * @param method - The HTTP method.
   * @param path - The path from `/v1`.
   * @param body - What to send, if anything.
   * @returns The decoded JSON (or `undefined` for an empty answer).
   * @throws {ManagementApiError} For a non-2xx answer, or `failed` with status 0 when Supabase is unreachable.
   */
  private async _request<T>(method: string, path: string, body: RequestBody = null): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this._access.accessToken}` };
    let requestBody: string | FormData | undefined;

    if (body && 'json' in body) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(body.json);
    } else if (body) {
      requestBody = body.form;
    }

    let response: Response;

    try {
      response = await this._fetcher(`${MANAGEMENT_API_ORIGIN}${path}`, { method, headers, body: requestBody });
    } catch {
      logger.warn(`${method} ${path} → unreachable`);
      throw new ManagementApiError(0, path, 'failed', method);
    }

    logger.info(`${method} ${path} → ${response.status}`);

    const text = await response.text();

    if (!response.ok) {
      throw new ManagementApiError(response.status, path, failureFromStatus(response.status, text), method);
    }

    if (text.length === 0) {
      return undefined as T;
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ManagementApiError(response.status, path, 'failed', method);
    }
  }
}
