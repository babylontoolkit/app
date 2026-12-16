/**
 * Shop: this game's purchases through the developer's own Xsolla account (supabase-game-backend T26, D16, D17, D21,
 * D48, D49, *Screen text*). Four tabs, laid out like the server console's Payments page:
 *
 * - **Set up Xsolla** — the steps done by hand in Xsolla, each ticking itself, and the keys (never shown again);
 * - **Products** — items, bundles, virtual currency and packs, and subscriptions, made in Xsolla and Supabase
 *   together, with **Fix** for one that is out of step and **Bring in products from Xsolla**;
 * - **Orders** — takings, orders, subscriptions, grants by hand and unmatched orders, read live;
 * - **Status** — test or real payments, the last message and failure, and **Turn on real payments**.
 *
 * Nothing here is kept: every list is asked for again after each change. Refunds are made in Xsolla, never here.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import type { BackendCallRefusal, BackendCallResult } from '~/lib/game-backend/backend-api';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import type {
  LivePaymentsAnswer,
  LivePaymentsCheck,
  ManualGrantView,
  OrdersPage,
  ProductForm,
  ProductView,
  ReconcileAnswer,
  ShopOverview,
  UnmatchedOrderView,
  XsollaKeysForm,
} from '~/routes/api.projects.$projectId.backend.shop';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import { PANEL_CARD, PANEL_PRIMARY_BUTTON, PANEL_TEXT } from '~/components/game-backend/sections';
import { OrdersTab, type GrantRequest } from '~/components/game-backend/shop/OrdersTab';
import { ProductDialog } from '~/components/game-backend/shop/ProductDialog';
import { ProductsTab } from '~/components/game-backend/shop/ProductsTab';
import { LIVE_PAYMENT_CHECK_LABELS, StatusTab } from '~/components/game-backend/shop/StatusTab';
import { XsollaChecklist } from '~/components/game-backend/shop/XsollaChecklist';
import { RefusalMessage } from './SupabaseSection';

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** The tabs of the section. */
export type ShopTab = 'setup' | 'products' | 'orders' | 'status';

/** The tabs, in order, with their labels. */
const SHOP_TABS: readonly { tab: ShopTab; label: string }[] = [
  { tab: 'setup', label: 'Set up Xsolla' },
  { tab: 'products', label: 'Products' },
  { tab: 'orders', label: 'Orders' },
  { tab: 'status', label: 'Status' },
];

/** The fields of an error body that are not details. */
const ERROR_BODY_FIELDS = new Set(['error', 'message', 'statusCode', 'isRetryable', 'reason']);

/** How many base64 characters are made from one chunk of a picture's bytes. */
const BASE64_CHUNK_BYTES = 0x8000;

/** A request the shop route answers. */
export type ShopRequest =
  | { action: 'overview' }
  | { action: 'keys'; keys: XsollaKeysForm }
  | { action: 'upload-picture'; productId: string; contentType: string; dataBase64: string }
  | { action: 'save-product'; create: boolean; product: ProductForm }
  | { action: 'delete-product'; productId: string }
  | { action: 'fix-product'; productId: string }
  | { action: 'import-products' }
  | { action: 'orders'; page: number }
  | ({ action: 'grant' } & GrantRequest)
  | { action: 'revoke'; sourceRef: string }
  | ({ action: 'resolve-unmatched'; unmatchedId: number } & GrantRequest)
  | { action: 'live-payments'; on: boolean };

/** Which product the dialog edits. */
type DialogState = { mode: 'closed' } | { mode: 'new' } | { mode: 'edit'; product: ProductView };

/**
 * Calls the project's shop route and reads its JSON answer; never throws.
 * @param projectId - The open project's id.
 * @param gameId - The game ID of the project's settings.
 * @param request - The overview to read, or an action.
 * @returns The answer, or the refusal with its details (e.g. `failed` checks).
 */
export async function callShopRoute<Value>(
  projectId: string,
  gameId: string,
  request: ShopRequest,
): Promise<BackendCallResult<Value>> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/backend/shop`;
  let response: Response;

  try {
    if (request.action === 'overview') {
      response = await fetch(`${path}?${new URLSearchParams({ gameId }).toString()}`, { credentials: 'same-origin' });
    } else {
      response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, gameId }),
        credentials: 'same-origin',
      });
    }
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: answer as unknown as Value };
  }

  const details = Object.fromEntries(Object.entries(answer ?? {}).filter(([field]) => !ERROR_BODY_FIELDS.has(field)));

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof answer?.reason === 'string' ? answer.reason : null,
    message: typeof answer?.message === 'string' ? answer.message : 'Something went wrong. Please try again.',
    details,
  };
}

/**
 * A picture's bytes as base64, for the upload.
 * @param picture - The chosen file.
 * @returns The base64 text.
 */
async function base64Of(picture: File): Promise<string> {
  const bytes = new Uint8Array(await picture.arrayBuffer());
  let binary = '';

  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES));
  }

  return btoa(binary);
}

/**
 * A refusal whose sentence also carries the details the function passed on: the checks that failed, why a product
 * is out of step, and what Xsolla said.
 * @param refusal - The refusal as the route answered it.
 * @returns The refusal with the details in its message.
 */
export function withRefusalDetails(refusal: BackendCallRefusal): BackendCallRefusal {
  const { failed, syncReason, xsollaMessage } = refusal.details;
  const parts = [refusal.message];

  if (Array.isArray(failed) && failed.length > 0) {
    const labels = failed.map((check) => LIVE_PAYMENT_CHECK_LABELS[check as LivePaymentsCheck] ?? String(check));

    parts.push(`Not yet: ${labels.join('; ')}.`);
  }

  if (typeof syncReason === 'string') {
    parts.push(syncReason);
  }

  if (typeof xsollaMessage === 'string') {
    parts.push(`Xsolla said: ${xsollaMessage}`);
  }

  return { ...refusal, message: parts.join(' ') };
}

/**
 * Whether the required Xsolla keys are stored.
 * @param overview - The shop.
 * @returns `true` when the project and merchant IDs, the API key and the secret are saved.
 */
function areKeysStored(overview: ShopOverview): boolean {
  const { keys } = overview;

  return keys.projectId && keys.merchantId && keys.apiKey && keys.webhookSecret;
}

/**
 * The Shop section.
 * @param props - The project and its status.
 * @returns The section.
 */
export function ShopSection({ projectId, status }: BackendSectionProps) {
  const gameId = status.settings.gameId;
  const hasBackend = status.supabase !== null && gameId !== null;
  const [overview, setOverview] = useState<ShopOverview | null>(null);
  const [tab, setTab] = useState<ShopTab | null>(null);
  const [dialog, setDialog] = useState<DialogState>({ mode: 'closed' });
  const [isReplacingKeys, setIsReplacingKeys] = useState(false);
  const [ordersPageNumber, setOrdersPageNumber] = useState(1);
  const [ordersPage, setOrdersPage] = useState<OrdersPage | null>(null);
  const [refusedChecks, setRefusedChecks] = useState<LivePaymentsCheck[] | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const loadOverview = useCallback(async () => {
    if (!hasBackend || gameId === null) {
      return;
    }

    const answer = await callShopRoute<ShopOverview>(projectId, gameId, { action: 'overview' });

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    setOverview(answer.value);
    setRefusal(null);
    setTab((current) => current ?? (areKeysStored(answer.value) ? 'products' : 'setup'));
  }, [projectId, gameId, hasBackend]);

  const openTab = tab ?? 'setup';

  const loadOrders = useCallback(async () => {
    if (!hasBackend || gameId === null || openTab !== 'orders') {
      return;
    }

    const answer = await callShopRoute<OrdersPage>(projectId, gameId, { action: 'orders', page: ordersPageNumber });

    if (answer.ok) {
      setOrdersPage(answer.value);
    } else {
      setRefusal(answer);
    }
  }, [projectId, gameId, hasBackend, openTab, ordersPageNumber]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  if (!hasBackend || gameId === null) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>The shop lives in this game's backend. Set one up first.</p>
        <div>
          <button
            type="button"
            className={PANEL_PRIMARY_BUTTON}
            onClick={() => openBackendPanel(projectId, 'supabase')}
          >
            Set up a backend for this game
          </button>
        </div>
      </div>
    );
  }

  /**
   * Sends one change, shows its refusal, and reads the shop (and the open orders) again after it.
   * @param request - The change.
   * @returns The answer, or `null` when it was refused.
   */
  const change = async <Value,>(request: ShopRequest): Promise<Value | null> => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await callShopRoute<Value>(projectId, gameId, request);

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(withRefusalDetails(answer));

      // A product left out of step is marked in Supabase: reading the list again shows it with Fix.
      if (answer.reason === 'out_of_step') {
        await loadOverview();
      }

      return null;
    }

    await Promise.all([loadOverview(), loadOrders()]);

    return answer.value;
  };

  const saveKeys = async (keys: XsollaKeysForm): Promise<boolean> => {
    const saved = await change<{ stored: string[] }>({ action: 'keys', keys });

    if (saved === null) {
      return false;
    }

    setIsReplacingKeys(false);
    toast.success('Xsolla keys saved in your Supabase Vault.');

    return true;
  };

  const uploadPicture = async (productId: string, picture: File): Promise<string | null> => {
    const uploaded = await change<{ pictureUrl: string }>({
      action: 'upload-picture',
      productId,
      contentType: picture.type,
      dataBase64: await base64Of(picture),
    });

    return uploaded?.pictureUrl ?? null;
  };

  const saveProduct = async (product: ProductForm, create: boolean, picture: File | null): Promise<boolean> => {
    const pictureUrl = picture === null ? product.pictureUrl : await uploadPicture(product.productId, picture);

    if (picture !== null && pictureUrl === null) {
      return false;
    }

    const saved = await change<{ product: ProductView }>({
      action: 'save-product',
      create,
      product: { ...product, pictureUrl },
    });

    if (saved === null) {
      return false;
    }

    toast.success(create ? `${saved.product.name} is in Xsolla and your Supabase.` : `${saved.product.name} saved.`);
    setDialog({ mode: 'closed' });

    return true;
  };

  const deleteProduct = async (product: ProductView) => {
    if (await change<{ deleted: true }>({ action: 'delete-product', productId: product.productId })) {
      toast.success(`${product.name} deleted from Xsolla and your Supabase.`);
      setDialog({ mode: 'closed' });
    }
  };

  const reconcile = async (request: ShopRequest & { action: 'fix-product' | 'import-products' }) => {
    const answer = await change<ReconcileAnswer>(request);

    if (answer === null) {
      return;
    }

    const changedCount = answer.imported.length + answer.fixed.length;

    toast.success(
      changedCount === 0 ? 'Xsolla and your products already match.' : `${changedCount} product(s) updated.`,
    );
  };

  const grant = async (request: GrantRequest): Promise<boolean> => {
    const granted = await change<{ sourceRef: string }>({ action: 'grant', ...request });

    if (granted !== null) {
      toast.success('Granted.');
    }

    return granted !== null;
  };

  const revoke = async (manualGrant: ManualGrantView) => {
    if (await change<{ revoked: true }>({ action: 'revoke', sourceRef: manualGrant.sourceRef })) {
      toast.success('Taken back.');
    }
  };

  const resolveUnmatched = async (unmatched: UnmatchedOrderView, request: GrantRequest): Promise<boolean> => {
    const granted = await change<{ sourceRef: string }>({
      action: 'resolve-unmatched',
      unmatchedId: unmatched.id,
      ...request,
    });

    if (granted !== null) {
      toast.success('The order is granted.');
    }

    return granted !== null;
  };

  const setLivePayments = async (on: boolean) => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await callShopRoute<LivePaymentsAnswer>(projectId, gameId, { action: 'live-payments', on });

    setIsBusy(false);

    if (!answer.ok) {
      const failed = answer.details.failed;

      setRefusedChecks(Array.isArray(failed) ? (failed as LivePaymentsCheck[]) : null);
      setRefusal(withRefusalDetails(answer));

      return;
    }

    setRefusedChecks(null);
    setWarnings(answer.value.warnings);
    toast.success(on ? 'Real payments are on.' : 'Back in test mode.');
    await loadOverview();
  };

  const replaceKeys = () => {
    setIsReplacingKeys(true);
    setTab('setup');
  };

  const openDialog = (next: DialogState) => {
    setRefusal(null);
    setDialog(next);
  };

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Shop" className="flex flex-wrap gap-1 border-b border-bolt-elements-borderColor">
        {SHOP_TABS.map((entry) => (
          <button
            key={entry.tab}
            type="button"
            role="tab"
            aria-selected={entry.tab === openTab}
            className={classNames(
              '-mb-px border-b-2 px-3 py-1.5 text-sm font-medium transition-colors',
              entry.tab === openTab
                ? 'border-bolt-elements-borderColorActive text-bolt-elements-textPrimary'
                : 'border-transparent text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
            )}
            onClick={() => setTab(entry.tab)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {refusal && <RefusalMessage refusal={refusal} />}
      {overview === null ? (
        !refusal && <p className={PANEL_TEXT}>Reading the shop…</p>
      ) : (
        <>
          {openTab === 'setup' && (
            <XsollaChecklist
              overview={overview}
              hasSubscription={overview.products.some((product) => product.kind === 'subscription')}
              isBusy={isBusy}
              isReplacingKeys={isReplacingKeys}
              onSaveKeys={saveKeys}
              onReplaceKeys={() => setIsReplacingKeys(true)}
              onCancelReplace={() => setIsReplacingKeys(false)}
            />
          )}
          {openTab === 'products' && (
            <ProductsTab
              products={overview.products}
              isBusy={isBusy}
              onNew={() => openDialog({ mode: 'new' })}
              onEdit={(product) => openDialog({ mode: 'edit', product })}
              onFix={(product) => void reconcile({ action: 'fix-product', productId: product.productId })}
              onImport={() => void reconcile({ action: 'import-products' })}
            />
          )}
          {openTab === 'orders' && (
            <OrdersTab
              ordersPage={ordersPage}
              products={overview.products}
              unmatched={overview.unmatched}
              manualGrants={overview.manualGrants}
              isBusy={isBusy}
              onRefresh={() => void Promise.all([loadOverview(), loadOrders()])}
              onPage={setOrdersPageNumber}
              onGrant={grant}
              onRevoke={(manualGrant) => void revoke(manualGrant)}
              onResolve={resolveUnmatched}
            />
          )}
          {openTab === 'status' && (
            <StatusTab
              overview={overview}
              isBusy={isBusy}
              refusedChecks={refusedChecks}
              warnings={warnings}
              onLivePayments={(on) => void setLivePayments(on)}
              onReplaceKeys={replaceKeys}
            />
          )}
          {dialog.mode !== 'closed' && (
            <ProductDialog
              key={dialog.mode === 'edit' ? dialog.product.productId : 'new'}
              editing={dialog.mode === 'edit' ? dialog.product : null}
              products={overview.products}
              isBusy={isBusy}
              refusalMessage={refusal?.message ?? null}
              onSave={saveProduct}
              onDelete={(product) => void deleteProduct(product)}
              onCancel={() => setDialog({ mode: 'closed' })}
            />
          )}
        </>
      )}
    </div>
  );
}
