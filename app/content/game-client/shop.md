# Shop

The shop part lists the game's products, opens Xsolla's Pay Station so the player can buy one, and reads what the
player owns. It needs the Game Backend's **Shop** service, set up with your own Xsolla account in the App Builder's
**Game Services** panel.

```ts
import { shop } from '@codewrx/discord-game-client/shop';
```

Listing products needs no sign-in. Buying and reading what the player owns need a signed-in player who may play the
game (see [Access](/docs/game-client/access)).

## How a purchase works

1. The player presses Buy. `buy(productId)` asks the Game Backend to start a checkout; it answers with the address of
   Xsolla's Pay Station for this purchase.
2. The Pay Station opens over the game (`overlay`, the default) or in a window (`popup`). The player pays there.
3. Xsolla sends its paid message to the Game Backend, which checks it and grants what the product contains.
4. The grant reaches the game within seconds through Supabase Realtime: the client sends `purchased` and
   `entitlementsChanged`. No reload, no polling.

**The game never grants anything itself.** No call of the client can give the player a product: only Xsolla's paid
message does, in the Game Backend. What the Pay Station reports when it closes (`success`, `error`, `closed`) is only
a hint for what to say — unlock the product on `purchased`, never on `success`. A purchase is never kept on the device
and never retried by itself.

No Xsolla script is loaded: the Pay Station is Xsolla's own page, in a frame or a window.

## A product

| Field | What it is |
|---|---|
| `productId` | The product's ID: letters, digits, `_`, `.` and `-`, at most 64 characters (`gold-kart`). |
| `name`, `description` | What the shop shows. |
| `pictureUrl` | The product's picture, or `null`. |
| `kind` | `item` (bought once or in a quantity), `bundle` (several items), `currency` (virtual currency), `currency_pack` (an amount of currency), or `subscription`. |
| `prices` | `{ currency, amount }` rows, e.g. `{ currency: 'USD', amount: '1.99' }`. The amount is text, as Xsolla gives it. |
| `isForSale` | `false` for a product taken off sale: show it as owned or hide it, but `buy` is refused `notForSale`. |

What the player owns is `{ items: [{ productId, quantity }], subscriptions: [{ productId, isActive, activeUntil }] }`.
A bundle or a currency pack is never listed as owned itself: what it contains is. Refunded purchases are taken back.

## `shop(client).listProducts()`

Lists the game's products by name, with their prices. Products taken off sale stay in the list with `isForSale: false`.

## `shop(client).buy(productId, options?)`

Starts a purchase and opens the Pay Station; answers `{ outcome }` once it closes. Call it from the player's click.

| Option | What it does |
|---|---|
| `mode: 'overlay'` | The default. A dimmed layer over the game holds the Pay Station, with a close button; Escape closes it too. No pop-up blocker can stop it. |
| `mode: 'popup'` | A separate window. The client opens it at once, inside the player's click, then sends it to the Pay Station when the checkout answers. |
| `quantity` | How many, 1 to 100. Default 1. A subscription is always 1. |

| Answer | When |
|---|---|
| `ok` `{ outcome: 'success' }` | The Pay Station reported a payment. The product arrives with `purchased` — usually before this answer. |
| `ok` `{ outcome: 'error' }` | The Pay Station reported a failed payment. |
| `ok` `{ outcome: 'closed' }` | The player closed the Pay Station; it reported nothing. A slow payment can still arrive later with `purchased`. |
| `refused` `unavailableInActivity` | The game runs inside a Discord Activity, where the Pay Station cannot open. Nothing opens. |
| `refused` `popupBlocked` | `popup` mode, and the browser blocked the window. Nothing was started. |
| `refused` `productUnknown` | No such product in this game's shop. |
| `refused` `notForSale` | The product is off sale. |
| `refused` `signInRequired` | Nobody is signed in. |
| `refused` `invalidRequest` | A bad product ID or quantity. Nothing is sent. |
| `refused` `notConfigured` | The shop has no Xsolla keys yet, or Xsolla refused the game's API key (the panel's Shop status says which). |
| `refused` `backendOffline` | The developer's online services are offline. |
| `notSent` `serverError` | The Game Backend could not reach Xsolla, or failed. Try again later. |

## `shop(client).owned()`

Reads everything the signed-in player owns in this game. Works inside a Discord Activity too, so a player who bought
on the web keeps what they bought when they play in Discord.

## `shop(client).isOwned(productId)`

`true` for an item with a quantity above zero, or an active subscription. It reads the backend each time: for a whole
shop screen, read `owned()` once and check it yourself.

## `shop(client).isSubscribed(productId)`

`true` while the player's subscription to the product is active and its paid period is not over.

## Events

| Event | When |
|---|---|
| `purchased` `{ productId }` | The Game Backend granted the player a product: a purchase was paid, or you granted it by hand in the panel. |
| `entitlementsChanged` | Anything the player owns in this game changed: a grant, a refund, a subscription renewed or ended. Read `owned()` again. |

The client follows the signed-in player's grants from the first `shop(client)` call; it starts again at every sign-in
and stops at sign-out. Create the shop part early (for example when the game starts) so a purchase made on another
device also shows.

## Test purchases

Until you turn on real payments in the panel, every purchase is a test: the Pay Station is Xsolla's sandbox and takes
only test cards. Test purchases are granted like real ones, so you can try the whole flow. Once real payments are on,
a test purchase grants nothing, and what was bought in tests no longer counts as owned. See
[Testing purchases](/docs/game-client/testing-purchases) and the [go-live checklist](/docs/game-client/go-live-checklist).

## Reasons

| Reason | Message |
|---|---|
| `unavailableInActivity` | *This is not available inside a Discord Activity.* |
| `popupBlocked` | *The browser blocked the window. Allow pop-ups for this page and try again.* |
| `productUnknown` | *That product is not in this game's shop.* |
| `notForSale` | *That product is not for sale right now.* |
| `signInRequired` | *Sign in to use this.* |
| `backendOffline` | *Online features are unavailable right now.* |

## Example

A shop screen — the [Shop screen recipe](/docs/game-client/recipe-shop-screen) explains it:

```ts
// shop-screen.ts — a game's shop screen: list the products with their prices, mark what the player owns, buy on Xsolla's
// Pay Station over the game, and unlock a purchase the moment the Game Backend grants it, without a reload. The Pay
// Station's outcome is only a hint; the `purchased` event is the purchase.

import { createGameClient, type GameClient, type GameClientResult, type Ownership, type ProductView } from "@codewrx/discord-game-client";
import { shop, type PurchaseResult } from "@codewrx/discord-game-client/shop";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/** The game's one client, made from its public settings (`src/config/game-backend.json`). */
const client: GameClient = createGameClient({
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
});

/** The screen's status line. */
const statusLine: HTMLElement = document.querySelector<HTMLElement>("#shop-status") ?? document.createElement("p");

/** The list the products are drawn into. */
const productList: HTMLElement = document.querySelector<HTMLElement>("#products") ?? document.createElement("ul");

/**
 * Writes a product's first price as text, e.g. `1.99 USD`.
 * @param product The product.
 * @returns The price, or an empty text for a product without one.
 */
function priceText(product: ProductView): string {
    const firstPrice: ProductView["prices"][number] | undefined = product.prices[0];
    return firstPrice === undefined ? "" : `${firstPrice.amount} ${firstPrice.currency}`;
}

/**
 * Whether an ownership read shows a product owned: an item with a quantity, or an active subscription.
 * @param ownership What the player owns.
 * @param productId The product's ID.
 * @returns True when owned.
 */
function ownsProduct(ownership: Ownership, productId: string): boolean {
    const ownsItem: boolean = ownership.items.some((item) => item.productId === productId && item.quantity > 0);
    const hasSubscription: boolean = ownership.subscriptions.some((subscription) => subscription.productId === productId && subscription.isActive);
    return ownsItem || hasSubscription;
}

/**
 * Buys a product from the player's click and says what happened. The game unlocks it on `purchased`, not here.
 * @param product The product.
 * @returns Nothing.
 */
async function buyProduct(product: ProductView): Promise<void> {
    if (client.player === null) {
        statusLine.textContent = "Sign in to buy.";
        return;
    }
    const answer: GameClientResult<PurchaseResult> = await shop(client).buy(product.productId);
    if (answer.status !== "ok") {
        // `unavailableInActivity`, `popupBlocked`, `notForSale` … each with a sentence to show.
        statusLine.textContent = answer.message;
        return;
    }
    if (answer.value.outcome === "success") statusLine.textContent = "Payment received. Unlocking…";
    if (answer.value.outcome === "error") statusLine.textContent = "The payment did not go through.";
    // A purchase can still arrive after `closed` (a slow bank): `purchased` unlocks it whenever it does.
    await drawShop();
}

/**
 * Draws one product: name, price, and Buy or Owned.
 * @param product The product.
 * @param isOwned Whether the player owns it.
 * @returns The list item.
 */
function productItem(product: ProductView, isOwned: boolean): HTMLLIElement {
    const item: HTMLLIElement = document.createElement("li");
    item.textContent = `${product.name} — ${priceText(product)} `;
    const buyButton: HTMLButtonElement = document.createElement("button");
    buyButton.textContent = isOwned ? "Owned" : "Buy";
    buyButton.disabled = isOwned || !product.isForSale;
    // Buy runs inside the click, so a Pay Station window may open if the game asks for one.
    buyButton.addEventListener("click", () => void buyProduct(product));
    item.append(buyButton);
    return item;
}

/**
 * Draws the shop: every product, and what the signed-in player owns.
 * @returns Nothing.
 */
async function drawShop(): Promise<void> {
    const productsAnswer: GameClientResult<ProductView[]> = await shop(client).listProducts();
    if (productsAnswer.status !== "ok") {
        statusLine.textContent = productsAnswer.message;
        return;
    }
    const ownedAnswer: GameClientResult<Ownership> | null = client.player === null ? null : await shop(client).owned();
    const ownership: Ownership = ownedAnswer?.status === "ok" ? ownedAnswer.value : { items: [], subscriptions: [] };
    productList.replaceChildren(...productsAnswer.value.map((product) => productItem(product, ownsProduct(ownership, product.productId))));
}

// The Game Backend granted something: unlock it now and redraw. No reload, no polling.
client.on("purchased", ({ productId }) => {
    statusLine.textContent = `Unlocked ${productId}!`;
});
client.on("entitlementsChanged", () => void drawShop());
client.on("signedIn", () => void drawShop());

/** The screen's sign-in button. */
document.querySelector<HTMLButtonElement>("#sign-in")?.addEventListener("click", () => void signIn(client).withDiscord());

void drawShop();
```
