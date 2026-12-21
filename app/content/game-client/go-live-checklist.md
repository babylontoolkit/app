# Go-live checklist

Turn on real payments only when every line below is true. The panel's **Turn on real payments** button checks the
keys, the products and the payment address itself, and warns about a free Supabase plan — this page covers the rest.

## Your Xsolla account

- [ ] Xsolla's agreement is signed in the Publisher Account. Without it, Xsolla does not take real payments.
- [ ] The game's API key works (the Shop checklist shows it ticked). Use a key **limited to this project**; only a
      shop with subscriptions needs a **company-wide** key, because Xsolla's subscription checkout has no project in
      its address.
- [ ] Xsolla's payment address is the one the panel shows, and its secret is pasted back in the panel. The Shop status
      shows a recent message and no failure.

## Your products

- [ ] Every product the game sells exists in the panel's **Products**, with the right prices, and none is marked
      *out of step* (press **Fix** on one that is).
- [ ] Bundles and currency packs list what they contain.
- [ ] Every product ID the game's code uses is in the list. A product that is not is refused `productUnknown`.
- [ ] A subscription's price is the one you want: when you change it later, current subscribers keep their old price.

## Your game

- [ ] The game creates `shop(client)` when it starts, and unlocks products on `purchased` — never on the Pay Station's
      `success` outcome.
- [ ] The game reads `owned()` at start and after `entitlementsChanged`, so a refund takes the product back.
- [ ] The game shows `answer.message` for every refusal, including `unavailableInActivity` inside a Discord Activity
      and `popupBlocked` if it uses `popup` mode.
- [ ] Nothing the player bought is kept in `localStorage` or in a save: ownership always comes from `owned()`.

## Your sign-in

- [ ] Your own domain is in **Game Services ▸ Sign-in**. A game published on `codewrx.games` is on the list by itself; a
      game on any other address signs players in only after you add that address there.

## Your Game Backend

- [ ] The Supabase project is on a paid plan, or you accept that a free project pauses after a week without use and
      records no payments while paused.
- [ ] Your codewrx plan is active. If it ends, the game's online services keep running for 14 days, then go offline
      until you renew. Xsolla keeps charging subscribers while your services are offline — stop their subscriptions
      in Xsolla if that happens.
- [ ] You made at least one test purchase and one refund end to end (see [Testing purchases](/docs/game-client/testing-purchases)).

## Turning it on

1. In **Shop → Status**, press **Turn on real payments**, read the checks and confirm.
2. From now on the Pay Station takes real cards. Test purchases made before grant nothing any more and no longer
   count as owned, so testers lose what they bought in tests.
3. Make one real purchase of a cheap product, check it arrives in the game and in **Orders** as a real order, then
   refund it in Xsolla.
4. Watch **Unmatched orders** for the first days: a payment listed there was paid but could not be linked to a
   product. Grant it by hand.
