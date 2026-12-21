# Recipe: a shop screen

A shop screen that lists the game's products with their prices, marks what the player owns, opens Xsolla's Pay Station
over the game when the player presses Buy, and unlocks the product the moment the Game Backend grants it — without a
reload. It uses [`shop(client)`](/docs/game-client/shop).

## 1. Set up the shop in the App Builder

1. Open the project, choose **Game Services** in the ⋯ project menu and set up the Game Backend if it is not set up yet.
2. In **Shop**, follow the Xsolla checklist: your own Xsolla account, a project, an API key, and the payment address
   the panel shows. The shop starts in test mode.
3. In **Products**, add what the game sells — for example an item `gold-kart` for 1.99 USD and a bundle
   `starter-pack` holding `gold-kart` and 500 of a currency `coins`. The panel creates them in Xsolla too.

## 2. List, buy, unlock

- **List** with `listProducts()`. Read `owned()` once for a signed-in player and mark what they own; a product with
  `isForSale: false` cannot be bought.
- **Buy** with `buy(productId)` from the player's click. The Pay Station opens over the game. Its answer says what to
  tell the player (`success`, `error`, `closed`), or why nothing opened (`unavailableInActivity` in a Discord Activity,
  `notForSale` …) with a sentence to show.
- **Unlock** on `purchased`, and redraw on `entitlementsChanged` — that is also how a refund takes a product back.
  Never unlock on `success`: only the Game Backend's grant counts.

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

## Testing it

- In test mode, buy `gold-kart` with one of Xsolla's test cards: the screen says *Unlocked gold-kart!* and the button
  turns to Owned, without a reload.
- Close the Pay Station without paying: nothing changes.
- Refund the order in Xsolla: the button turns back to Buy.
- Open the game inside a Discord Activity and press Buy: the screen shows *This is not available inside a Discord
  Activity.*, and what was bought on the web still shows as Owned.

[Testing purchases](/docs/game-client/testing-purchases) lists more to try; the [go-live checklist](/docs/game-client/go-live-checklist) is
what to check before real payments.
