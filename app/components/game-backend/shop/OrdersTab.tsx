/**
 * The Shop section's Orders tab (supabase-game-backend T26, D21, D48): real takings by currency, the game's orders
 * and active subscriptions read live through the function, products granted and taken back by hand, and paid orders
 * that matched nothing, each with **Grant**. Refunds are made in Xsolla: every order links to it, and the panel
 * makes none itself.
 */
import { useId, useState, type FormEvent } from 'react';
import type {
  ManualGrantView,
  OrdersPage,
  OrderView,
  ProductView,
  UnmatchedOrderView,
} from '~/routes/api.projects.$projectId.backend.shop';
import { classNames } from '~/utils/classNames';
import {
  PANEL_CARD,
  PANEL_DANGER_BUTTON,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import { formatAmount, formatMoment, NOTHING_MARK } from './ProductsTab';

/** Why a grant is refused before anything is sent. */
export const GRANT_INVALID_TEXT =
  "Choose a product, and enter the player's Discord id (digits) and a quantity of 1 or more.";

/** What each reason of an unmatched order means. */
const UNMATCHED_REASON_TEXTS: Readonly<Record<string, string>> = {
  no_checkout: 'No checkout of this game matches it',
  unknown_product: 'It names a product this game does not have',
};

/** A Discord account id: digits only. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** A whole quantity typed into a field. */
const QUANTITY_PATTERN = /^[0-9]{1,7}$/;

/** A grant as its form sends it. */
export interface GrantRequest {
  discordId: string;
  productId: string;
  quantity: number;
}

/**
 * Checks a grant form.
 * @param discordId - The typed Discord id.
 * @param productId - The chosen product.
 * @param quantityText - The typed quantity.
 * @returns The grant, or `null` when a field is not right.
 */
export function grantOf(discordId: string, productId: string, quantityText: string): GrantRequest | null {
  const trimmedDiscordId = discordId.trim();
  const quantity = Number(quantityText.trim());

  if (!DISCORD_ID_PATTERN.test(trimmedDiscordId) || productId === '' || !QUANTITY_PATTERN.test(quantityText.trim())) {
    return null;
  }

  return quantity >= 1 ? { discordId: trimmedDiscordId, productId, quantity } : null;
}

/** The props of `OrdersTab`. */
interface OrdersTabProps {
  ordersPage: OrdersPage | null;
  products: readonly ProductView[];
  unmatched: readonly UnmatchedOrderView[];
  manualGrants: readonly ManualGrantView[];
  isBusy: boolean;
  onRefresh: () => void;
  onPage: (page: number) => void;
  onGrant: (grant: GrantRequest) => Promise<boolean>;
  onRevoke: (grant: ManualGrantView) => void;
  onResolve: (unmatched: UnmatchedOrderView, grant: GrantRequest) => Promise<boolean>;
}

/**
 * Totals, orders, subscriptions, grants by hand and unmatched orders.
 * @param props - The orders page, the shop's lists, and what each button does.
 * @returns The tab.
 */
export function OrdersTab(props: OrdersTabProps) {
  const { ordersPage, products, isBusy, onRefresh, onPage } = props;

  return (
    <div className="flex flex-col gap-4">
      <section className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label="Orders">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={PANEL_HEADING}>Orders</h3>
          <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onRefresh}>
            <span className="i-ph:arrow-clockwise" aria-hidden="true" />
            Refresh
          </button>
        </div>
        {ordersPage === null ? (
          <p className={PANEL_TEXT}>Reading the orders…</p>
        ) : (
          <>
            <Totals ordersPage={ordersPage} />
            <OrdersTable orders={ordersPage.orders} products={products} />
            <Pager ordersPage={ordersPage} isBusy={isBusy} onPage={onPage} />
          </>
        )}
      </section>
      {ordersPage !== null && <SubscriptionsCard ordersPage={ordersPage} products={products} />}
      <GrantsCard {...props} />
      <UnmatchedCard {...props} />
    </div>
  );
}

/**
 * Real takings by currency (test orders left out).
 * @param props - The orders page.
 * @returns The totals.
 */
function Totals({ ordersPage }: { ordersPage: OrdersPage }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {ordersPage.totals.length === 0 ? (
          <span className={PANEL_TEXT}>No real takings yet.</span>
        ) : (
          ordersPage.totals.map((total) => (
            <span
              key={total.currency}
              className="rounded-md bg-bolt-elements-background-depth-3 px-2.5 py-1 text-sm text-bolt-elements-textPrimary"
            >
              <span className="font-semibold">{formatAmount(total.amount, total.currency)}</span>{' '}
              <span className="text-bolt-elements-textTertiary">
                from {total.orders} {total.orders === 1 ? 'order' : 'orders'}
              </span>
            </span>
          ))
        )}
      </div>
      <span className="text-xs text-bolt-elements-textTertiary">Test orders are left out of the totals.</span>
    </div>
  );
}

/**
 * The name of a product, or its ID when the game no longer has it.
 * @param products - The game's products.
 * @param productId - The product.
 * @returns The name.
 */
function productNameOf(products: readonly ProductView[], productId: string): string {
  return products.find((product) => product.productId === productId)?.name ?? productId;
}

/**
 * One page of orders, newest first, each with its Xsolla link (where refunds are made).
 * @param props - The orders and the game's products.
 * @returns The table.
 */
function OrdersTable({ orders, products }: { orders: readonly OrderView[]; products: readonly ProductView[] }) {
  if (orders.length === 0) {
    return <p className={PANEL_TEXT}>No orders yet. A test purchase shows here within seconds.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-bolt-elements-textTertiary">
            <th className="py-1.5 pr-3 font-medium">When</th>
            <th className="py-1.5 pr-3 font-medium">Player</th>
            <th className="py-1.5 pr-3 font-medium">Products</th>
            <th className="py-1.5 pr-3 font-medium">Amount</th>
            <th className="py-1.5 pr-3 font-medium">Status</th>
            <th className="py-1.5 font-medium">
              <span className="sr-only">Xsolla</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr
              key={`${order.provider}:${order.orderId}`}
              className="border-t border-bolt-elements-borderColor text-bolt-elements-textPrimary"
            >
              <td className="py-2 pr-3 whitespace-nowrap">{formatMoment(order.createdAt)}</td>
              <td className="py-2 pr-3 font-mono text-xs">{order.discordId ?? NOTHING_MARK}</td>
              <td className="py-2 pr-3">
                {order.lines.map((line) => `${productNameOf(products, line.productId)} ×${line.quantity}`).join(', ') ||
                  NOTHING_MARK}
              </td>
              <td className="py-2 pr-3">{formatAmount(order.amount, order.currency)}</td>
              <td className="py-2 pr-3">
                <span className="flex flex-wrap items-center gap-1">
                  {order.status}
                  {order.isTest && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                      Test
                    </span>
                  )}
                </span>
              </td>
              <td className="py-2 text-right">
                {order.xsollaLink && (
                  <a className="underline" href={order.xsollaLink} target="_blank" rel="noreferrer noopener">
                    Refund in Xsolla
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Previous and next page of orders.
 * @param props - The page, and what a page change does.
 * @returns The pager, or nothing when one page holds all.
 */
function Pager({
  ordersPage,
  isBusy,
  onPage,
}: {
  ordersPage: OrdersPage;
  isBusy: boolean;
  onPage: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(ordersPage.total / ordersPage.pageSize));

  if (pageCount === 1) {
    return null;
  }

  return (
    <div className="flex items-center gap-2 text-sm text-bolt-elements-textSecondary">
      <button
        type="button"
        className={PANEL_SECONDARY_BUTTON}
        disabled={isBusy || ordersPage.page <= 1}
        onClick={() => onPage(ordersPage.page - 1)}
      >
        Previous
      </button>
      Page {ordersPage.page} of {pageCount}
      <button
        type="button"
        className={PANEL_SECONDARY_BUTTON}
        disabled={isBusy || ordersPage.page >= pageCount}
        onClick={() => onPage(ordersPage.page + 1)}
      >
        Next
      </button>
    </div>
  );
}

/**
 * The game's active subscriptions.
 * @param props - The orders page and the game's products.
 * @returns The card.
 */
function SubscriptionsCard({ ordersPage, products }: { ordersPage: OrdersPage; products: readonly ProductView[] }) {
  return (
    <section className={classNames(PANEL_CARD, 'flex flex-col gap-2')} aria-label="Active subscriptions">
      <h3 className={PANEL_HEADING}>Active subscriptions</h3>
      {ordersPage.subscriptions.length === 0 ? (
        <p className={PANEL_TEXT}>Nobody subscribes yet.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm text-bolt-elements-textPrimary">
          {ordersPage.subscriptions.map((subscription) => (
            <li key={subscription.subscriptionId} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{productNameOf(products, subscription.productId)}</span>
              <span className="font-mono text-xs text-bolt-elements-textTertiary">
                {subscription.discordId ?? NOTHING_MARK}
              </span>
              <span className="text-bolt-elements-textSecondary">until {formatMoment(subscription.activeUntil)}</span>
              {subscription.isTest && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                  Test
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Grant a product by hand, and the grants made by hand with **Take back**.
 * @param props - The tab's props.
 * @returns The card.
 */
function GrantsCard({ products, manualGrants, isBusy, onGrant, onRevoke }: OrdersTabProps) {
  const liveGrants = manualGrants.filter((grant) => grant.revokedAt === null);

  return (
    <section className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label="Grants by hand">
      <h3 className={PANEL_HEADING}>Grant by hand</h3>
      <p className={PANEL_TEXT}>Give a player a product without a payment, e.g. to make up for a problem.</p>
      <GrantForm label="Grant" products={products} isBusy={isBusy} onGrant={onGrant} />
      {liveGrants.length > 0 && (
        <ul className="flex flex-col gap-1.5 text-sm text-bolt-elements-textPrimary">
          {liveGrants.map((grant) => (
            <li key={grant.sourceRef} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">
                {productNameOf(products, grant.productId)} ×{grant.quantity}
              </span>
              <span className="font-mono text-xs text-bolt-elements-textTertiary">
                {grant.discordId ?? NOTHING_MARK}
              </span>
              <span className="text-bolt-elements-textSecondary">{formatMoment(grant.grantedAt)}</span>
              <button
                type="button"
                className={classNames(PANEL_DANGER_BUTTON, 'ml-auto')}
                disabled={isBusy}
                onClick={() => onRevoke(grant)}
              >
                Take back
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Paid orders that matched no checkout or product, each with **Grant** to a chosen player and product.
 * @param props - The tab's props.
 * @returns The card.
 */
function UnmatchedCard({ unmatched, products, isBusy, onResolve }: OrdersTabProps) {
  return (
    <section className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label="Unmatched orders">
      <h3 className={PANEL_HEADING}>Unmatched orders</h3>
      {unmatched.length === 0 ? (
        <p className={PANEL_TEXT}>Every paid order matched a player and a product.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {unmatched.map((order) => (
            <li key={order.id} className="flex flex-col gap-2 rounded-md border border-bolt-elements-borderColor p-3">
              <span className="text-sm text-bolt-elements-textPrimary">
                <span className="font-mono">{order.orderId ?? `#${order.id}`}</span>
                {order.sku && <span className="text-bolt-elements-textSecondary"> · {order.sku}</span>} ·{' '}
                {UNMATCHED_REASON_TEXTS[order.reason] ?? order.reason} · {formatMoment(order.receivedAt)}
              </span>
              <GrantForm
                label="Grant"
                products={products}
                isBusy={isBusy}
                onGrant={(grant) => onResolve(order, grant)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The props of `GrantForm`. */
interface GrantFormProps {
  label: string;
  products: readonly ProductView[];
  isBusy: boolean;
  onGrant: (grant: GrantRequest) => Promise<boolean>;
}

/**
 * A player's Discord id, a product and a quantity, and the button that grants them.
 * @param props - The button's label, the products, and what granting does.
 * @returns The form.
 */
function GrantForm({ label, products, isBusy, onGrant }: GrantFormProps) {
  const fieldIds = { discordId: useId(), productId: useId(), quantity: useId() };
  const [discordId, setDiscordId] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [problem, setProblem] = useState<string | null>(null);

  const grant = async (event: FormEvent) => {
    event.preventDefault();

    const checked = grantOf(discordId, productId, quantity);

    if (checked === null) {
      setProblem(GRANT_INVALID_TEXT);
      return;
    }

    setProblem(null);

    if (await onGrant(checked)) {
      setDiscordId('');
      setQuantity('1');
    }
  };

  return (
    <form className="flex flex-col gap-2" noValidate onSubmit={(event) => void grant(event)}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.discordId} className="text-xs text-bolt-elements-textSecondary">
            Player's Discord id
          </label>
          <input
            id={fieldIds.discordId}
            className={classNames(PANEL_INPUT, 'font-mono')}
            inputMode="numeric"
            autoComplete="off"
            value={discordId}
            onChange={(event) => setDiscordId(event.target.value)}
          />
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.productId} className="text-xs text-bolt-elements-textSecondary">
            Product
          </label>
          <select
            id={fieldIds.productId}
            className={PANEL_INPUT}
            value={productId}
            onChange={(event) => setProductId(event.target.value)}
          >
            <option value="">Choose a product</option>
            {products.map((product) => (
              <option key={product.productId} value={product.productId}>
                {product.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex w-24 flex-col gap-1">
          <label htmlFor={fieldIds.quantity} className="text-xs text-bolt-elements-textSecondary">
            Quantity
          </label>
          <input
            id={fieldIds.quantity}
            className={PANEL_INPUT}
            inputMode="numeric"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </div>
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy}>
          {label}
        </button>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {problem}
        </p>
      )}
    </form>
  );
}
