/**
 * The shop's products, kept in two places at once (D49): the developer's Xsolla catalog and the kit's database.
 *
 * - `POST /admin/products/save` creates or changes a product (`{ gameId, create, product }`) or deletes one
 *   (`{ gameId, deleteProductId }`). It checks the change in the database first, writes Xsolla, then writes the
 *   database; when the database write fails it undoes the Xsolla change, and when the undo fails too it marks the
 *   product `out_of_step` with the reason, which the panel shows with **Fix**. A product that was really sold can
 *   only be taken off sale, never deleted (`product_sold`).
 * - `POST /admin/products/reconcile` reads Xsolla's catalog and lists the differences; with `productId` it writes
 *   that product to Xsolla again (**Fix**), with `importFromXsolla` it brings in products made in Xsolla.
 *
 * A product's Xsolla SKU (and a subscription plan's external id) is its product id. Items, bundles, virtual
 * currency and currency packs live in the Store catalog (`project_id:api_key`); subscription plans in the merchant
 * API (`merchant_id:<company-wide key>`). The keys come from Vault for each request and are never logged or
 * answered. The helpers the other admin routes share (`readXsollaKeys`, `refusalWhenOffline`, `callKitService`,
 * `refuseKitCode`, `refuseXsollaFailure`) live here too.
 */
import { answerOk, HTTP_STATUS, readJsonObject, refuse, statusForDatabaseCode, type RouteAnswer } from './answers';
import type { FunctionEnvironment } from './environment';
import { callRpc, type RpcResult } from './postgrest';
import { XSOLLA_REQUEST_TIMEOUT_MS, xsollaErrorMessageOf } from './xsolla-gateway';
import { recordPaymentEvent } from './xsolla-messages';

/** The Store catalog lives at `<root>/<project id>/admin/items/<kind path>`. */
export const XSOLLA_STORE_CATALOG_ROOT = 'https://store.xsolla.com/api/v2/project';

/** Subscription plans live at `<root>/<project id>/subscriptions/plans`. */
export const XSOLLA_MERCHANT_PROJECTS_ROOT = 'https://api.xsolla.com/merchant/v2/projects';

/** The language every name and description is written in. */
const CATALOG_LANGUAGE = 'en';

/** How many catalog entries one list request asks for. */
const CATALOG_PAGE_SIZE = 50;

/** The most list pages read of one kind (so a broken paging answer cannot loop forever). */
const MAXIMUM_CATALOG_PAGES = 40;

/** HTTP 409, a caller's change that clashes with what is stored. */
const HTTP_CONFLICT = 409;

/** HTTP 502, when Xsolla refused or could not be reached. */
const HTTP_BAD_GATEWAY = 502;

/** The Xsolla statuses that mean the API key was refused. */
const KEY_REFUSED_STATUSES = new Set<number>([HTTP_STATUS.unauthorized, HTTP_STATUS.forbidden]);

/** The status of each refusal the admin routes answer, beyond the database's own. */
const ADMIN_REFUSAL_STATUS: Record<string, number> = {
  product_exists: HTTP_CONFLICT,
  product_sold: HTTP_CONFLICT,
  product_in_use: HTTP_CONFLICT,
  kind_cannot_change: HTTP_CONFLICT,
  already_resolved: HTTP_CONFLICT,
  checks_failed: HTTP_CONFLICT,
  shop_not_configured: HTTP_CONFLICT,
  player_unknown: HTTP_STATUS.notFound,
  product_unknown: HTTP_STATUS.notFound,
  content_unknown: HTTP_STATUS.badRequest,
};

/** The database refusals passed on as they are when a write failed but Xsolla was put back. */
const DATABASE_REFUSALS_PASSED_ON = new Set([
  'product_sold',
  'product_in_use',
  'kind_cannot_change',
  'content_unknown',
]);

/** A game id, as the kit requires it. */
const GAME_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The longest game id. */
const MAXIMUM_GAME_ID_LENGTH = 64;

/** A product id, as the kit requires it; Xsolla takes it as the SKU. */
const PRODUCT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** The kinds of product (D49). */
export type ProductKind = 'item' | 'bundle' | 'currency' | 'currency_pack' | 'subscription';

/** Every product kind. */
const PRODUCT_KINDS: readonly ProductKind[] = ['item', 'bundle', 'currency', 'currency_pack', 'subscription'];

/** How often a subscription renews. */
type SubscriptionPeriod = '1 month' | '3 months' | '1 year';

/** Each subscription period as Xsolla's plan charge period, in months. */
const PERIOD_MONTHS: Record<SubscriptionPeriod, number> = { '1 month': 1, '3 months': 3, '1 year': 12 };

/** The Store catalog path of each kind that lives there. */
const STORE_KIND_PATHS: Record<Exclude<ProductKind, 'subscription'>, string> = {
  item: 'virtual_items',
  bundle: 'bundle',
  currency: 'virtual_currency',
  currency_pack: 'virtual_currency/package',
};

/** The kinds read from Xsolla in import order: what bundles and packs hold comes first. */
const IMPORT_ORDER: readonly ProductKind[] = ['item', 'currency', 'subscription', 'bundle', 'currency_pack'];

/** One price of a product. */
export interface ProductPrice {
  /** ISO 4217, e.g. `USD`. */
  currency: string;
  amount: number;
}

/** One product a bundle or pack holds, and how many. */
export interface ProductContent {
  productId: string;
  quantity: number;
}

/** A product as the panel sends it and the database keeps it. */
export interface ProductRecord {
  productId: string;
  kind: ProductKind;
  name: string;
  description: string;

  /** The public address of its picture (uploaded by the App Builder), or `null`. */
  pictureUrl: string | null;

  /** How many one purchase grants. */
  quantity: number;

  /** A subscription's period; `null` for every other kind. */
  period: SubscriptionPeriod | null;
  prices: ProductPrice[];
  contents: ProductContent[];
  isForSale: boolean;
}

/** A product as `codewrx_private.admin_product` answers it. */
export interface StoredProduct extends ProductRecord {
  xsollaSku: string | null;
  xsollaPlanId: string | null;
  syncState: 'in_step' | 'out_of_step';
  syncReason: string | null;
  everSold: boolean;
  updatedAt: string | null;
}

/** A game's Xsolla keys, as `codewrx_private.xsolla_keys` answers them. Secrets: never logged, never answered. */
export interface XsollaKeys {
  projectId: string | null;
  merchantId: string | null;
  apiKey: string | null;
  companyApiKey: string | null;
  webhookSecret: string | null;
}

/** One catalog entry, in Xsolla's terms: its SKU (a plan's external id) and what it holds by SKU. */
export interface CatalogEntry {
  sku: string;
  kind: ProductKind;
  name: string;
  description: string;
  pictureUrl: string | null;
  period: SubscriptionPeriod | null;
  prices: ProductPrice[];
  contents: { sku: string; quantity: number }[];
  isForSale: boolean;
}

/** What a catalog call answered. */
export type CatalogResult<T> =
  | { outcome: 'ok'; value: T }
  | {
      outcome: 'failed';

      /** Xsolla's own short message, or the catalog's. Never Xsolla's raw body. */
      message: string;

      /** Xsolla's HTTP status, or `null` when it did not answer. */
      status: number | null;
    };

/** One difference between the database and Xsolla. */
export interface CatalogDifference {
  productId: string;

  /** `missing_in_xsolla`, `only_in_xsolla`, `out_of_step`, `name_differs`, `prices_differ` or `sale_differs`. */
  difference: string;
}

/** An Xsolla answer that was read. */
interface CatalogResponse {
  status: number;
  body: unknown;
}

/** A JSON object as sent to or read from Xsolla. */
type JsonObject = Record<string, unknown>;

/** Failure messages of the catalog itself. */
const UNREACHABLE_MESSAGE = 'Xsolla could not be reached.';
const TIMEOUT_MESSAGE = 'Xsolla did not answer in time.';

/** Edits a game's Xsolla catalog with its keys. */
export class XsollaCatalog {
  /** The game's keys (project id and API key at least). */
  readonly #keys: XsollaKeys;

  /** How the catalog reaches Xsolla: `globalThis.fetch`, or a fake in tests. */
  readonly #fetchFunction: typeof fetch;

  /**
   * @param keys - The game's keys.
   * @param fetchFunction - The fetch every call goes through.
   */
  constructor(keys: XsollaKeys, fetchFunction: typeof fetch) {
    this.#keys = keys;
    this.#fetchFunction = fetchFunction;
  }

  /** Whether subscription plans can be reached: they need the merchant id. */
  get canReachPlans(): boolean {
    return Boolean(this.#keys.merchantId);
  }

  /**
   * Creates or changes one catalog entry. A change to an entry Xsolla does not have creates it, and a create of
   * one it already has changes it, so the call also puts a product back after a failure (**Fix**, undo).
   *
   * @param entry - The entry.
   * @param isNew - `true` when the product is being created.
   * @returns `ok`, or the failure. Never throws.
   */
  async writeEntry(entry: CatalogEntry, isNew: boolean): Promise<CatalogResult<null>> {
    return entry.kind === 'subscription' ? this.#writePlan(entry) : this.#writeStoreEntry(entry, isNew);
  }

  /**
   * Deletes one catalog entry. An entry Xsolla does not have counts as deleted.
   *
   * @param entry - The entry.
   * @returns `ok`, or the failure. Never throws.
   */
  async removeEntry(entry: CatalogEntry): Promise<CatalogResult<null>> {
    if (entry.kind === 'subscription') {
      const planId = await this.#findPlanId(entry.sku);

      if (planId.outcome === 'failed' || planId.value === null) {
        return planId.outcome === 'failed' ? planId : { outcome: 'ok', value: null };
      }

      return this.#expect(await this.#send('DELETE', this.#plansUrl(planId.value), this.#planAuthorization()), [
        HTTP_STATUS.notFound,
      ]);
    }

    const url = this.#storeUrl(entry.kind, entry.sku);

    return this.#expect(await this.#send('DELETE', url, this.#storeAuthorization()), [HTTP_STATUS.notFound]);
  }

  /**
   * Reads the whole catalog: every Store kind, and the subscription plans when the merchant id is known.
   *
   * @returns Every entry, or the first failure. Never throws.
   */
  async readCatalog(): Promise<CatalogResult<CatalogEntry[]>> {
    const entries: CatalogEntry[] = [];

    for (const kind of Object.keys(STORE_KIND_PATHS) as Exclude<ProductKind, 'subscription'>[]) {
      const page = await this.#readStoreKind(kind);

      if (page.outcome === 'failed') {
        return page;
      }

      entries.push(...page.value);
    }

    if (this.canReachPlans) {
      const plans = await this.#readPlans(null);

      if (plans.outcome === 'failed') {
        return plans;
      }

      entries.push(...plans.value.map(entryOfPlan).filter((entry): entry is CatalogEntry => entry !== null));
    }

    return { outcome: 'ok', value: entries };
  }

  /**
   * Creates or changes a Store entry: `POST` for a new one, `PUT …/sku/<sku>` for a change, each falling back to
   * the other when Xsolla says the entry is (not) there.
   *
   * @param entry - The entry.
   * @param isNew - Whether it is being created.
   * @returns The result.
   */
  async #writeStoreEntry(entry: CatalogEntry, isNew: boolean): Promise<CatalogResult<null>> {
    const kind = entry.kind as Exclude<ProductKind, 'subscription'>;
    const body = storeBodyOf(entry);
    const authorization = this.#storeAuthorization();
    const create = (): Promise<CatalogResponse | CatalogResult<null>> =>
      this.#send('POST', this.#storeUrl(kind, null), authorization, body);
    const change = (): Promise<CatalogResponse | CatalogResult<null>> =>
      this.#send('PUT', this.#storeUrl(kind, entry.sku), authorization, body);
    const first = await (isNew ? create() : change());
    const fallbackStatus = isNew ? HTTP_CONFLICT : HTTP_STATUS.notFound;

    if (isCatalogResponse(first) && first.status === fallbackStatus) {
      return this.#expect(await (isNew ? change() : create()), []);
    }

    return this.#expect(first, []);
  }

  /**
   * Creates or changes a subscription plan, found by its external id.
   *
   * @param entry - The plan's entry.
   * @returns The result.
   */
  async #writePlan(entry: CatalogEntry): Promise<CatalogResult<null>> {
    const planId = await this.#findPlanId(entry.sku);

    if (planId.outcome === 'failed') {
      return planId;
    }

    const body = planBodyOf(entry);
    const authorization = this.#planAuthorization();

    if (planId.value === null) {
      return this.#expect(await this.#send('POST', this.#plansUrl(null), authorization, body), []);
    }

    return this.#expect(await this.#send('PUT', this.#plansUrl(planId.value), authorization, body), []);
  }

  /**
   * Finds a plan's numeric id by its external id.
   *
   * @param externalId - The plan's external id (the product id).
   * @returns The id, `null` when there is no such plan, or the failure.
   */
  async #findPlanId(externalId: string): Promise<CatalogResult<string | null>> {
    const plans = await this.#readPlans(externalId);

    if (plans.outcome === 'failed') {
      return plans;
    }

    const plan = plans.value.find((candidate) => textOf(candidate.external_id) === externalId);
    const planId = plan ? textOf(plan.plan_id ?? plan.id) : '';

    return { outcome: 'ok', value: planId === '' ? null : planId };
  }

  /**
   * Reads every plan, or the plans with one external id.
   *
   * @param externalId - The external id to filter by, or `null` for all.
   * @returns The plans as Xsolla answered them.
   */
  async #readPlans(externalId: string | null): Promise<CatalogResult<JsonObject[]>> {
    const plans: JsonObject[] = [];

    for (let page = 0; page < MAXIMUM_CATALOG_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(CATALOG_PAGE_SIZE), offset: String(page * CATALOG_PAGE_SIZE) });

      if (externalId !== null) {
        query.set('external_id', externalId);
      }

      const answer = await this.#send('GET', `${this.#plansUrl(null)}?${query}`, this.#planAuthorization());
      const checked = this.#expect(answer, []);

      if (checked.outcome === 'failed' || !isCatalogResponse(answer)) {
        return checked.outcome === 'failed' ? checked : { outcome: 'ok', value: plans };
      }

      const pagePlans = listOf(answer.body);
      plans.push(...pagePlans);

      if (pagePlans.length < CATALOG_PAGE_SIZE) {
        break;
      }
    }

    return { outcome: 'ok', value: plans };
  }

  /**
   * Reads every entry of one Store kind.
   *
   * @param kind - The kind.
   * @returns Its entries.
   */
  async #readStoreKind(kind: Exclude<ProductKind, 'subscription'>): Promise<CatalogResult<CatalogEntry[]>> {
    const entries: CatalogEntry[] = [];

    for (let page = 0; page < MAXIMUM_CATALOG_PAGES; page++) {
      const query = `limit=${CATALOG_PAGE_SIZE}&offset=${page * CATALOG_PAGE_SIZE}`;
      const answer = await this.#send('GET', `${this.#storeUrl(kind, null)}?${query}`, this.#storeAuthorization());
      const checked = this.#expect(answer, []);

      if (checked.outcome === 'failed' || !isCatalogResponse(answer)) {
        return checked.outcome === 'failed' ? checked : { outcome: 'ok', value: entries };
      }

      const items = listOf(answer.body);
      entries.push(...items.map((item) => entryOfStoreItem(item, kind)).filter((entry) => entry.sku !== ''));

      if (items.length < CATALOG_PAGE_SIZE) {
        break;
      }
    }

    return { outcome: 'ok', value: entries };
  }

  /**
   * A Store catalog address.
   *
   * @param kind - The kind.
   * @param sku - The entry's SKU, or `null` for the kind's list.
   * @returns The address.
   */
  #storeUrl(kind: Exclude<ProductKind, 'subscription'>, sku: string | null): string {
    const projectPath = encodeURIComponent(this.#keys.projectId ?? '');
    const listUrl = `${XSOLLA_STORE_CATALOG_ROOT}/${projectPath}/admin/items/${STORE_KIND_PATHS[kind]}`;

    return sku === null ? listUrl : `${listUrl}/sku/${encodeURIComponent(sku)}`;
  }

  /**
   * A subscription plans address.
   *
   * @param planId - A plan's numeric id, or `null` for the list.
   * @returns The address.
   */
  #plansUrl(planId: string | null): string {
    const listUrl = `${XSOLLA_MERCHANT_PROJECTS_ROOT}/${encodeURIComponent(this.#keys.projectId ?? '')}/subscriptions/plans`;

    return planId === null ? listUrl : `${listUrl}/${encodeURIComponent(planId)}`;
  }

  /** The Store's `Authorization`: the project-limited key. */
  #storeAuthorization(): string {
    return basicAuthorizationOf(this.#keys.projectId ?? '', this.#keys.apiKey ?? '');
  }

  /** The merchant API's `Authorization`: the company-wide key, else the project key. */
  #planAuthorization(): string {
    return basicAuthorizationOf(this.#keys.merchantId ?? '', this.#keys.companyApiKey ?? this.#keys.apiKey ?? '');
  }

  /**
   * Sends one request to Xsolla.
   *
   * @param method - The HTTP method.
   * @param url - The address.
   * @param authorization - The `Authorization` header.
   * @param body - The JSON body, if any.
   * @returns The status and parsed body, or a failure when Xsolla could not be reached.
   */
  async #send(
    method: string,
    url: string,
    authorization: string,
    body?: JsonObject,
  ): Promise<CatalogResponse | CatalogResult<null>> {
    try {
      const response = await this.#fetchFunction(url, {
        method,
        headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(XSOLLA_REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();

      if (!response.ok) {
        return { outcome: 'failed', message: xsollaErrorMessageOf(text, response.status), status: response.status };
      }

      return { status: response.status, body: parseJson(text) };
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

      return { outcome: 'failed', message: timedOut ? TIMEOUT_MESSAGE : UNREACHABLE_MESSAGE, status: null };
    }
  }

  /**
   * Reads a sent request as a result: a success, or a failure unless its status is one the caller accepts.
   *
   * @param answer - What `#send` returned.
   * @param acceptedStatuses - Failure statuses that count as done (e.g. 404 on a delete).
   * @returns The result.
   */
  #expect(answer: CatalogResponse | CatalogResult<null>, acceptedStatuses: number[]): CatalogResult<null> {
    if (isCatalogResponse(answer)) {
      return { outcome: 'ok', value: null };
    }

    if (answer.outcome === 'failed' && answer.status !== null && acceptedStatuses.includes(answer.status)) {
      return { outcome: 'ok', value: null };
    }

    return answer;
  }
}

/**
 * Handles `POST /admin/products/save`: `{ gameId, create: boolean, product }` creates or changes a product in
 * Xsolla and the database together; `{ gameId, deleteProductId }` deletes one in both.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, product }` (the saved product) or `{ ok: true, deleted }`. Refusals: `invalid_request`,
 * `not_found`, `product_exists`, `kind_cannot_change`, `content_unknown`, `product_sold`, `product_in_use`,
 * `shop_not_configured`, `xsolla_key_refused`, `xsolla_refused` (with Xsolla's `message`), `xsolla_unavailable`,
 * `database_failed` (nothing changed: Xsolla was put back) and `out_of_step` (with `syncReason`: Xsolla changed,
 * the database did not, the product is marked for **Fix**).
 */
export async function saveProduct(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);

  if (!body || !gameId) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  if (body.deleteProductId !== undefined) {
    return typeof body.deleteProductId === 'string' && PRODUCT_ID_PATTERN.test(body.deleteProductId)
      ? deleteProductInBothPlaces(environment, gameId, body.deleteProductId)
      : refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const product = productRecordOf(body.product);

  if (!product || typeof body.create !== 'boolean') {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  return writeProductInBothPlaces(environment, gameId, product, body.create);
}

/**
 * Handles `POST /admin/products/reconcile` with `{ gameId, productId? , importFromXsolla? }`: compares Xsolla's
 * catalog with the database; `productId` writes that product to Xsolla again and marks it in step (or imports it
 * when only Xsolla has it), `importFromXsolla` brings in every product only Xsolla has. Listing alone is a read and
 * works with the backend offline (D58); fixing and importing need it online.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, imported: string[], fixed: string[], differences: CatalogDifference[] }` — the differences
 * left after any fix or import. Refusals: `invalid_request`, `not_found`, `backend_offline`, `shop_not_configured`,
 * `xsolla_key_refused`, `xsolla_refused`, `xsolla_unavailable`.
 */
export async function reconcileProducts(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);
  const fixProductId = body?.productId;
  const importAll = body?.importFromXsolla === true;

  if (
    !gameId ||
    (fixProductId !== undefined && !(typeof fixProductId === 'string' && PRODUCT_ID_PATTERN.test(fixProductId)))
  ) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  if (typeof fixProductId === 'string' || importAll) {
    const offline = await refusalWhenOffline(environment);

    if (offline) {
      return offline;
    }
  }

  const opened = await openCatalog(environment, gameId, false);

  if ('refusal' in opened) {
    return opened.refusal;
  }

  const { catalog } = opened;
  let state = await readBothPlaces(environment, gameId, catalog);

  if ('refusal' in state) {
    return state.refusal;
  }

  const imported: string[] = [];
  const fixed: string[] = [];

  if (typeof fixProductId === 'string') {
    const fixAnswer = await fixProduct(environment, gameId, catalog, state, fixProductId);

    if (fixAnswer.refusal) {
      return fixAnswer.refusal;
    }

    (fixAnswer.imported ? imported : fixed).push(fixProductId);
  }

  if (importAll) {
    imported.push(...(await importOnlyInXsolla(environment, gameId, state)));
  }

  if (imported.length > 0 || fixed.length > 0) {
    state = await readBothPlaces(environment, gameId, catalog);

    if ('refusal' in state) {
      return state.refusal;
    }
  }

  return answerOk({ imported, fixed, differences: differencesOf(state.stored, state.entries, catalog.canReachPlans) });
}

/**
 * Reads a game's Xsolla keys from Vault (for the function only).
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @returns The keys, or the database's code.
 */
export function readXsollaKeys(environment: FunctionEnvironment, gameId: string): Promise<RpcResult<XsollaKeys>> {
  return callKitService<XsollaKeys>(environment, 'xsolla_keys', { game_id: gameId });
}

/**
 * The refusal a change route answers while the backend is offline (D58), or `null` when it is online.
 *
 * @param environment - The function's settings.
 * @returns `backend_offline` (503) or another database refusal, or `null`.
 */
export async function refusalWhenOffline(environment: FunctionEnvironment): Promise<RouteAnswer | null> {
  const online = await callKitService<null>(environment, 'require_online', {});

  return online.ok ? null : refuseKitCode(online.code);
}

/**
 * Calls a service function of the kit (`codewrx_private`) with the secret key.
 *
 * @param environment - The function's settings.
 * @param name - The function's name.
 * @param args - Its arguments by name.
 * @returns Its result.
 */
export function callKitService<T>(
  environment: FunctionEnvironment,
  name: string,
  args: Record<string, unknown>,
): Promise<RpcResult<T>> {
  return callRpc<T>(environment, 'codewrx_private', name, args, environment.secretKey);
}

/**
 * The refusal for a code the database (or an admin check) answered.
 *
 * @param code - The snake_case code.
 * @returns The answer, with the code's status.
 */
export function refuseKitCode(code: string): RouteAnswer {
  return refuse(ADMIN_REFUSAL_STATUS[code] ?? statusForDatabaseCode(code), code);
}

/**
 * The refusal for an Xsolla failure. A refused key is recorded as the game's last payment failure, so the Shop
 * status asks for new keys.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param failure - The failure.
 * @returns `xsolla_key_refused`, `xsolla_refused` (with Xsolla's short `message`) or `xsolla_unavailable`, all 502.
 */
export async function refuseXsollaFailure(
  environment: FunctionEnvironment,
  gameId: string,
  failure: { message: string; status: number | null },
): Promise<RouteAnswer> {
  if (failure.status !== null && KEY_REFUSED_STATUSES.has(failure.status)) {
    await recordPaymentEvent(environment, gameId, null, 'xsolla_key_refused');

    return refuse(HTTP_BAD_GATEWAY, 'xsolla_key_refused');
  }

  if (failure.status === null) {
    return refuse(HTTP_BAD_GATEWAY, 'xsolla_unavailable');
  }

  return { status: HTTP_BAD_GATEWAY, body: { ok: false, reason: 'xsolla_refused', message: failure.message } };
}

/**
 * The game id of an admin request body.
 *
 * @param body - The parsed body, or `null`.
 * @returns The game id, or `null` when it is missing or not a game id.
 */
export function gameIdOf(body: Record<string, unknown> | null): string | null {
  const gameId = body?.gameId;

  return typeof gameId === 'string' && GAME_ID_PATTERN.test(gameId) && gameId.length <= MAXIMUM_GAME_ID_LENGTH
    ? gameId
    : null;
}

/**
 * Creates or changes a product in Xsolla, then in the database, undoing Xsolla when the database fails (D49).
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param product - The product as the panel sent it.
 * @param create - Whether the panel creates it.
 * @returns The answer.
 */
async function writeProductInBothPlaces(
  environment: FunctionEnvironment,
  gameId: string,
  product: ProductRecord,
  create: boolean,
): Promise<RouteAnswer> {
  const stored = await callKitService<StoredProduct[]>(environment, 'admin_products', { game_id: gameId });

  if (!stored.ok) {
    return refuseKitCode(stored.code);
  }

  const existing = stored.data.find((candidate) => candidate.productId === product.productId) ?? null;

  if (create && existing) {
    return refuseKitCode('product_exists');
  }

  if (!create && !existing) {
    return refuseKitCode('not_found');
  }

  const checked = await callKitService(environment, 'admin_save_product', {
    game_id: gameId,
    product,
    check_only: true,
  });

  if (!checked.ok) {
    return refuseKitCode(checked.code);
  }

  const opened = await openCatalog(environment, gameId, product.kind === 'subscription');

  if ('refusal' in opened) {
    return opened.refusal;
  }

  const sku = existing ? skuOf(existing) : product.productId;
  const productWithSku = {
    ...product,
    xsollaSku: product.kind === 'subscription' ? null : sku,
    xsollaPlanId: product.kind === 'subscription' ? sku : null,
  };
  const entry = catalogEntryOf(productWithSku, stored.data);
  const written = await opened.catalog.writeEntry(entry, existing === null);

  if (written.outcome === 'failed') {
    return refuseXsollaFailure(environment, gameId, written);
  }

  const saved = await callKitService<StoredProduct>(environment, 'admin_save_product', {
    game_id: gameId,
    product: productWithSku,
    check_only: false,
  });

  if (saved.ok) {
    return answerOk({ product: saved.data });
  }

  const undone = existing
    ? await opened.catalog.writeEntry(catalogEntryOf(existing, stored.data), false)
    : await opened.catalog.removeEntry(entry);

  return answerAfterUndo(environment, gameId, productWithSku, saved.code, undone);
}

/**
 * Deletes a product that was never sold from Xsolla, then from the database, putting it back in Xsolla when the
 * database fails (D49).
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param productId - The product.
 * @returns The answer.
 */
async function deleteProductInBothPlaces(
  environment: FunctionEnvironment,
  gameId: string,
  productId: string,
): Promise<RouteAnswer> {
  const stored = await callKitService<StoredProduct[]>(environment, 'admin_products', { game_id: gameId });

  if (!stored.ok) {
    return refuseKitCode(stored.code);
  }

  const existing = stored.data.find((candidate) => candidate.productId === productId);

  if (!existing) {
    return refuseKitCode('not_found');
  }

  const deleteArgs = { game_id: gameId, product_id: productId };
  const checked = await callKitService(environment, 'admin_delete_product', { ...deleteArgs, check_only: true });

  if (!checked.ok) {
    return refuseKitCode(checked.code);
  }

  const opened = await openCatalog(environment, gameId, existing.kind === 'subscription');

  if ('refusal' in opened) {
    return opened.refusal;
  }

  const entry = catalogEntryOf(existing, stored.data);
  const removed = await opened.catalog.removeEntry(entry);

  if (removed.outcome === 'failed') {
    return refuseXsollaFailure(environment, gameId, removed);
  }

  const deleted = await callKitService(environment, 'admin_delete_product', { ...deleteArgs, check_only: false });

  if (deleted.ok) {
    return answerOk({ deleted: productId });
  }

  const undone = await opened.catalog.writeEntry(entry, true);

  return answerAfterUndo(environment, gameId, existing, deleted.code, undone);
}

/**
 * The answer after the database refused a change that Xsolla had already taken, and the undo ran: the database's
 * refusal when Xsolla was put back, else `out_of_step` with the product marked for **Fix**.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param product - The product as Xsolla now has it (with its SKU).
 * @param databaseCode - What the database answered.
 * @param undone - What the undo answered.
 * @returns The refusal.
 */
async function answerAfterUndo(
  environment: FunctionEnvironment,
  gameId: string,
  product: ProductRecord & { xsollaSku: string | null; xsollaPlanId: string | null },
  databaseCode: string,
  undone: CatalogResult<null>,
): Promise<RouteAnswer> {
  if (undone.outcome === 'ok') {
    return DATABASE_REFUSALS_PASSED_ON.has(databaseCode)
      ? refuseKitCode(databaseCode)
      : refuse(HTTP_STATUS.serverError, 'database_failed');
  }

  const syncReason =
    `Xsolla took the change but the database did not (${databaseCode}), ` +
    `and putting Xsolla back failed: ${undone.message}`;

  // Best effort: when the database cannot even take the mark, the reconcile still lists the difference.
  await callKitService<null>(environment, 'admin_mark_out_of_step', {
    game_id: gameId,
    product,
    reason: syncReason,
  });

  return {
    status: HTTP_BAD_GATEWAY,
    body: { ok: false, reason: 'out_of_step', productId: product.productId, syncReason },
  };
}

/** The database's products and Xsolla's catalog, read together. */
interface BothPlaces {
  stored: StoredProduct[];
  entries: CatalogEntry[];
}

/**
 * Reads the game's products and Xsolla's catalog.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param catalog - The game's catalog.
 * @returns Both, or the refusal.
 */
async function readBothPlaces(
  environment: FunctionEnvironment,
  gameId: string,
  catalog: XsollaCatalog,
): Promise<BothPlaces | { refusal: RouteAnswer }> {
  const stored = await callKitService<StoredProduct[]>(environment, 'admin_products', { game_id: gameId });

  if (!stored.ok) {
    return { refusal: refuseKitCode(stored.code) };
  }

  const entries = await catalog.readCatalog();

  if (entries.outcome === 'failed') {
    return { refusal: await refuseXsollaFailure(environment, gameId, entries) };
  }

  return { stored: stored.data, entries: entries.value };
}

/**
 * **Fix**: writes one product to Xsolla as the database has it and marks it in step; a product only Xsolla has is
 * imported instead.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param catalog - The game's catalog.
 * @param state - Both places as they are.
 * @param productId - The product.
 * @returns Whether it was imported, or the refusal.
 */
async function fixProduct(
  environment: FunctionEnvironment,
  gameId: string,
  catalog: XsollaCatalog,
  state: BothPlaces,
  productId: string,
): Promise<{ imported: boolean; refusal?: RouteAnswer }> {
  const product = state.stored.find((candidate) => candidate.productId === productId);

  if (!product) {
    const entry = state.entries.find((candidate) => candidate.sku === productId);

    if (!entry) {
      return { imported: false, refusal: refuseKitCode('not_found') };
    }

    const imported = await importEntry(environment, gameId, entry, state.stored);

    return imported.ok ? { imported: true } : { imported: true, refusal: refuseKitCode(imported.code) };
  }

  const entry = catalogEntryOf(product, state.stored);
  const isInXsolla = state.entries.some((candidate) => candidate.sku === entry.sku);
  const written = await catalog.writeEntry(entry, !isInXsolla);

  if (written.outcome === 'failed') {
    return { imported: false, refusal: await refuseXsollaFailure(environment, gameId, written) };
  }

  const marked = await callKitService(environment, 'admin_set_in_step', { game_id: gameId, product_id: productId });

  return marked.ok ? { imported: false } : { imported: false, refusal: refuseKitCode(marked.code) };
}

/**
 * Brings every product only Xsolla has into the database, contents last. An entry that cannot be imported (an id
 * the kit cannot take, contents it does not know) is skipped and stays a difference.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param state - Both places as they are.
 * @returns The ids imported.
 */
async function importOnlyInXsolla(
  environment: FunctionEnvironment,
  gameId: string,
  state: BothPlaces,
): Promise<string[]> {
  const knownSkus = new Set(state.stored.map(skuOf));
  const newEntries = state.entries
    .filter((entry) => !knownSkus.has(entry.sku) && PRODUCT_ID_PATTERN.test(entry.sku))
    .sort((first, second) => IMPORT_ORDER.indexOf(first.kind) - IMPORT_ORDER.indexOf(second.kind));
  const imported: string[] = [];
  const stored = [...state.stored];

  for (const entry of newEntries) {
    const result = await importEntry(environment, gameId, entry, stored);

    if (result.ok) {
      imported.push(entry.sku);
      stored.push(result.data);
    }
  }

  return imported;
}

/**
 * Writes one Xsolla entry into the database as a product whose id is its SKU.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param entry - The entry.
 * @param stored - The products the database has (to name contents by product id).
 * @returns The saved product, or the database's code.
 */
function importEntry(
  environment: FunctionEnvironment,
  gameId: string,
  entry: CatalogEntry,
  stored: StoredProduct[],
): Promise<RpcResult<StoredProduct>> {
  const productIdBySku = new Map(stored.map((product) => [skuOf(product), product.productId]));
  const product = {
    productId: entry.sku,
    kind: entry.kind,
    name: entry.name || entry.sku,
    description: entry.description,
    pictureUrl: entry.pictureUrl,
    quantity: 1,
    period: entry.period,
    prices: entry.prices,
    contents: entry.contents.map((content) => ({
      productId: productIdBySku.get(content.sku) ?? content.sku,
      quantity: content.quantity,
    })),
    isForSale: entry.isForSale,
    xsollaSku: entry.kind === 'subscription' ? null : entry.sku,
    xsollaPlanId: entry.kind === 'subscription' ? entry.sku : null,
  };

  return callKitService<StoredProduct>(environment, 'admin_save_product', {
    game_id: gameId,
    product,
    check_only: false,
  });
}

/**
 * Lists where the database and Xsolla differ, by product id.
 *
 * @param stored - The database's products.
 * @param entries - Xsolla's catalog.
 * @param plansRead - Whether Xsolla's plans were read (without the merchant id they cannot be compared).
 * @returns The differences.
 */
function differencesOf(stored: StoredProduct[], entries: CatalogEntry[], plansRead: boolean): CatalogDifference[] {
  const differences: CatalogDifference[] = [];
  const entryBySku = new Map(entries.map((entry) => [entry.sku, entry]));
  const storedSkus = new Set(stored.map(skuOf));

  for (const product of stored) {
    const entry = entryBySku.get(skuOf(product));
    const add = (difference: string): void => {
      differences.push({ productId: product.productId, difference });
    };

    if (product.syncState === 'out_of_step') {
      add('out_of_step');
    }

    if (product.kind === 'subscription' && !plansRead) {
      continue;
    }

    if (!entry) {
      add('missing_in_xsolla');
      continue;
    }

    if (entry.name !== product.name) {
      add('name_differs');
    }

    if (!pricesMatch(product, entry)) {
      add('prices_differ');
    }

    if (product.kind !== 'subscription' && entry.isForSale !== product.isForSale) {
      add('sale_differs');
    }
  }

  for (const entry of entries) {
    if (!storedSkus.has(entry.sku)) {
      differences.push({ productId: entry.sku, difference: 'only_in_xsolla' });
    }
  }

  return differences;
}

/**
 * Whether a product's prices are the entry's: every currency and amount for Store entries, the first price for a
 * plan (a plan charges one).
 *
 * @param product - The database's product.
 * @param entry - Xsolla's entry.
 * @returns `true` when they agree.
 */
function pricesMatch(product: StoredProduct, entry: CatalogEntry): boolean {
  const comparedPrices = product.kind === 'subscription' ? product.prices.slice(0, 1) : product.prices;
  const keyOf = (prices: ProductPrice[]): string =>
    prices
      .map((price) => `${price.currency}:${Number(price.amount).toFixed(2)}`)
      .sort()
      .join(',');

  return keyOf(comparedPrices) === keyOf(entry.prices);
}

/**
 * Reads the game's keys and opens its catalog.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param needsPlans - Whether a subscription plan is written (the merchant id is needed too).
 * @returns The catalog, or `shop_not_configured` / a database refusal.
 */
async function openCatalog(
  environment: FunctionEnvironment,
  gameId: string,
  needsPlans: boolean,
): Promise<{ catalog: XsollaCatalog } | { refusal: RouteAnswer }> {
  const keys = await readXsollaKeys(environment, gameId);

  if (!keys.ok) {
    return { refusal: refuseKitCode(keys.code) };
  }

  const hasStoreKeys = Boolean(keys.data.projectId && keys.data.apiKey);

  if (!hasStoreKeys || (needsPlans && !keys.data.merchantId)) {
    return { refusal: refuseKitCode('shop_not_configured') };
  }

  return { catalog: new XsollaCatalog(keys.data, environment.fetchFunction) };
}

/**
 * A product's Xsolla SKU: its plan's external id for a subscription, its SKU otherwise, else its id.
 *
 * @param product - The stored product.
 * @returns The SKU.
 */
function skuOf(product: StoredProduct): string {
  const xsollaId = product.kind === 'subscription' ? product.xsollaPlanId : product.xsollaSku;

  return xsollaId ?? product.productId;
}

/**
 * A product as a catalog entry, with its contents named by their SKUs.
 *
 * @param product - The product with its Xsolla ids.
 * @param stored - The game's products, to find each content's SKU.
 * @returns The entry.
 */
function catalogEntryOf(
  product: ProductRecord & { xsollaSku: string | null; xsollaPlanId: string | null },
  stored: StoredProduct[],
): CatalogEntry {
  const skuByProductId = new Map(stored.map((storedProduct) => [storedProduct.productId, skuOf(storedProduct)]));
  const xsollaId = product.kind === 'subscription' ? product.xsollaPlanId : product.xsollaSku;

  return {
    sku: xsollaId ?? product.productId,
    kind: product.kind,
    name: product.name,
    description: product.description,
    pictureUrl: product.pictureUrl,
    period: product.period,
    prices: product.prices,
    contents: product.contents.map((content) => ({
      sku: skuByProductId.get(content.productId) ?? content.productId,
      quantity: content.quantity,
    })),
    isForSale: product.isForSale,
  };
}

/**
 * A Store entry's body: localised name and description, prices (the first is the default), and contents for a
 * bundle or pack. Off sale is `is_enabled: false`.
 *
 * @param entry - The entry.
 * @returns Xsolla's body.
 */
function storeBodyOf(entry: CatalogEntry): JsonObject {
  const body: JsonObject = {
    sku: entry.sku,
    name: { [CATALOG_LANGUAGE]: entry.name },
    description: { [CATALOG_LANGUAGE]: entry.description },
    image_url: entry.pictureUrl,
    prices: entry.prices.map((price, i) => ({
      amount: price.amount,
      currency: price.currency,
      is_default: i === 0,
      is_enabled: true,
    })),
    is_enabled: entry.isForSale,
    is_show_in_store: entry.isForSale,
  };

  if (entry.contents.length > 0) {
    body.content = entry.contents.map((content) => ({ sku: content.sku, quantity: content.quantity }));
  }

  return body;
}

/**
 * A subscription plan's body: its external id, localised name and description, and the charge (the first price,
 * every `period` months). A plan taken off sale stays enabled in Xsolla so current subscribers keep renewing; the
 * kit refuses new checkouts for it.
 *
 * @param entry - The plan's entry.
 * @returns Xsolla's body.
 */
function planBodyOf(entry: CatalogEntry): JsonObject {
  const [firstPrice] = entry.prices;

  return {
    external_id: entry.sku,
    name: { [CATALOG_LANGUAGE]: entry.name },
    description: { [CATALOG_LANGUAGE]: entry.description },
    charge: {
      amount: firstPrice?.amount ?? 0,
      currency: firstPrice?.currency ?? 'USD',
      period: { value: PERIOD_MONTHS[entry.period ?? '1 month'], type: 'month' },
    },
  };
}

/**
 * A Store item as a catalog entry.
 *
 * @param item - The item as Xsolla answered it.
 * @param kind - The kind it was listed under.
 * @returns The entry (an empty SKU when the item has none).
 */
function entryOfStoreItem(item: JsonObject, kind: Exclude<ProductKind, 'subscription'>): CatalogEntry {
  const prices = Array.isArray(item.prices) ? (item.prices as JsonObject[]) : [];
  const contents = Array.isArray(item.content) ? (item.content as JsonObject[]) : [];

  return {
    sku: textOf(item.sku),
    kind,
    name: localisedTextOf(item.name),
    description: localisedTextOf(item.description),
    pictureUrl: textOf(item.image_url) || null,
    period: null,
    prices: prices.map((price) => ({ currency: textOf(price.currency), amount: Number(price.amount) || 0 })),
    contents: contents.map((content) => ({ sku: textOf(content.sku), quantity: Number(content.quantity) || 1 })),
    isForSale: item.is_enabled !== false,
  };
}

/**
 * A subscription plan as a catalog entry.
 *
 * @param plan - The plan as Xsolla answered it.
 * @returns The entry, or `null` when it has no external id.
 */
function entryOfPlan(plan: JsonObject): CatalogEntry | null {
  const sku = textOf(plan.external_id);
  const charge = (plan.charge ?? {}) as JsonObject;
  const period = (charge.period ?? {}) as JsonObject;
  const months = period.type === 'year' ? Number(period.value) * 12 : Number(period.value);
  const periodName = (Object.keys(PERIOD_MONTHS) as SubscriptionPeriod[]).find(
    (name) => PERIOD_MONTHS[name] === months,
  );

  if (sku === '') {
    return null;
  }

  return {
    sku,
    kind: 'subscription',
    name: localisedTextOf(plan.name),
    description: localisedTextOf(plan.description),
    pictureUrl: null,
    period: periodName ?? '1 month',
    prices: [{ currency: textOf(charge.currency), amount: Number(charge.amount) || 0 }],
    contents: [],
    isForSale: true,
  };
}

/**
 * Checks a product as the panel sends it. The database checks the rest (contents, kinds) with `check_only`.
 *
 * @param value - The `product` field of the body.
 * @returns The product, or `null` when its shape is wrong.
 */
function productRecordOf(value: unknown): ProductRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const fields = value as JsonObject;
  const kind = PRODUCT_KINDS.find((productKind) => productKind === fields.kind);
  const period = (Object.keys(PERIOD_MONTHS) as SubscriptionPeriod[]).find((name) => name === fields.period) ?? null;
  const prices = Array.isArray(fields.prices) ? fields.prices : null;
  const contents = Array.isArray(fields.contents) ? fields.contents : [];
  const pictureUrl = fields.pictureUrl;
  const hasValidPicture = pictureUrl == null || (typeof pictureUrl === 'string' && pictureUrl.startsWith('https://'));

  if (
    !kind ||
    typeof fields.productId !== 'string' ||
    !PRODUCT_ID_PATTERN.test(fields.productId) ||
    typeof fields.name !== 'string' ||
    !prices ||
    !hasValidPicture ||
    (fields.isForSale !== undefined && typeof fields.isForSale !== 'boolean')
  ) {
    return null;
  }

  return {
    productId: fields.productId,
    kind,
    name: fields.name.trim(),
    description: typeof fields.description === 'string' ? fields.description : '',
    pictureUrl: typeof pictureUrl === 'string' ? pictureUrl : null,
    quantity: typeof fields.quantity === 'number' ? fields.quantity : 1,
    period: kind === 'subscription' ? period : null,
    prices: prices.map((price: JsonObject) => ({ currency: textOf(price?.currency), amount: Number(price?.amount) })),
    contents: contents.map((content: JsonObject) => ({
      productId: textOf(content?.productId),
      quantity: Number(content?.quantity),
    })),
    isForSale: fields.isForSale !== false,
  };
}

/**
 * Whether `#send` answered a response rather than a failure.
 *
 * @param answer - What it answered.
 * @returns `true` for a response.
 */
function isCatalogResponse(answer: CatalogResponse | CatalogResult<null>): answer is CatalogResponse {
  return 'status' in answer && !('outcome' in answer);
}

/**
 * The list in an Xsolla list answer: the body itself, or its `items`.
 *
 * @param body - The parsed body.
 * @returns The entries.
 */
function listOf(body: unknown): JsonObject[] {
  const list = Array.isArray(body) ? body : (body as JsonObject | null)?.items;

  return Array.isArray(list)
    ? list.filter((entry): entry is JsonObject => typeof entry === 'object' && entry !== null)
    : [];
}

/**
 * Xsolla's localised text: the English value, else the first one, else a plain string.
 *
 * @param value - A `{ en: … }` object or a string.
 * @returns The text.
 */
function localisedTextOf(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value !== 'object' || value === null) {
    return '';
  }

  const texts = value as Record<string, unknown>;

  return textOf(texts[CATALOG_LANGUAGE] ?? Object.values(texts)[0]);
}

/**
 * A value as text: strings as they are, numbers written out, everything else empty.
 *
 * @param value - The value.
 * @returns The text.
 */
function textOf(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  return typeof value === 'number' ? String(value) : '';
}

/**
 * Parses JSON text.
 *
 * @param text - The text.
 * @returns The value, or `null` when it is empty or not JSON.
 */
function parseJson(text: string): unknown {
  try {
    return text.length === 0 ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * A Basic `Authorization` header.
 *
 * @param userName - The user part (a project or merchant id).
 * @param password - The key.
 * @returns `Basic <base64 of user:password>`.
 */
function basicAuthorizationOf(userName: string, password: string): string {
  const bytes = new TextEncoder().encode(`${userName}:${password}`);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

  return `Basic ${btoa(binary)}`;
}
