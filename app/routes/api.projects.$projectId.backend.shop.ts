/**
 * One project's shop: Xsolla keys, products, orders, and test or real payments (supabase-game-backend T26, D16, D17,
 * D21, D48, D49).
 *
 *   GET  /api/projects/:id/backend/shop?gameId=<id>                                       → ShopOverview
 *   POST { action: 'keys', gameId, keys: XsollaKeysForm }                                 → { stored: string[] }
 *   POST { action: 'upload-picture', gameId, productId, contentType, dataBase64 }         → { pictureUrl }
 *   POST { action: 'save-product', gameId, create, product: ProductForm }                 → { product: ProductView }
 *   POST { action: 'delete-product', gameId, productId }                                  → { deleted: true }
 *   POST { action: 'fix-product', gameId, productId }                                     → ReconcileAnswer
 *   POST { action: 'import-products', gameId }                                            → ReconcileAnswer
 *   POST { action: 'orders', gameId, page? }                                              → OrdersPage
 *   POST { action: 'grant', gameId, discordId, productId, quantity }                      → { sourceRef }
 *   POST { action: 'revoke', gameId, sourceRef }                                          → { revoked: true }
 *   POST { action: 'resolve-unmatched', gameId, unmatchedId, discordId, productId, quantity } → { sourceRef }
 *   POST { action: 'live-payments', gameId, on }                                          → LivePaymentsAnswer
 *
 * GET and `orders` are views; every other POST is a change (a signed-in owner, Supabase access and an active plan).
 * Everything that reaches Xsolla or a key goes through the kit's function admin routes (`callFunctionAdmin`): the
 * keys go to the developer's Vault and are never read back, products change in Xsolla and Supabase together (D49),
 * and orders are read live. The overview reads only the kit's own tables, and of the Xsolla keys only which ones
 * are stored (Vault names, never a value). Nothing of the shop is kept at codewrx (D16).
 *
 * A product picture is uploaded here, to the developer's own Storage (`codewrx-public/<gameId>/<productId>.<ext>`),
 * with the project's secret key read for that one request and never kept or answered.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  functionUrlOf,
  requireBackendRef,
  requireBackendRequest,
  sqlLiteral,
  supabaseUrlOf,
  withAccessCookie,
  type BackendRequest,
} from '~/lib/.server/game-backend/backend-request';
import { callFunctionAdmin } from '~/lib/.server/game-backend/function-admin';
import type { SupabaseOrganizationPlan } from '~/lib/.server/game-backend/management-api';
import { KIT_SECRET_KEY_NAME } from '~/lib/.server/game-backend/setup';
import {
  MAXIMUM_PRODUCT_DESCRIPTION_LENGTH,
  MAXIMUM_PRODUCT_NAME_LENGTH,
  PRODUCT_ID_PATTERN,
  PRODUCT_KINDS,
  SUBSCRIPTION_PERIODS,
} from '~/components/game-backend/shop/ProductDialog';
import { failedLivePaymentChecks } from '~/components/game-backend/shop/StatusTab';
import { isValidGameId } from '~/lib/game-backend/game-id';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.shop-route');

/** How many orders one page holds. */
export const ORDERS_PAGE_SIZE = 50;

/** The largest product picture taken, in bytes (2 MB). */
export const MAXIMUM_PICTURE_BYTES = 2 * 1024 * 1024;

/** The most prices and contents one product holds. */
const MAXIMUM_PRODUCT_ROWS = 20;

/** The largest quantity of a product, a content row or a grant. */
const MAXIMUM_QUANTITY = 1_000_000;

/** The largest price amount. */
const MAXIMUM_PRICE_AMOUNT = 100_000;

/** The highest page number asked for. */
const MAXIMUM_PAGE = 100_000;

/** The longest Xsolla key taken, in characters (the kit's limit). */
const MAXIMUM_KEY_LENGTH = 512;

/** A currency, as ISO 4217 writes it. */
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** Xsolla's project and merchant ids: digits only. */
const XSOLLA_ID_PATTERN = /^[0-9]{1,20}$/;

/** A Discord account id: digits only. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** A grant's source, as the kit writes it (`manual:<uuid>`, `order:…`, `subscription:…`, `import:…`). */
const SOURCE_REF_PATTERN = /^(manual|order|subscription|import):[A-Za-z0-9:_.-]{1,200}$/;

/** The kit table whose presence says the shop is installed, as `to_regclass` names it. */
const PRODUCTS_TABLE = 'codewrx_private.products';

/** The public Storage bucket product pictures go to. */
export const PICTURE_BUCKET = 'codewrx-public';

/** The picture types taken, with the file ending each is stored under. */
const PICTURE_ENDINGS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** The Storage answer that means the bucket is already there. */
const HTTP_CONFLICT = 409;

/** The kinds of product (D49). */
export type ProductKind = 'item' | 'bundle' | 'currency' | 'currency_pack' | 'subscription';

/** How often a subscription renews. */
export type SubscriptionPeriod = '1 month' | '3 months' | '1 year';

/** One price of a product. */
export interface ProductPrice {
  /** ISO 4217, e.g. `USD`. */
  currency: string;
  amount: number;
}

/** One product a bundle or currency pack holds, and how many of it. */
export interface ProductContent {
  productId: string;
  quantity: number;
}

/** A product as the dialog sends it. `productId` never changes once the product exists. */
export interface ProductForm {
  productId: string;
  kind: ProductKind;
  name: string;
  description: string;

  /** The public address of its picture, or `null` for none. */
  pictureUrl: string | null;

  /** How many one purchase gives (an item); 1 for the other kinds. */
  quantity: number;

  /** How often a subscription renews; `null` for every other kind. */
  period: SubscriptionPeriod | null;
  prices: ProductPrice[];

  /** What a bundle or a currency pack holds; empty for the other kinds. */
  contents: ProductContent[];
  isForSale: boolean;
}

/** Whether a product is the same in Xsolla and Supabase (D49). */
export type ProductSyncState = 'in_step' | 'out_of_step';

/** A product as the panel shows it. */
export interface ProductView extends ProductForm {
  syncState: ProductSyncState;

  /** Why it is out of step, or `null`. */
  syncReason: string | null;

  /** Whether it was ever sold; a sold product can only be taken off sale, never deleted. */
  everSold: boolean;
  updatedAt: string | null;
}

/** The Xsolla keys, as the developer pastes them; an empty field keeps the stored key. */
export interface XsollaKeysForm {
  projectId: string;
  merchantId: string;
  apiKey: string;
  webhookSecret: string;

  /** The company-wide key, needed only for subscriptions. */
  companyApiKey: string;
}

/** Which Xsolla keys are stored in the developer's Vault. Never a value. */
export interface XsollaKeysStored {
  projectId: boolean;
  merchantId: boolean;
  apiKey: boolean;
  webhookSecret: boolean;
  companyApiKey: boolean;
}

/** What the payment address last saw (`payment_status`). */
export interface PaymentStatusView {
  lastMessageAt: string | null;
  lastMessageType: string | null;

  /** `signature` (a message signed with another secret), `xsolla_key_refused`, or another cause; `null` for none. */
  lastFailure: string | null;
  lastFailureAt: string | null;
}

/** A paid order that matched no checkout or product, kept for the developer to grant by hand. */
export interface UnmatchedOrderView {
  id: number;
  receivedAt: string | null;

  /** `no_checkout`, `unknown_product`, or another cause. */
  reason: string;

  /** Xsolla's order or transaction id, when the message carried one. */
  orderId: string | null;

  /** The SKU the message named, when it carried one. */
  sku: string | null;
}

/** A product granted by hand (`manual:<uuid>`), still owned unless taken back. */
export interface ManualGrantView {
  sourceRef: string;
  discordId: string | null;
  productId: string;
  quantity: number;
  grantedAt: string | null;
  revokedAt: string | null;
}

/** The GET answer: everything the Shop section shows besides the orders. */
export interface ShopOverview {
  /** `false` while real payments are off: purchases are Xsolla test purchases (D21). */
  livePayments: boolean;

  /** The payment address to paste into Xsolla: `<function url>/xsolla/<gameId>`. */
  paymentAddress: string;
  keys: XsollaKeysStored;
  payment: PaymentStatusView;
  products: ProductView[];
  unmatched: UnmatchedOrderView[];
  manualGrants: ManualGrantView[];

  /** The Supabase organisation's plan; `free` gets a warning beside real payments. */
  supabasePlan: SupabaseOrganizationPlan;
}

/** One order as the Orders tab shows it. */
export interface OrderView {
  provider: string;
  orderId: string;
  status: string;
  isTest: boolean;
  amount: number | null;
  currency: string | null;
  discordId: string | null;
  createdAt: string | null;
  lines: ProductContent[];

  /** The order in Xsolla's Publisher Account, where refunds are made; `null` when unknown. */
  xsollaLink: string | null;
}

/** One subscription as the Orders tab shows it. */
export interface SubscriptionView {
  subscriptionId: string;
  productId: string;
  discordId: string | null;
  status: string;
  activeUntil: string | null;
  isTest: boolean;
}

/** Real takings in one currency (test orders left out). */
export interface MoneyTotal {
  currency: string;
  amount: number;
  orders: number;
}

/** The answer of `orders`: one page of orders, the active subscriptions, and the totals, read live. */
export interface OrdersPage {
  orders: OrderView[];
  subscriptions: SubscriptionView[];
  totals: MoneyTotal[];

  /** How many orders the game has, on every page. */
  total: number;
  page: number;
  pageSize: number;
}

/** One difference between Xsolla's catalog and the game's products. */
export interface ReconcileDifference {
  productId: string;
  difference: string;
}

/** The answer of `fix-product` and `import-products`. */
export interface ReconcileAnswer {
  /** Products brought in from Xsolla. */
  imported: string[];

  /** Products put back in step. */
  fixed: string[];

  /** Differences that are left. */
  differences: ReconcileDifference[];
}

/** The checks real payments need (T24), by the names the function answers. */
export type LivePaymentsCheck = 'keys_work' | 'product_for_sale' | 'message_received';

/** The answer of `live-payments`. */
export interface LivePaymentsAnswer {
  livePayments: boolean;

  /** `supabase_free_plan` when the Supabase project is on the free plan. */
  warnings: string[];
}

/** The body of a POST. */
interface ShopActionBody {
  action?: unknown;
  gameId?: unknown;
  keys?: unknown;
  create?: unknown;
  product?: unknown;
  productId?: unknown;
  contentType?: unknown;
  dataBase64?: unknown;
  page?: unknown;
  discordId?: unknown;
  quantity?: unknown;
  sourceRef?: unknown;
  unmatchedId?: unknown;
  on?: unknown;
}

/** A cell of a kit or function answer, before it is checked. */
type AnswerRecord = Record<string, unknown>;

/** The actions that only read. */
const VIEW_ACTIONS = new Set(['orders']);

/**
 * GET: the shop's keys (which are stored), products, payment status and unmatched orders, read live.
 */
export async function loader(args: LoaderFunctionArgs) {
  try {
    const backend = await requireBackendRequest(args, 'view');
    const gameId = requireGameId(new URL(args.request.url).searchParams.get('gameId'));

    await requireShopInstalled(backend, gameId);

    return withAccessCookie(json(await readShopOverview(backend, gameId)), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * POST: one of the actions in the file header.
 */
export async function action(args: ActionFunctionArgs) {
  try {
    if (args.request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const body = (await args.request.json().catch(() => ({}))) as ShopActionBody;
    const mode = typeof body.action === 'string' && VIEW_ACTIONS.has(body.action) ? 'view' : 'change';
    const backend = await requireBackendRequest(args, mode);
    const gameId = requireGameId(body.gameId);

    await requireShopInstalled(backend, gameId);

    return withAccessCookie(await answerAction(backend, gameId, body), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * Runs one POST action.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body.
 * @returns The JSON response.
 * @throws BackendRefusal (400 `action_unknown`, and each action's own).
 */
async function answerAction(backend: BackendRequest, gameId: string, body: ShopActionBody): Promise<Response> {
  switch (body.action) {
    case 'keys':
      // The answer holds Vault names only, but nothing about keys may be cached.
      return json(await saveXsollaKeys(backend, gameId, body.keys), { headers: { 'Cache-Control': 'no-store' } });
    case 'upload-picture':
      return json(await uploadPicture(backend, gameId, body));
    case 'save-product':
      return json(await saveProduct(backend, gameId, body));
    case 'delete-product':
      return json(await deleteProduct(backend, gameId, body.productId));
    case 'fix-product':
      return json(await reconcileProducts(backend, gameId, { productId: requireProductId(body.productId) }));
    case 'import-products':
      return json(await reconcileProducts(backend, gameId, { importFromXsolla: true }));
    case 'orders':
      return json(await readOrders(backend, gameId, body.page));
    case 'grant':
      return json(await grantByHand(backend, gameId, body));
    case 'revoke':
      return json(await revokeGrant(backend, gameId, body.sourceRef));
    case 'resolve-unmatched':
      return json(await resolveUnmatched(backend, gameId, body));
    case 'live-payments':
      return json(await setLivePayments(backend, gameId, body.on));
    default:
      throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
  }
}

/**
 * Reads everything the Shop section shows besides the orders, from the kit's tables.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @returns The overview.
 */
async function readShopOverview(backend: BackendRequest, gameId: string): Promise<ShopOverview> {
  const projectRef = requireBackendRef(backend.project);
  const game = sqlLiteral(gameId);
  const keyNamePrefix = sqlLiteral(`codewrx:${gameId}:xsolla_`);
  const [row] = await backend.api.runSql(
    projectRef,
    `select
       (select game.live_payments from codewrx_private.games as game where game.game_id = ${game}) as live_payments,
       (select coalesce(jsonb_agg(substr(secret.name, length(${keyNamePrefix}) + 1)), '[]'::jsonb)
          from vault.secrets as secret
         where left(secret.name, length(${keyNamePrefix})) = ${keyNamePrefix}) as stored_keys,
       (select jsonb_build_object('lastMessageAt', status.last_message_at, 'lastMessageType', status.last_message_type,
                                  'lastFailure', status.last_failure, 'lastFailureAt', status.last_failure_at)
          from codewrx_private.payment_status as status where status.game_id = ${game}) as payment,
       (select coalesce(jsonb_agg(jsonb_build_object(
                 'productId', product.product_id, 'kind', product.kind, 'name', product.name,
                 'description', product.description, 'pictureUrl', product.picture_url,
                 'quantity', product.quantity, 'period', product.period, 'prices', product.prices,
                 'isForSale', product.is_for_sale, 'syncState', product.sync_state,
                 'syncReason', product.sync_reason, 'everSold', product.ever_sold, 'updatedAt', product.updated_at,
                 'contents', coalesce((select jsonb_agg(jsonb_build_object('productId', content.content_product_id,
                                                                           'quantity', content.quantity)
                                                        order by content.content_product_id)
                                         from codewrx_private.product_contents as content
                                        where content.game_id = product.game_id
                                          and content.product_id = product.product_id), '[]'::jsonb))
                 order by product.name, product.product_id), '[]'::jsonb)
          from codewrx_private.products as product where product.game_id = ${game}) as products,
       (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', unmatched.id, 'receivedAt', unmatched.received_at, 'reason', unmatched.reason,
                 'orderId', coalesce(unmatched.message ->> 'orderId', unmatched.message ->> 'transactionId'),
                 'sku', unmatched.message #>> '{items,0,sku}')
                 order by unmatched.received_at desc), '[]'::jsonb)
          from codewrx_private.unmatched_orders as unmatched
         where unmatched.game_id = ${game} and unmatched.resolved_at is null) as unmatched,
       (select coalesce(jsonb_agg(jsonb_build_object(
                 'sourceRef', granted.source_ref, 'discordId', player.discord_id, 'productId', granted.product_id,
                 'quantity', granted.quantity, 'grantedAt', granted.granted_at, 'revokedAt', granted.revoked_at)
                 order by granted.granted_at desc), '[]'::jsonb)
          from codewrx.entitlements as granted
          left join codewrx_private.players as player on player.user_id = granted.user_id
         where granted.game_id = ${game} and left(granted.source_ref, 7) = 'manual:') as manual_grants`,
  );
  const storedKeys = new Set(arrayOf(readJsonCell(row?.stored_keys)).map(textOf));

  return {
    livePayments: row?.live_payments === true,
    paymentAddress: `${functionUrlOf(projectRef)}/xsolla/${gameId}`,
    keys: {
      projectId: storedKeys.has('project_id'),
      merchantId: storedKeys.has('merchant_id'),
      apiKey: storedKeys.has('api_key'),
      webhookSecret: storedKeys.has('webhook_secret'),
      companyApiKey: storedKeys.has('company_api_key'),
    },
    payment: paymentStatusOf(readJsonCell(row?.payment)),
    products: arrayOf(readJsonCell(row?.products)).map(productViewOf),
    unmatched: arrayOf(readJsonCell(row?.unmatched)).map(unmatchedOrderOf),
    manualGrants: arrayOf(readJsonCell(row?.manual_grants)).map(manualGrantOf),
    supabasePlan: await readSupabasePlan(backend),
  };
}

/**
 * Stores the pasted Xsolla keys in the developer's Vault through the function. Empty fields keep the stored key.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param keys - The pasted keys.
 * @returns The Vault names stored; never a value.
 * @throws BackendRefusal (400 `keys_invalid`, `keys_empty`).
 */
async function saveXsollaKeys(backend: BackendRequest, gameId: string, keys: unknown): Promise<{ stored: string[] }> {
  const form = requireKeysForm(keys);
  const answer = await callFunctionAdmin<{ stored?: unknown }>(backend, '/admin/xsolla-keys', { gameId, keys: form });

  return { stored: arrayOf(answer.stored).map(textOf) };
}

/**
 * Uploads a product picture to the developer's public Storage bucket, creating the bucket the first time.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body (`productId`, `contentType`, `dataBase64`).
 * @returns The picture's public address, with a version so a replaced picture is not served from a cache.
 * @throws BackendRefusal (400 `picture_invalid`, 409 `setup_incomplete`, 502 `storage_failed`).
 */
async function uploadPicture(
  backend: BackendRequest,
  gameId: string,
  body: ShopActionBody,
): Promise<{ pictureUrl: string }> {
  const productId = requireProductId(body.productId);
  const ending = typeof body.contentType === 'string' ? PICTURE_ENDINGS[body.contentType] : undefined;
  const bytes = typeof body.dataBase64 === 'string' ? bytesFromBase64(body.dataBase64) : null;

  if (ending === undefined || bytes === null || bytes.length === 0 || bytes.length > MAXIMUM_PICTURE_BYTES) {
    throw new BackendRefusal(400, 'picture_invalid', 'A picture is a PNG, JPEG, WebP or GIF of at most 2 MB.');
  }

  const projectRef = requireBackendRef(backend.project);
  const secretKey = await readSecretKey(backend, projectRef);
  const storageUrl = `${supabaseUrlOf(projectRef)}/storage/v1`;
  const objectPath = `${gameId}/${productId}.${ending}`;
  const headers = { Authorization: `Bearer ${secretKey}`, apikey: secretKey };

  await ensurePictureBucket(storageUrl, headers);

  const upload = await fetch(`${storageUrl}/object/${PICTURE_BUCKET}/${objectPath}`, {
    method: 'POST',
    headers: { ...headers, 'x-upsert': 'true', 'Content-Type': String(body.contentType) },
    body: bytes,
  });

  if (!upload.ok) {
    logger.warn(`Picture upload → ${upload.status} (project ${backend.project.id})`);
    throw new BackendRefusal(502, 'storage_failed', 'Supabase Storage did not take the picture. Try again.');
  }

  return { pictureUrl: `${storageUrl}/object/public/${PICTURE_BUCKET}/${objectPath}?v=${Date.now()}` };
}

/**
 * Creates the public picture bucket; a 409 means it is there already.
 * @param storageUrl - The project's Storage address.
 * @param headers - The secret key's headers.
 * @throws BackendRefusal (502 `storage_failed`).
 */
async function ensurePictureBucket(storageUrl: string, headers: Record<string, string>): Promise<void> {
  const response = await fetch(`${storageUrl}/bucket`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: PICTURE_BUCKET, name: PICTURE_BUCKET, public: true }),
  });

  if (!response.ok && response.status !== HTTP_CONFLICT) {
    throw new BackendRefusal(502, 'storage_failed', 'The picture bucket could not be made in Supabase Storage.');
  }
}

/**
 * Reads the kit's secret API key for this one request; it is never kept or answered.
 * @param backend - The guarded request.
 * @param projectRef - The Supabase project ref.
 * @returns The key.
 * @throws BackendRefusal (409 `setup_incomplete`).
 */
async function readSecretKey(backend: BackendRequest, projectRef: string): Promise<string> {
  const keys = await backend.api.listApiKeys(projectRef, true);
  const secretKey = keys.find((key) => key.type === 'secret' && key.name === KIT_SECRET_KEY_NAME)?.apiKey;

  if (!secretKey) {
    throw new BackendRefusal(409, 'setup_incomplete', 'Setup has not finished. Run Set up again to repair it.');
  }

  return secretKey;
}

/**
 * Creates or changes a product in Xsolla and Supabase together (D49).
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body (`create`, `product`).
 * @returns The saved product.
 * @throws BackendRefusal (400 `product_invalid`, 409 `product_exists` / `product_missing`, and the function's).
 */
async function saveProduct(
  backend: BackendRequest,
  gameId: string,
  body: ShopActionBody,
): Promise<{ product: ProductView }> {
  const product = requireProductForm(body.product);
  const create = body.create === true;
  const exists = await productExists(backend, gameId, product.productId);

  if (create && exists) {
    throw new BackendRefusal(
      409,
      'product_exists',
      `This game already has a product with the ID ${product.productId}.`,
    );
  }

  if (!create && !exists) {
    throw new BackendRefusal(409, 'product_missing', 'That product is not in this game. Refresh the list.');
  }

  const answer = await callFunctionAdmin<{ product?: unknown }>(backend, '/admin/products/save', {
    gameId,
    create,
    product,
  });

  // The function answers the saved product with its sync state; an older answer without it reads as in step.
  return { product: productViewOf(isRecord(answer.product) ? answer.product : { ...product }) };
}

/**
 * Deletes a product that was never sold, in Xsolla and Supabase together (D49).
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param productId - The product.
 * @returns That it is gone.
 * @throws BackendRefusal (409 `product_sold` from the function, `product_missing`).
 */
async function deleteProduct(backend: BackendRequest, gameId: string, productId: unknown): Promise<{ deleted: true }> {
  const checkedProductId = requireProductId(productId);

  if (!(await productExists(backend, gameId, checkedProductId))) {
    throw new BackendRefusal(409, 'product_missing', 'That product is not in this game. Refresh the list.');
  }

  await callFunctionAdmin(backend, '/admin/products/save', { gameId, deleteProductId: checkedProductId });

  return { deleted: true };
}

/**
 * Compares Xsolla's catalog with the game's products: puts one product back in step, or brings in what was made
 * in Xsolla.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param request - `productId` to fix one product, or `importFromXsolla`.
 * @returns What was imported, fixed, and what differs still.
 */
async function reconcileProducts(
  backend: BackendRequest,
  gameId: string,
  request: { productId: string } | { importFromXsolla: true },
): Promise<ReconcileAnswer> {
  const answer = await callFunctionAdmin<AnswerRecord>(backend, '/admin/products/reconcile', { gameId, ...request });

  return {
    imported: arrayOf(answer.imported).map(textOf),
    fixed: arrayOf(answer.fixed).map(textOf),
    differences: arrayOf(answer.differences).map((difference) => ({
      productId: textOf(difference.productId),
      difference: textOf(difference.difference),
    })),
  };
}

/**
 * Reads one page of the game's orders, its active subscriptions and its real totals, live through the function.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param page - The page asked for, from 1.
 * @returns The page.
 */
async function readOrders(backend: BackendRequest, gameId: string, page: unknown): Promise<OrdersPage> {
  const pageNumber = wholeNumberIn(page, 1, MAXIMUM_PAGE) ?? 1;
  const answer = await callFunctionAdmin<AnswerRecord>(backend, '/admin/orders', {
    gameId,
    page: pageNumber,
    pageSize: ORDERS_PAGE_SIZE,
  });

  return {
    orders: arrayOf(answer.orders).map(orderViewOf),
    subscriptions: arrayOf(answer.subscriptions).map(subscriptionViewOf),
    totals: arrayOf(answer.totals).map((total) => ({
      currency: textOf(total.currency),
      amount: numberOrNullOf(total.amount) ?? 0,
      orders: numberOrNullOf(total.orders) ?? 0,
    })),
    total: numberOrNullOf(answer.total) ?? 0,
    page: pageNumber,
    pageSize: ORDERS_PAGE_SIZE,
  };
}

/**
 * Grants a product to a player by hand (`source_ref = manual:<uuid>`).
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body (`discordId`, `productId`, `quantity`).
 * @returns The grant's source.
 */
async function grantByHand(
  backend: BackendRequest,
  gameId: string,
  body: ShopActionBody,
): Promise<{ sourceRef: string }> {
  const grant = await requireGrant(backend, gameId, body);
  const answer = await callFunctionAdmin<{ sourceRef?: unknown }>(backend, '/admin/grant', { gameId, ...grant });

  return { sourceRef: textOf(answer.sourceRef) };
}

/**
 * Takes back a grant.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param sourceRef - The grant's source.
 * @returns That it is taken back.
 * @throws BackendRefusal (400 `source_invalid`).
 */
async function revokeGrant(backend: BackendRequest, gameId: string, sourceRef: unknown): Promise<{ revoked: true }> {
  if (typeof sourceRef !== 'string' || !SOURCE_REF_PATTERN.test(sourceRef)) {
    throw new BackendRefusal(400, 'source_invalid', 'That grant is not known.');
  }

  await callFunctionAdmin(backend, '/admin/revoke', { gameId, sourceRef });

  return { revoked: true };
}

/**
 * Grants an unmatched paid order by hand to a chosen player and product, and marks it resolved.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body (`unmatchedId`, `discordId`, `productId`, `quantity`).
 * @returns The grant's source.
 * @throws BackendRefusal (400 `unmatched_invalid`).
 */
async function resolveUnmatched(
  backend: BackendRequest,
  gameId: string,
  body: ShopActionBody,
): Promise<{ sourceRef: string }> {
  const unmatchedId = wholeNumberIn(body.unmatchedId, 1, Number.MAX_SAFE_INTEGER);

  if (unmatchedId === null) {
    throw new BackendRefusal(400, 'unmatched_invalid', 'That unmatched order is not known.');
  }

  const grant = await requireGrant(backend, gameId, body);
  const answer = await callFunctionAdmin<{ sourceRef?: unknown }>(backend, '/admin/unmatched/resolve', {
    gameId,
    unmatchedId,
    ...grant,
  });

  return { sourceRef: textOf(answer.sourceRef) };
}

/**
 * Turns real payments on (after its checks) or back off. The function checks the keys with Xsolla; the checks the
 * kit's tables can answer are made here first, so the panel can name each one that fails.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param on - `true` to turn real payments on.
 * @returns Whether real payments are on, and the warnings.
 * @throws BackendRefusal (409 `checks_failed` with `failed: LivePaymentsCheck[]`, and the function's).
 */
async function setLivePayments(backend: BackendRequest, gameId: string, on: unknown): Promise<LivePaymentsAnswer> {
  if (typeof on !== 'boolean') {
    throw new BackendRefusal(400, 'invalid_request', 'Say whether real payments are on or off.');
  }

  if (on) {
    const failed = failedLivePaymentChecks(await readShopOverview(backend, gameId));

    if (failed.length > 0) {
      // The function's own refusal of the same checks (T24), so the panel reads one reason and one `failed` list.
      throw new BackendRefusal(409, 'checks_failed', 'Real payments need every check to pass first.', {
        failed,
      });
    }
  }

  const supabasePlan = await readSupabasePlan(backend);
  const answer = await callFunctionAdmin<{ warnings?: unknown }>(backend, '/admin/live-payments', {
    gameId,
    on,
    supabasePlan,
  });

  return { livePayments: on, warnings: arrayOf(answer.warnings).map(textOf).filter(Boolean) };
}

/**
 * The plan of the Supabase organisation that holds this project; `unknown` when it cannot be read.
 * @param backend - The guarded request.
 * @returns The plan.
 */
async function readSupabasePlan(backend: BackendRequest): Promise<SupabaseOrganizationPlan> {
  try {
    const project = await backend.api.getProject(requireBackendRef(backend.project));

    return await backend.api.getOrganizationPlan(project.organizationId);
  } catch {
    return 'unknown';
  }
}

/**
 * Refuses a game that is not in its Supabase project, or a project without the shop's kit part.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @throws BackendRefusal (409 `game_missing`, 409 `shop_not_installed`).
 */
async function requireShopInstalled(backend: BackendRequest, gameId: string): Promise<void> {
  const [row] = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select exists (select 1 from codewrx_private.games as game where game.game_id = ${sqlLiteral(gameId)}) as has_game,
            to_regclass(${sqlLiteral(PRODUCTS_TABLE)}) is not null as has_shop`,
  );

  if (row?.has_game !== true) {
    throw new BackendRefusal(
      409,
      'game_missing',
      'This game is not in its Supabase project yet. Run Set up again in the Supabase section.',
    );
  }

  if (row.has_shop !== true) {
    throw new BackendRefusal(
      409,
      'shop_not_installed',
      'The shop is not in this Supabase project yet. Update the backend in the Supabase section.',
    );
  }
}

/**
 * Whether the game has a product with this id.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param productId - The checked product id.
 * @returns `true` when it exists.
 */
async function productExists(backend: BackendRequest, gameId: string, productId: string): Promise<boolean> {
  const [row] = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select exists (select 1 from codewrx_private.products as product
                     where product.game_id = ${sqlLiteral(gameId)}
                       and product.product_id = ${sqlLiteral(productId)}) as found`,
  );

  return row?.found === true;
}

/**
 * Checks a grant's player, product and quantity; the product must be one of this game's.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body.
 * @returns The grant.
 * @throws BackendRefusal (400 `player_invalid`, `quantity_invalid`, 409 `product_missing`).
 */
async function requireGrant(
  backend: BackendRequest,
  gameId: string,
  body: ShopActionBody,
): Promise<{ discordId: string; productId: string; quantity: number }> {
  if (typeof body.discordId !== 'string' || !DISCORD_ID_PATTERN.test(body.discordId)) {
    throw new BackendRefusal(400, 'player_invalid', "Enter the player's Discord id (digits only).");
  }

  const productId = requireProductId(body.productId);
  const quantity = wholeNumberIn(body.quantity, 1, MAXIMUM_QUANTITY);

  if (quantity === null) {
    throw new BackendRefusal(400, 'quantity_invalid', 'A quantity is a whole number of 1 or more.');
  }

  if (!(await productExists(backend, gameId, productId))) {
    throw new BackendRefusal(409, 'product_missing', 'That product is not in this game. Refresh the list.');
  }

  return { discordId: body.discordId, productId, quantity };
}

/**
 * Checks the pasted keys: Xsolla's ids are digits, every key fits, and at least one is given.
 * @param keys - The pasted keys.
 * @returns The keys, trimmed; empty fields stay empty (the stored key is kept).
 * @throws BackendRefusal (400 `keys_invalid`, `keys_empty`).
 */
function requireKeysForm(keys: unknown): XsollaKeysForm {
  if (!isRecord(keys)) {
    throw new BackendRefusal(400, 'keys_invalid', 'Paste the keys from Xsolla.');
  }

  const form: XsollaKeysForm = {
    projectId: textOf(keys.projectId).trim(),
    merchantId: textOf(keys.merchantId).trim(),
    apiKey: textOf(keys.apiKey).trim(),
    webhookSecret: textOf(keys.webhookSecret).trim(),
    companyApiKey: textOf(keys.companyApiKey).trim(),
  };
  const values = Object.values(form);

  if (values.every((value) => value.length === 0)) {
    throw new BackendRefusal(400, 'keys_empty', 'Paste at least one key.');
  }

  const isIdBad = [form.projectId, form.merchantId].some((id) => id.length > 0 && !XSOLLA_ID_PATTERN.test(id));

  if (isIdBad || values.some((value) => value.length > MAXIMUM_KEY_LENGTH)) {
    throw new BackendRefusal(400, 'keys_invalid', "Xsolla's project and merchant IDs are digits only.");
  }

  return form;
}

/**
 * Checks a product as the dialog sends it, as the kit and Xsolla will.
 * @param value - The product.
 * @returns The product.
 * @throws BackendRefusal (400 `product_invalid`).
 */
function requireProductForm(value: unknown): ProductForm {
  if (!isRecord(value)) {
    throw new BackendRefusal(400, 'product_invalid', 'That product is not complete.');
  }

  const kind = PRODUCT_KINDS.find((productKind) => productKind === value.kind);
  const name = textOf(value.name).trim();
  const description = textOf(value.description).trim();

  if (kind === undefined || name.length === 0 || name.length > MAXIMUM_PRODUCT_NAME_LENGTH) {
    throw new BackendRefusal(400, 'product_invalid', 'Give the product a kind and a name of 1 to 100 characters.');
  }

  if (description.length > MAXIMUM_PRODUCT_DESCRIPTION_LENGTH) {
    throw new BackendRefusal(400, 'product_invalid', 'A description is at most 1000 characters.');
  }

  return {
    productId: requireProductId(value.productId),
    kind,
    name,
    description,
    pictureUrl: requirePictureUrl(value.pictureUrl),
    quantity: kind === 'item' ? requireQuantity(value.quantity) : 1,
    period: kind === 'subscription' ? requirePeriod(value.period) : null,
    prices: requirePrices(value.prices),
    contents: kind === 'bundle' || kind === 'currency_pack' ? requireContents(value.contents) : [],
    isForSale: value.isForSale !== false,
  };
}

/**
 * Checks a product id.
 * @param productId - The id.
 * @returns The id.
 * @throws BackendRefusal (400 `product_id_invalid`).
 */
function requireProductId(productId: unknown): string {
  if (typeof productId !== 'string' || !PRODUCT_ID_PATTERN.test(productId)) {
    throw new BackendRefusal(
      400,
      'product_id_invalid',
      'A product ID is 1 to 64 letters, digits, dots, dashes or underscores, e.g. gold-pack.',
    );
  }

  return productId;
}

/**
 * Checks a picture address: none, or an https address.
 * @param pictureUrl - The address.
 * @returns The address, or `null`.
 * @throws BackendRefusal (400 `product_invalid`).
 */
function requirePictureUrl(pictureUrl: unknown): string | null {
  if (pictureUrl === null || pictureUrl === undefined || pictureUrl === '') {
    return null;
  }

  if (typeof pictureUrl !== 'string' || !pictureUrl.startsWith('https://') || pictureUrl.length > 2048) {
    throw new BackendRefusal(400, 'product_invalid', 'A picture address starts with https://.');
  }

  return pictureUrl;
}

/**
 * Checks how many one purchase gives.
 * @param quantity - The quantity.
 * @returns The quantity.
 * @throws BackendRefusal (400 `product_invalid`).
 */
function requireQuantity(quantity: unknown): number {
  const checked = wholeNumberIn(quantity, 1, MAXIMUM_QUANTITY);

  if (checked === null) {
    throw new BackendRefusal(400, 'product_invalid', 'A quantity is a whole number of 1 or more.');
  }

  return checked;
}

/**
 * Checks a subscription's period.
 * @param period - The period.
 * @returns The period.
 * @throws BackendRefusal (400 `product_invalid`).
 */
function requirePeriod(period: unknown): SubscriptionPeriod {
  const checked = SUBSCRIPTION_PERIODS.find((subscriptionPeriod) => subscriptionPeriod === period);

  if (checked === undefined) {
    throw new BackendRefusal(400, 'product_invalid', 'A subscription renews every month, 3 months or year.');
  }

  return checked;
}

/**
 * Checks a product's prices: at least one, each currency once, each amount above zero with at most two decimals.
 * @param prices - The prices.
 * @returns The prices.
 * @throws BackendRefusal (400 `product_invalid`).
 */
function requirePrices(prices: unknown): ProductPrice[] {
  const rows = Array.isArray(prices) ? prices : [];
  const checked = rows.filter(isRecord).map((price) => ({
    currency: textOf(price.currency).trim().toUpperCase(),
    amount: numberOrNullOf(price.amount) ?? Number.NaN,
  }));
  const currencies = new Set(checked.map((price) => price.currency));
  const isEveryPriceGood = checked.every(
    (price) =>
      CURRENCY_PATTERN.test(price.currency) &&
      price.amount > 0 &&
      price.amount <= MAXIMUM_PRICE_AMOUNT &&
      Math.round(price.amount * 100) === price.amount * 100,
  );

  if (
    checked.length === 0 ||
    checked.length !== rows.length ||
    checked.length > MAXIMUM_PRODUCT_ROWS ||
    currencies.size !== checked.length ||
    !isEveryPriceGood
  ) {
    throw new BackendRefusal(
      400,
      'product_invalid',
      'Give at least one price: a currency such as USD once, and an amount above 0 with at most two decimals.',
    );
  }

  return checked;
}

/**
 * Checks what a bundle or currency pack holds: at least one product, each once, with a quantity.
 * @param contents - The contents.
 * @returns The contents.
 * @throws BackendRefusal (400 `product_invalid`).
 */
function requireContents(contents: unknown): ProductContent[] {
  const rows = Array.isArray(contents) ? contents : [];
  const checked = rows.filter(isRecord).map((content) => ({
    productId: textOf(content.productId),
    quantity: wholeNumberIn(content.quantity, 1, MAXIMUM_QUANTITY) ?? 0,
  }));
  const productIds = new Set(checked.map((content) => content.productId));
  const isEveryContentGood = checked.every(
    (content) => PRODUCT_ID_PATTERN.test(content.productId) && content.quantity >= 1,
  );

  if (
    checked.length === 0 ||
    checked.length !== rows.length ||
    checked.length > MAXIMUM_PRODUCT_ROWS ||
    productIds.size !== checked.length ||
    !isEveryContentGood
  ) {
    throw new BackendRefusal(
      400,
      'product_invalid',
      'A bundle or pack holds at least one other product, each once, with a quantity of 1 or more.',
    );
  }

  return checked;
}

/**
 * Checks the game ID of a request.
 * @param gameId - The game ID.
 * @returns The game ID.
 * @throws BackendRefusal (400 `game_id_invalid`).
 */
function requireGameId(gameId: unknown): string {
  if (typeof gameId !== 'string' || !isValidGameId(gameId)) {
    throw new BackendRefusal(400, 'game_id_invalid', 'This project has no valid game ID.');
  }

  return gameId;
}

/**
 * A product as the panel shows it, from a kit or function record.
 * @param product - The record.
 * @returns The product.
 */
function productViewOf(product: AnswerRecord): ProductView {
  const kind = PRODUCT_KINDS.find((productKind) => productKind === product.kind) ?? 'item';
  const period = SUBSCRIPTION_PERIODS.find((subscriptionPeriod) => subscriptionPeriod === product.period) ?? null;

  return {
    productId: textOf(product.productId),
    kind,
    name: textOf(product.name),
    description: textOf(product.description),
    pictureUrl: typeof product.pictureUrl === 'string' ? product.pictureUrl : null,
    quantity: numberOrNullOf(product.quantity) ?? 1,
    period,
    prices: arrayOf(readJsonCell(product.prices)).map((price) => ({
      currency: textOf(price.currency),
      amount: numberOrNullOf(price.amount) ?? 0,
    })),
    contents: arrayOf(product.contents).map((content) => ({
      productId: textOf(content.productId),
      quantity: numberOrNullOf(content.quantity) ?? 1,
    })),
    isForSale: product.isForSale !== false,
    syncState: product.syncState === 'out_of_step' ? 'out_of_step' : 'in_step',
    syncReason: typeof product.syncReason === 'string' ? product.syncReason : null,
    everSold: product.everSold === true,
    updatedAt: typeof product.updatedAt === 'string' ? product.updatedAt : null,
  };
}

/**
 * The payment status from its kit record; all `null` before the first message.
 * @param status - The record, or `null`.
 * @returns The status.
 */
function paymentStatusOf(status: unknown): PaymentStatusView {
  const record = isRecord(status) ? status : {};

  return {
    lastMessageAt: textOrNullOf(record.lastMessageAt),
    lastMessageType: textOrNullOf(record.lastMessageType),
    lastFailure: textOrNullOf(record.lastFailure),
    lastFailureAt: textOrNullOf(record.lastFailureAt),
  };
}

/**
 * An unmatched order from its kit record.
 * @param unmatched - The record.
 * @returns The order.
 */
function unmatchedOrderOf(unmatched: AnswerRecord): UnmatchedOrderView {
  return {
    id: numberOrNullOf(unmatched.id) ?? 0,
    receivedAt: textOrNullOf(unmatched.receivedAt),
    reason: textOf(unmatched.reason),
    orderId: textOrNullOf(unmatched.orderId),
    sku: textOrNullOf(unmatched.sku),
  };
}

/**
 * A grant by hand from its kit record.
 * @param grant - The record.
 * @returns The grant.
 */
function manualGrantOf(grant: AnswerRecord): ManualGrantView {
  return {
    sourceRef: textOf(grant.sourceRef),
    discordId: textOrNullOf(grant.discordId),
    productId: textOf(grant.productId),
    quantity: numberOrNullOf(grant.quantity) ?? 1,
    grantedAt: textOrNullOf(grant.grantedAt),
    revokedAt: textOrNullOf(grant.revokedAt),
  };
}

/**
 * An order from the function's answer. Only an https Xsolla address is kept as its link.
 * @param order - The record.
 * @returns The order.
 */
function orderViewOf(order: AnswerRecord): OrderView {
  const xsollaLink = textOf(order.xsollaLink);

  return {
    provider: textOf(order.provider),
    orderId: textOf(order.orderId),
    status: textOf(order.status),
    isTest: order.isTest === true,
    amount: numberOrNullOf(order.amount),
    currency: textOrNullOf(order.currency),
    discordId: textOrNullOf(order.discordId),
    createdAt: textOrNullOf(order.createdAt),
    lines: arrayOf(order.lines).map((line) => ({
      productId: textOf(line.productId),
      quantity: numberOrNullOf(line.quantity) ?? 1,
    })),
    xsollaLink: xsollaLink.startsWith('https://publisher.xsolla.com/') ? xsollaLink : null,
  };
}

/**
 * A subscription from the function's answer.
 * @param subscription - The record.
 * @returns The subscription.
 */
function subscriptionViewOf(subscription: AnswerRecord): SubscriptionView {
  return {
    subscriptionId: textOf(subscription.subscriptionId),
    productId: textOf(subscription.productId),
    discordId: textOrNullOf(subscription.discordId),
    status: textOf(subscription.status),
    activeUntil: textOrNullOf(subscription.activeUntil),
    isTest: subscription.isTest === true,
  };
}

/**
 * Decodes base64 text; `null` when it is not base64.
 * @param text - The text.
 * @returns The bytes, or `null`.
 */
function bytesFromBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);

    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * Whether a value is a plain record.
 * @param value - The value.
 * @returns `true` for an object that is not an array.
 */
function isRecord(value: unknown): value is AnswerRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The records of a list; anything else is an empty list.
 * @param value - The value.
 * @returns The records it holds.
 */
function arrayOf(value: unknown): AnswerRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }

  // A plain item (a Vault name) is wrapped, so `textOf` reads it the same way as a record's field.
  return value.map((item) => (isRecord(item) ? item : { value: item }));
}

/**
 * The text of a value; a plain value list item is read through its `value` wrapper.
 * @param value - The value.
 * @returns The text, or `''`.
 */
function textOf(value: unknown): string {
  if (isRecord(value) && 'value' in value) {
    return textOf(value.value);
  }

  return typeof value === 'string' ? value : '';
}

/**
 * The text of a value, or `null` when it holds none.
 * @param value - The value.
 * @returns The text, or `null`.
 */
function textOrNullOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * A number from a value a database or the function answered (a number, or its text).
 * @param value - The value.
 * @returns The number, or `null`.
 */
function numberOrNullOf(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/**
 * A whole number within limits.
 * @param value - The value.
 * @param minimum - The smallest allowed.
 * @param maximum - The largest allowed.
 * @returns The number, or `null` when it is not one in range.
 */
function wholeNumberIn(value: unknown, minimum: number, maximum: number): number | null {
  const number = numberOrNullOf(value);

  return number !== null && Number.isInteger(number) && number >= minimum && number <= maximum ? number : null;
}

/**
 * Reads a JSON cell, which the Management API answers as JSON or as its text.
 * @param value - The cell.
 * @returns The value, or `null`.
 */
function readJsonCell(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value ?? null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
