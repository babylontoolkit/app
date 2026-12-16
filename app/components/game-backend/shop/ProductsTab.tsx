/**
 * The Shop section's Products tab: the game's products read live from its Supabase, each with its kind, prices,
 * whether it is for sale, and — when Xsolla and Supabase disagree — the reason and **Fix** (D49). **Bring in products
 * from Xsolla** imports what was made in Xsolla by hand.
 *
 * Also the shop's shared formatting (money, moments, kinds), copied in spirit from the server console's
 * `paymentsFormat.ts`, never imported from it.
 */
import type { ProductKind, ProductPrice, ProductView } from '~/routes/api.projects.$projectId.backend.shop';
import { classNames } from '~/utils/classNames';
import {
  PANEL_CARD,
  PANEL_HEADING,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';

/** What a cell shows for a value that does not exist. */
export const NOTHING_MARK = '—';

/** The locale money is shown in; the browser's own when absent. */
const DISPLAY_LOCALE: string | undefined = undefined;

/** How each kind of product reads. */
export const PRODUCT_KIND_LABELS: Readonly<Record<ProductKind, string>> = {
  item: 'One-time item',
  bundle: 'Bundle',
  currency: 'Virtual currency',
  currency_pack: 'Currency pack',
  subscription: 'Subscription',
};

/**
 * An amount with its currency ("$4.99", "€12.50"); an unknown currency falls back to the number and the code.
 * @param amount - The amount, or `null`.
 * @param currency - The ISO 4217 code, or `null`.
 * @returns The text, or the dash for no amount.
 */
export function formatAmount(amount: number | null, currency: string | null): string {
  if (amount === null || !Number.isFinite(amount)) {
    return NOTHING_MARK;
  }

  const numberText = amount.toLocaleString(DISPLAY_LOCALE, { maximumFractionDigits: 2 });

  if (currency === null || currency.trim() === '') {
    return numberText;
  }

  const currencyCode = currency.trim().toUpperCase();

  try {
    return new Intl.NumberFormat(DISPLAY_LOCALE, {
      style: 'currency',
      currency: currencyCode,
      currencyDisplay: 'narrowSymbol',
    }).format(amount);
  } catch {
    return `${numberText} ${currencyCode}`;
  }
}

/**
 * A product's prices, joined ("$4.99 · €4.49").
 * @param prices - The prices.
 * @returns The text, or the dash for none.
 */
export function formatPrices(prices: readonly ProductPrice[]): string {
  if (prices.length === 0) {
    return NOTHING_MARK;
  }

  return prices.map((price) => formatAmount(price.amount, price.currency)).join(' · ');
}

/**
 * A date and time in the browser's language.
 * @param isoTime - The ISO time, or `null`.
 * @returns The text, or the dash for none.
 */
export function formatMoment(isoTime: string | null): string {
  if (isoTime === null) {
    return NOTHING_MARK;
  }

  const date = new Date(isoTime);

  return Number.isNaN(date.getTime()) ? isoTime : date.toLocaleString();
}

/**
 * The kind of a product as the list shows it ("One-time item ×100", "Subscription · every 1 month").
 * @param product - The product.
 * @returns The text.
 */
export function productKindText(product: Pick<ProductView, 'kind' | 'quantity' | 'period'>): string {
  const label = PRODUCT_KIND_LABELS[product.kind];

  if (product.kind === 'item' && product.quantity > 1) {
    return `${label} ×${product.quantity.toLocaleString()}`;
  }

  if (product.kind === 'subscription' && product.period !== null) {
    return `${label} · every ${product.period}`;
  }

  return label;
}

/** The props of `ProductsTab`. */
interface ProductsTabProps {
  products: readonly ProductView[];
  isBusy: boolean;
  onNew: () => void;
  onEdit: (product: ProductView) => void;
  onFix: (product: ProductView) => void;
  onImport: () => void;
}

/**
 * The game's products, with New product, Bring in products from Xsolla, Edit and Fix.
 * @param props - The products and what each button does.
 * @returns The tab.
 */
export function ProductsTab({ products, isBusy, onNew, onEdit, onFix, onImport }: ProductsTabProps) {
  return (
    <section className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label="Products">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={PANEL_HEADING}>Products</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onImport}>
            <span className="i-ph:download-simple" aria-hidden="true" />
            Bring in products from Xsolla
          </button>
          <button type="button" className={PANEL_PRIMARY_BUTTON} disabled={isBusy} onClick={onNew}>
            <span className="i-ph:plus" aria-hidden="true" />
            New product
          </button>
        </div>
      </div>
      <p className={PANEL_TEXT}>
        Each product is made in Xsolla and in your Supabase together, so you never create it in Xsolla by hand.
      </p>
      {products.length === 0 ? (
        <p className={PANEL_TEXT}>No products yet. Add one, or bring in the ones you made in Xsolla.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-bolt-elements-textTertiary">
                <th className="py-1.5 pr-3 font-medium">Product</th>
                <th className="py-1.5 pr-3 font-medium">Kind</th>
                <th className="py-1.5 pr-3 font-medium">Price</th>
                <th className="py-1.5 pr-3 font-medium">For sale</th>
                <th className="py-1.5 pr-3 font-medium">Xsolla</th>
                <th className="py-1.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {products.map((product) => (
                <ProductRow
                  key={product.productId}
                  product={product}
                  isBusy={isBusy}
                  onEdit={() => onEdit(product)}
                  onFix={() => onFix(product)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The props of `ProductRow`. */
interface ProductRowProps {
  product: ProductView;
  isBusy: boolean;
  onEdit: () => void;
  onFix: () => void;
}

/**
 * One product of the list: picture, name and ID, kind, prices, for sale, and its sync state with **Fix**.
 * @param props - The product and its buttons.
 * @returns The row.
 */
function ProductRow({ product, isBusy, onEdit, onFix }: ProductRowProps) {
  const isOutOfStep = product.syncState === 'out_of_step';

  return (
    <tr className="border-t border-bolt-elements-borderColor align-top text-bolt-elements-textPrimary">
      <td className="py-2 pr-3">
        <div className="flex items-center gap-2">
          {product.pictureUrl ? (
            <img src={product.pictureUrl} alt="" className="h-8 w-8 rounded object-cover" />
          ) : (
            <span
              className="i-ph:package flex h-8 w-8 shrink-0 text-lg text-bolt-elements-textTertiary"
              aria-hidden="true"
            />
          )}
          <div className="flex flex-col">
            <span className="font-medium">{product.name}</span>
            <span className="font-mono text-xs text-bolt-elements-textTertiary">{product.productId}</span>
          </div>
        </div>
      </td>
      <td className="py-2 pr-3">{productKindText(product)}</td>
      <td className="py-2 pr-3">{formatPrices(product.prices)}</td>
      <td className="py-2 pr-3">{product.isForSale ? 'Yes' : 'No'}</td>
      <td className="py-2 pr-3">
        {isOutOfStep ? (
          <div className="flex flex-col items-start gap-1">
            <span className="text-amber-700 dark:text-amber-300">Out of step: {product.syncReason ?? 'unknown'}</span>
            <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onFix}>
              Fix
            </button>
          </div>
        ) : (
          <span className="text-bolt-elements-textSecondary">In step</span>
        )}
      </td>
      <td className="py-2 text-right">
        <button
          type="button"
          className={PANEL_SECONDARY_BUTTON}
          disabled={isBusy}
          onClick={onEdit}
          aria-label={`Edit ${product.name}`}
        >
          Edit
        </button>
      </td>
    </tr>
  );
}
