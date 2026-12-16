/**
 * The product dialog of the Shop section (supabase-game-backend T26, D49): kind, name, ID, description, picture,
 * quantity or period, prices (rows of currency and amount), contents for bundles and packs, and for sale.
 *
 * Also the product rules the shop route checks again on the server (ID pattern, kinds, periods, limits), so both
 * ends hold one copy. A product's ID never changes once it exists; a product that was ever sold cannot be deleted,
 * only taken off sale; changing a subscription's price tells the developer current subscribers keep their old one.
 */
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type {
  ProductContent,
  ProductForm,
  ProductKind,
  ProductPrice,
  ProductView,
  SubscriptionPeriod,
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
import { PRODUCT_KIND_LABELS } from './ProductsTab';

/** Every product kind, in the order the dialog offers them. */
export const PRODUCT_KINDS: readonly ProductKind[] = ['item', 'bundle', 'currency', 'currency_pack', 'subscription'];

/** Every subscription period, in the order the dialog offers them. */
export const SUBSCRIPTION_PERIODS: readonly SubscriptionPeriod[] = ['1 month', '3 months', '1 year'];

/** A product ID, as the kit requires; Xsolla takes it as the SKU. */
export const PRODUCT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** The longest product name, in characters. */
export const MAXIMUM_PRODUCT_NAME_LENGTH = 100;

/** The longest product description, in characters. */
export const MAXIMUM_PRODUCT_DESCRIPTION_LENGTH = 1000;

/** What changing a subscription's price means for the people who already pay (*Screen text*). */
export const SUBSCRIBER_PRICE_TEXT = 'Current subscribers keep their old price.';

/** Why a sold product has no Delete. */
export const SOLD_PRODUCT_TEXT = 'This product was sold, so it stays as a payment record. Take it off sale instead.';

/** Why a product name is refused. */
export const PRODUCT_NAME_INVALID_TEXT = 'Give the product a name of 1 to 100 characters.';

/** Why a product ID is refused. */
export const PRODUCT_ID_INVALID_TEXT =
  'A product ID is 1 to 64 letters, digits, dots, dashes or underscores, e.g. gold-pack.';

/** Why a price list is refused. */
export const PRICES_INVALID_TEXT =
  'Give at least one price: a three-letter currency such as USD once, and an amount above 0 with at most two decimals.';

/** Why a quantity is refused. */
export const QUANTITY_INVALID_TEXT = 'A quantity is a whole number of 1 or more.';

/** Why a bundle's or pack's contents are refused. */
export const CONTENTS_INVALID_TEXT = 'A bundle or pack holds at least one other product, each once, with a quantity.';

/** What a kind of product is, shown under the kind. */
const KIND_HELP: Readonly<Record<ProductKind, string>> = {
  item: 'Bought once or many times; the player owns what they bought.',
  bundle: 'Several products sold together; the player gets each one listed.',
  currency: 'In-game money, sold on its own for a price and in currency packs.',
  currency_pack: 'An amount of virtual currency for a price.',
  subscription: 'Renews until the player stops it; owned while it runs.',
};

/** A currency's three letters. */
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** A whole quantity typed into a field. */
const WHOLE_NUMBER_PATTERN = /^[0-9]{1,7}$/;

/** A money amount typed into a field: digits with at most two decimals. */
const AMOUNT_PATTERN = /^[0-9]{1,6}(\.[0-9]{1,2})?$/;

/** The currency a new price row starts with. */
const DEFAULT_CURRENCY = 'USD';

/** The product dialog's fields as they hold them: numbers are text until checked. */
export interface ProductFormText {
  productId: string;
  kind: ProductKind;
  name: string;
  description: string;
  pictureUrl: string | null;
  quantity: string;
  period: SubscriptionPeriod;
  prices: { currency: string; amount: string }[];
  contents: { productId: string; quantity: string }[];
  isForSale: boolean;
}

/** The result of checking the dialog. */
export type ProductFormCheck = { ok: true; product: ProductForm } | { ok: false; message: string };

/** A new product's fields. */
const NEW_PRODUCT_TEXT: ProductFormText = {
  productId: '',
  kind: 'item',
  name: '',
  description: '',
  pictureUrl: null,
  quantity: '1',
  period: '1 month',
  prices: [{ currency: DEFAULT_CURRENCY, amount: '' }],
  contents: [],
  isForSale: true,
};

/**
 * Whether a kind lists the products it holds.
 * @param kind - The kind.
 * @returns `true` for bundles and currency packs.
 */
export function hasContents(kind: ProductKind): boolean {
  return kind === 'bundle' || kind === 'currency_pack';
}

/**
 * Checks the dialog before anything is sent, as the route and Xsolla will.
 * @param form - What the fields hold.
 * @returns The product to send, or why it is refused.
 */
export function checkProductForm(form: ProductFormText): ProductFormCheck {
  const name = form.name.trim();

  if (name.length === 0 || name.length > MAXIMUM_PRODUCT_NAME_LENGTH) {
    return { ok: false, message: PRODUCT_NAME_INVALID_TEXT };
  }

  if (!PRODUCT_ID_PATTERN.test(form.productId)) {
    return { ok: false, message: PRODUCT_ID_INVALID_TEXT };
  }

  const quantity = form.kind === 'item' ? wholeNumberOf(form.quantity) : 1;

  if (quantity === null) {
    return { ok: false, message: QUANTITY_INVALID_TEXT };
  }

  const prices = pricesOf(form.prices);

  if (prices === null) {
    return { ok: false, message: PRICES_INVALID_TEXT };
  }

  const contents = hasContents(form.kind) ? contentsOf(form.contents, form.productId) : [];

  if (contents === null) {
    return { ok: false, message: CONTENTS_INVALID_TEXT };
  }

  return {
    ok: true,
    product: {
      productId: form.productId,
      kind: form.kind,
      name,
      description: form.description.trim().slice(0, MAXIMUM_PRODUCT_DESCRIPTION_LENGTH),
      pictureUrl: form.pictureUrl,
      quantity,
      period: form.kind === 'subscription' ? form.period : null,
      prices,
      contents,
      isForSale: form.isForSale,
    },
  };
}

/**
 * A product ID suggested from its name: lowercase letters and digits joined by dashes.
 * @param name - The product's name.
 * @returns The suggestion, at most 64 characters.
 */
export function productIdSuggestionOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * A whole number of 1 or more typed into a field.
 * @param text - The field's text.
 * @returns The number, or `null`.
 */
function wholeNumberOf(text: string): number | null {
  const trimmed = text.trim();
  const number = Number(trimmed);

  return WHOLE_NUMBER_PATTERN.test(trimmed) && number >= 1 ? number : null;
}

/**
 * The prices typed into the rows: at least one, each currency once.
 * @param rows - The rows.
 * @returns The prices, or `null` when a row is not one.
 */
function pricesOf(rows: ProductFormText['prices']): ProductPrice[] | null {
  const prices = rows.map((row) => ({ currency: row.currency.trim().toUpperCase(), amount: row.amount.trim() }));
  const currencies = new Set(prices.map((price) => price.currency));
  const isEveryPriceGood = prices.every(
    (price) => CURRENCY_PATTERN.test(price.currency) && AMOUNT_PATTERN.test(price.amount) && Number(price.amount) > 0,
  );

  if (prices.length === 0 || currencies.size !== prices.length || !isEveryPriceGood) {
    return null;
  }

  return prices.map((price) => ({ currency: price.currency, amount: Number(price.amount) }));
}

/**
 * The contents typed into the rows: at least one other product, each once.
 * @param rows - The rows.
 * @param ownProductId - The product being edited, which cannot hold itself.
 * @returns The contents, or `null` when a row is not one.
 */
function contentsOf(rows: ProductFormText['contents'], ownProductId: string): ProductContent[] | null {
  const contents = rows.map((row) => ({ productId: row.productId, quantity: wholeNumberOf(row.quantity) }));
  const productIds = new Set(contents.map((content) => content.productId));
  const isEveryContentGood = contents.every(
    (content) =>
      PRODUCT_ID_PATTERN.test(content.productId) && content.productId !== ownProductId && content.quantity !== null,
  );

  if (contents.length === 0 || productIds.size !== contents.length || !isEveryContentGood) {
    return null;
  }

  return contents.map((content) => ({ productId: content.productId, quantity: content.quantity ?? 1 }));
}

/**
 * The dialog's fields for a product being edited.
 * @param product - The product.
 * @returns The fields.
 */
function formTextOf(product: ProductView): ProductFormText {
  return {
    productId: product.productId,
    kind: product.kind,
    name: product.name,
    description: product.description,
    pictureUrl: product.pictureUrl,
    quantity: String(product.quantity),
    period: product.period ?? '1 month',
    prices: product.prices.map((price) => ({ currency: price.currency, amount: String(price.amount) })),
    contents: product.contents.map((content) => ({ productId: content.productId, quantity: String(content.quantity) })),
    isForSale: product.isForSale,
  };
}

/**
 * Whether two price lists differ, for the subscriber note.
 * @param before - The saved prices.
 * @param after - The typed rows.
 * @returns `true` when any currency or amount changed.
 */
function pricesChanged(before: readonly ProductPrice[], after: ProductFormText['prices']): boolean {
  const beforeText = before.map((price) => `${price.currency}:${Number(price.amount)}`).join('|');
  const afterText = after.map((price) => `${price.currency.trim().toUpperCase()}:${Number(price.amount)}`).join('|');

  return beforeText !== afterText;
}

/** The props of `ProductDialog`. */
interface ProductDialogProps {
  /** The product being edited, or `null` for a new one. */
  editing: ProductView | null;

  /** Every product of the game, for a bundle's or pack's contents. */
  products: readonly ProductView[];
  isBusy: boolean;

  /** Why the last save was refused, shown in the dialog (the section's own message is behind it); or `null`. */
  refusalMessage: string | null;

  /** Saves the product, uploading `picture` first when one was chosen; answers whether it was saved. */
  onSave: (product: ProductForm, create: boolean, picture: File | null) => Promise<boolean>;
  onDelete: (product: ProductView) => void;
  onCancel: () => void;
}

/**
 * The product dialog.
 * @param props - The product being edited and what Save, Delete and Cancel do.
 * @returns The dialog.
 */
export function ProductDialog({
  editing,
  products,
  isBusy,
  refusalMessage,
  onSave,
  onDelete,
  onCancel,
}: ProductDialogProps) {
  const fieldIds = {
    kind: useId(),
    name: useId(),
    productId: useId(),
    description: useId(),
    picture: useId(),
    quantity: useId(),
    period: useId(),
    forSale: useId(),
  };
  const isNew = editing === null;
  const [form, setForm] = useState<ProductFormText>(isNew ? NEW_PRODUCT_TEXT : formTextOf(editing));
  const [isProductIdTouched, setIsProductIdTouched] = useState(!isNew);
  const [picture, setPicture] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const title = isNew ? 'New product' : `Edit ${editing.name}`;
  const contentChoices = products.filter(
    (product) => product.productId !== form.productId && (form.kind === 'bundle' || product.kind === 'currency'),
  );
  const showsSubscriberNote =
    !isNew &&
    editing.kind === 'subscription' &&
    form.kind === 'subscription' &&
    pricesChanged(editing.prices, form.prices);

  const change = <Field extends keyof ProductFormText>(field: Field, value: ProductFormText[Field]) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const changeName = (name: string) => {
    setForm((current) => ({
      ...current,
      name,
      productId: isProductIdTouched ? current.productId : productIdSuggestionOf(name),
    }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();

    const check = checkProductForm(form);

    if (!check.ok) {
      setProblem(check.message);
      return;
    }

    setProblem(null);
    await onSave(check.product, isNew, picture);
  };

  return (
    <div className="overlay-centered fixed inset-0 z-max flex items-start justify-center overflow-y-auto bg-black/40 p-4 md:items-center">
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={classNames(PANEL_CARD, 'flex w-full max-w-2xl flex-col gap-4 shadow-xl')}
        noValidate
        onSubmit={(event) => void save(event)}
      >
        <h3 className={PANEL_HEADING}>{title}</h3>

        <div className="flex flex-col gap-3 sm:flex-row">
          <Field label="Kind" fieldId={fieldIds.kind}>
            <select
              id={fieldIds.kind}
              className={PANEL_INPUT}
              value={form.kind}
              disabled={!isNew}
              onChange={(event) => change('kind', event.target.value as ProductKind)}
            >
              {PRODUCT_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {PRODUCT_KIND_LABELS[kind]}
                </option>
              ))}
            </select>
            <span className="text-xs text-bolt-elements-textTertiary">{KIND_HELP[form.kind]}</span>
          </Field>
          <Field label="Name" fieldId={fieldIds.name}>
            <input
              id={fieldIds.name}
              className={PANEL_INPUT}
              autoComplete="off"
              maxLength={MAXIMUM_PRODUCT_NAME_LENGTH}
              placeholder="Gold pack"
              value={form.name}
              onChange={(event) => changeName(event.target.value)}
            />
          </Field>
          <Field label="Product ID" fieldId={fieldIds.productId}>
            <input
              id={fieldIds.productId}
              className={classNames(PANEL_INPUT, 'font-mono')}
              autoComplete="off"
              readOnly={!isNew}
              placeholder="gold-pack"
              value={form.productId}
              onChange={(event) => {
                setIsProductIdTouched(true);
                change('productId', event.target.value);
              }}
            />
            <span className="text-xs text-bolt-elements-textTertiary">
              {isNew ? 'The game buys it by this ID. It cannot change later.' : 'A product keeps its ID.'}
            </span>
          </Field>
        </div>

        <Field label="Description" fieldId={fieldIds.description}>
          <textarea
            id={fieldIds.description}
            className={classNames(PANEL_INPUT, 'min-h-16')}
            maxLength={MAXIMUM_PRODUCT_DESCRIPTION_LENGTH}
            value={form.description}
            onChange={(event) => change('description', event.target.value)}
          />
        </Field>

        <div className="flex flex-col gap-3 sm:flex-row">
          <Field label="Picture" fieldId={fieldIds.picture}>
            <div className="flex items-center gap-2">
              {form.pictureUrl && picture === null && (
                <img src={form.pictureUrl} alt="" className="h-10 w-10 rounded object-cover" />
              )}
              <input
                id={fieldIds.picture}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="text-sm text-bolt-elements-textSecondary"
                onChange={(event) => setPicture(event.target.files?.[0] ?? null)}
              />
            </div>
            <span className="text-xs text-bolt-elements-textTertiary">
              PNG, JPEG, WebP or GIF, at most 2 MB. Kept in your Supabase Storage.
            </span>
          </Field>
          {form.kind === 'item' && (
            <Field label="Quantity per purchase" fieldId={fieldIds.quantity}>
              <input
                id={fieldIds.quantity}
                className={PANEL_INPUT}
                inputMode="numeric"
                value={form.quantity}
                onChange={(event) => change('quantity', event.target.value)}
              />
            </Field>
          )}
          {form.kind === 'subscription' && (
            <Field label="Renews every" fieldId={fieldIds.period}>
              <select
                id={fieldIds.period}
                className={PANEL_INPUT}
                value={form.period}
                onChange={(event) => change('period', event.target.value as SubscriptionPeriod)}
              >
                {SUBSCRIPTION_PERIODS.map((period) => (
                  <option key={period} value={period}>
                    {period}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>

        <PriceRows rows={form.prices} onChange={(prices) => change('prices', prices)} />
        {showsSubscriberNote && <p className="text-sm text-amber-700 dark:text-amber-300">{SUBSCRIBER_PRICE_TEXT}</p>}
        {hasContents(form.kind) && (
          <ContentRows
            rows={form.contents}
            choices={contentChoices}
            onChange={(contents) => change('contents', contents)}
          />
        )}

        <label htmlFor={fieldIds.forSale} className="flex items-center gap-2 text-sm text-bolt-elements-textPrimary">
          <input
            id={fieldIds.forSale}
            type="checkbox"
            checked={form.isForSale}
            onChange={(event) => change('isForSale', event.target.checked)}
          />
          For sale
        </label>

        {(problem ?? refusalMessage) && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {problem ?? refusalMessage}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy}>
            {isNew ? 'Create product' : 'Save product'}
          </button>
          <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onCancel}>
            Cancel
          </button>
          {!isNew && !editing.everSold && (
            <button
              type="button"
              className={classNames(PANEL_DANGER_BUTTON, 'ml-auto')}
              disabled={isBusy}
              onClick={() => onDelete(editing)}
            >
              Delete product
            </button>
          )}
        </div>
        {!isNew && editing.everSold && <p className={PANEL_TEXT}>{SOLD_PRODUCT_TEXT}</p>}
      </form>
    </div>
  );
}

/** The props of `Field`. */
interface FieldProps {
  label: string;
  fieldId: string;
  children: ReactNode;
}

/**
 * A labelled field of the dialog.
 * @param props - The label, the control's id and the control.
 * @returns The field.
 */
function Field({ label, fieldId, children }: FieldProps) {
  return (
    <div className="flex flex-1 flex-col gap-1">
      <label htmlFor={fieldId} className="text-sm text-bolt-elements-textPrimary">
        {label}
      </label>
      {children}
    </div>
  );
}

/** The props of `PriceRows`. */
interface PriceRowsProps {
  rows: ProductFormText['prices'];
  onChange: (rows: ProductFormText['prices']) => void;
}

/**
 * The prices: one row of currency and amount each, with Add price and Remove.
 * @param props - The rows and what a change does.
 * @returns The rows.
 */
function PriceRows({ rows, onChange }: PriceRowsProps) {
  const changeRow = (index: number, field: 'currency' | 'amount', value: string) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm text-bolt-elements-textPrimary">Prices</legend>
      {rows.map((row, index) => (
        <div key={index} className="grid grid-cols-[6rem_9rem_auto] items-center justify-start gap-2">
          <input
            aria-label={`Currency ${index + 1}`}
            className={classNames(PANEL_INPUT, 'font-mono uppercase')}
            maxLength={3}
            value={row.currency}
            onChange={(event) => changeRow(index, 'currency', event.target.value)}
          />
          <input
            aria-label={`Amount ${index + 1}`}
            className={PANEL_INPUT}
            inputMode="decimal"
            placeholder="4.99"
            value={row.amount}
            onChange={(event) => changeRow(index, 'amount', event.target.value)}
          />
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            aria-label={`Remove price ${index + 1}`}
            onClick={() => onChange(rows.filter((_row, i) => i !== index))}
          >
            <span className="i-ph:x" aria-hidden="true" />
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          className={PANEL_SECONDARY_BUTTON}
          onClick={() => onChange([...rows, { currency: '', amount: '' }])}
        >
          <span className="i-ph:plus" aria-hidden="true" />
          Add price
        </button>
      </div>
    </fieldset>
  );
}

/** The props of `ContentRows`. */
interface ContentRowsProps {
  rows: ProductFormText['contents'];
  choices: readonly ProductView[];
  onChange: (rows: ProductFormText['contents']) => void;
}

/**
 * What a bundle or pack holds: one row of product and quantity each, with Add product and Remove.
 * @param props - The rows, the products to choose from, and what a change does.
 * @returns The rows.
 */
function ContentRows({ rows, choices, onChange }: ContentRowsProps) {
  const changeRow = (index: number, field: 'productId' | 'quantity', value: string) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm text-bolt-elements-textPrimary">Holds</legend>
      {choices.length === 0 && rows.length === 0 && (
        <p className={PANEL_TEXT}>Create the products it holds first (for a pack: the virtual currency).</p>
      )}
      {rows.map((row, index) => (
        <div key={index} className="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
          <select
            aria-label={`Product ${index + 1}`}
            className={PANEL_INPUT}
            value={row.productId}
            onChange={(event) => changeRow(index, 'productId', event.target.value)}
          >
            <option value="">Choose a product</option>
            {choices.map((choice) => (
              <option key={choice.productId} value={choice.productId}>
                {choice.name} ({choice.productId})
              </option>
            ))}
          </select>
          <input
            aria-label={`Quantity ${index + 1}`}
            className={PANEL_INPUT}
            inputMode="numeric"
            value={row.quantity}
            onChange={(event) => changeRow(index, 'quantity', event.target.value)}
          />
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            aria-label={`Remove product ${index + 1}`}
            onClick={() => onChange(rows.filter((_row, i) => i !== index))}
          >
            <span className="i-ph:x" aria-hidden="true" />
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          className={PANEL_SECONDARY_BUTTON}
          disabled={choices.length === 0}
          onClick={() => onChange([...rows, { productId: '', quantity: '1' }])}
        >
          <span className="i-ph:plus" aria-hidden="true" />
          Add product
        </button>
      </div>
    </fieldset>
  );
}
