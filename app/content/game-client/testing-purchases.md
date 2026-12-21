# Testing purchases

A new shop starts in **test mode** and stays there until you turn on real payments. In test mode you can buy every
product with Xsolla's test cards, watch it arrive in the game and refund it, without moving any money.

## What test mode does

- The Pay Station opens in Xsolla's sandbox. It takes only Xsolla's
  [test cards](https://developers.xsolla.com/doc/pay-station/testing/test-cards/); a real card is refused.
- Every order is marked as a test. Tests are granted like real purchases, so the game unlocks the product, sends
  `purchased` and shows it in `owned()`.
- Tests never count as sales: the panel's totals leave them out, and **Players** counts only real purchases.
- When you turn on real payments, a test purchase grants nothing any more, and what players bought in tests stops
  counting as owned. Nobody keeps an item nobody paid for.

## Before the first test

1. Open the project, choose **Game Services** in the ⋯ project menu, open **Shop**, and follow its Xsolla checklist: open an Xsolla account, create
   a project, create an API key and paste it with the project ID, put the payment address the panel shows into
   Xsolla, and paste Xsolla's secret for it back into the panel. Each step ticks itself once it works.
2. Add a product in **Products** — for example an item `gold-kart` for 1.99 USD. The panel creates it in Xsolla too.
3. Make sure the game creates `shop(client)` when it starts and listens to `purchased` (see the
   [Shop screen recipe](/docs/game-client/recipe-shop-screen)).

## Buy, see, refund

1. Run the game, sign in, and press Buy. The Pay Station opens over the game.
2. Pay with a test card. The game shows the product within seconds — before or right after the Pay Station closes —
   without a reload.
3. In the panel's **Orders**, the order is listed as a test.
4. Refund it in Xsolla's Publisher Account (the order's **Refund** link in the panel opens it). Xsolla tells the Game
   Backend, the product is taken back, and the game gets `entitlementsChanged`; `owned()` no longer lists it.

## Things worth trying

| Try | What you should see |
|---|---|
| Close the Pay Station without paying. | `buy` answers `{ outcome: 'closed' }`; nothing is granted. |
| Use Xsolla's test card for a declined payment. | `{ outcome: 'error' }`; nothing is granted. |
| `buy(productId, { mode: 'popup' })` with pop-ups blocked. | `refused` `popupBlocked`; no order is started. |
| Open the game as a Discord Activity and press Buy. | `refused` `unavailableInActivity`; `owned()` still shows what the player bought on the web. |
| Buy a bundle or a currency pack. | Everything it contains is granted, times the quantity. |
| Take a product off sale. | It stays listed with `isForSale: false`; `buy` is refused `notForSale`. |
| Buy on one device while the game is open on another. | Both get `purchased`. |

## When a test purchase does not arrive

- **The panel's Shop status names the last message and the last failure.** *Xsolla's messages are being refused* means
  the payment address secret in the panel is not the one Xsolla uses: paste it again.
- **No message at all**: the payment address in Xsolla is not the one the panel shows, or the Supabase project is
  paused (a free Supabase project pauses after a week without use, and records no payments while paused).
- **The order is under Unmatched orders**: Xsolla sent a payment the Game Backend could not link to a checkout or a
  product. Grant it by hand from there.
- **The game shows nothing until it reloads**: the game did not create `shop(client)` before the purchase, or the
  Supabase project's Realtime is turned off. `owned()` is right either way.
