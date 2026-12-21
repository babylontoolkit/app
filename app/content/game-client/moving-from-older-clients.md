# Moving from the older clients

Before the Discord Game Client, a game kept its leaderboards and its shop on its game server and talked to them with two
toolkit classes: `LeaderboardClient` and `PaymentsClient` — `TOOLKIT.LeaderboardClient` and `TOOLKIT.PaymentsClient`
in the Babylon Toolkit (ESM: `@babylonjs-toolkit/next/leaderboardclient` and `/paymentsclient`), and the same two
classes in the ThreeToolkit (`@threejs-toolkit/next/leaderboardclient`, `/paymentsclient` or `/networking`). Both left
both toolkits together — the ThreeToolkit in version 2.0.0, the Babylon Toolkit in its next release — and version
2.0.0 of the game server no longer has leaderboards or payments. The Discord Game Client's [leaderboards](/docs/game-client/leaderboards)
and [shop](/docs/game-client/shop) parts replace them, for every engine.

This page moves every call, one by one.

## Before you move

- **A game already published keeps working.** It carries its own copy of the older clients in its build, and that
  copy keeps talking to the game server until the server is upgraded to 2.0.0. Move the game, publish it, then
  upgrade the server.
- **Bring the data over first.** The game server's admin console or command line exports the game's boards, seasons,
  scores, products, paid orders and what each player owns to one file; open that file in the App Builder's
  **Game Services** panel. Players find their scores and purchases again when they sign in with the same Discord account.
- **Set up the services.** Turn on **Leaderboards** and **Shop** in the **Game Services** panel, and give the shop your
  Xsolla keys there. Without them every call answers `refused` `notConfigured`.

## What changed for every call

| | Older clients | Discord Game Client |
|---|---|---|
| Where the calls go | The game server's `/game-server/leaderboards/` and `/game-server/payments/` addresses. | The game's Game Backend. No game server needed. |
| Creating it | One object per service: `new LeaderboardClient({ serverUrl, authToken, gameId })`, `new PaymentsClient({ serverUrl, authToken, gameId })`. | One client for the whole game, made from its settings: `createGameClient(gameBackend)`, then `leaderboards(client)` and `shop(client)`, which share its sign-in. See [Start here](/docs/game-client/start-here). |
| Game ID | An option of each object. Optional; an invalid ID was logged and left out. | The `gameId` setting in `src/config/game-backend.json`. Required: without it every call answers `notConfigured`. |
| Sign-in | An anonymous player key kept on the device, or the game server's token passed in with `authToken` or `setAuthToken(token)`. | Discord sign-in with the [sign-in part](/docs/game-client/sign-in). Reading boards and listing products need nobody signed in; posting, `aroundMe`, `mine`, `buy` and `owned` need a signed-in player. There are no anonymous players and no token to pass. |
| Answers | Leaderboard reads: `{ status: 'ok', value }`. Payments: `{ status: 'ok', ...fields }`, the fields spread on the answer. `submit`: `sent`, `queued` or `refused`. Not sent: `{ status: 'notSent', message }`. | Every call: `{ status: 'ok', value }`, `{ status: 'refused', reason, message }` or `{ status: 'notSent', cause, message }`, with `cause` `offline`, `timeout` or `serverError`. Nothing throws. |
| Reasons | Each client had its own (`authRequired`, `authRefused`, `banned`, `unknownBoard`, `metadataTooLarge`, `checkoutFailed` …). | One list for every part, with a message to show the player. See [Start here](/docs/game-client/start-here#every-call-answers-one-of-three-ways). |

So code that read a payments answer's fields straight off the answer now reads them from `value`:

```ts
// Before
const products = await payments.listProducts();
if (products.status === 'ok') showProducts(products.products);

// After
const products = await shop(client).listProducts();
if (products.status === 'ok') showProducts(products.value);
```

## Leaderboards

```ts
import { leaderboards } from '@codewrx/discord-game-client/leaderboards';
```

| Older call | Discord Game Client | What changed |
|---|---|---|
| `submit({ scores, gameMode, sessionName, durationMs })` | `leaderboards(client).post(boardId, score, metadata?)` | One board per call: post each score of the old `scores` list on its own. Boards have no variants any more: make one board per variant (`lap-time-harbor`, `lap-time-desert`). Anything worth keeping with the score — the game mode, the run's length, the kart — goes in `metadata`, a plain object of at most 2 KB. The answer is `ok` `{ rank, queued }` instead of `sent` with a `results` list, or `queued`. A board only the server may post to is now a **Competitive** board: `post` is refused `competitiveBoard`, and the game server confirms those scores (see [Leaderboards](/docs/game-client/leaderboards#competitive-boards-send-the-match-result-to-your-game-server)). |
| `flushPending()` | `leaderboards(client).flushPendingScores()` | Answers `{ status: 'ok', value: <count> }` instead of a bare count. It also runs by itself when the player signs in. Kept scores belong to the player who posted them. |
| `pendingCount` | — | No count is shown; `flushPendingScores()` tells how many were sent. |
| `listBoards()` | `leaderboards(client).listBoards()` | Board fields: `displayName` → `name`; `sortOrder` `higherIsBetter` / `lowerIsBetter` → `high` / `low`; `scoreFormat` `integer` / `points` → `number`, `timeMilliseconds` → `time`; `keepPolicy` → `keep`, with `sum` → `total`; `currentSeasonId` → `season`. `dimensions`, `description`, `currentSeasonStartedAt` and `nextResetAt` are gone; `kind`, `reset`, `minimumScore` and `maximumScore` are new. |
| `listSeasons(boardId)` | — | The board's `season` is the current season's number; every smaller number is an earlier season. Read one with `top(boardId, { season })`. |
| `getTop(boardId, { variant, seasonId, offset, limit })` | `leaderboards(client).top(boardId, { limit, season })` | The value is the list of entries itself, not a page with `total` and `offset`. `limit` is 1 to 100 (default 10); there is no `offset`. No variant: read the variant's own board. |
| `getAroundMe(boardId, variant, window, seasonId)` | `leaderboards(client).aroundMe(boardId, { window })` | The current season only. `window` is 1 to 25 (default 5). Needs a signed-in player. The value is the list of entries, empty when the player has no score there, instead of a page with `playerRank`: the player's own entry is the one whose `playerId` is `client.player.playerId`. |
| `getMyEntries(targets)` | `leaderboards(client).mine(boardId)` | One board per call, current season. The value is the player's entry, or `null`. |
| `getPlayersEntries(boardId, playerIds, variant, seasonId)` | — | No call reads chosen players. Read `top(boardId, { limit: 100 })` and pick the players by `playerId`. |
| `getPlayer()` | `client.player`, or `profile(client).read()` | The player is the signed-in Discord account: `{ playerId, displayName, avatarUrl }`, with `playerId` `discord:<Discord id>`. |
| `setDisplayName(displayName)` | — | The name shown on the boards is the player's Discord name. The game does not set it. |
| `deleteMyData()` | `profile(client).deleteMyAccount()` | Deletes the player's account and everything the game keeps about them, scores included, then signs out. It answers nothing, not a count of deleted entries. See [Profile](/docs/game-client/profile). |
| `forgetPlayerKey()`, `playerKey` | `signIn(client).signOut()` | There is no device key: signing out is how a player stops being the one who posts. |
| `setAuthToken(token)` | — | The Discord Game Client signs in by itself. |
| `gameId`, `httpEndpoint`, `toHttpEndpoint(serverUrl)` | `client.settings.gameId` | There is no game server address to work out. |

An entry was `{ rank, playerId, displayName, avatar, score, metadata, trustLevel, submittedAt, achievedAt }`; it is now
`{ rank, playerId, displayName, avatarUrl, score, achievedAt }`. `avatarUrl` is the picture's full address, not a
Discord avatar hash.

A race-end post, before and after:

```ts
// Before
const scores = new LeaderboardClient({ serverUrl: 'wss://game.example.com', authToken, gameId: 'my-kart-racer' });
const result = await scores.submit({
  gameMode: 'race',
  durationMs: 61250,
  scores: [{ boardId: 'lap-time', variant: { track: 'harbor' }, score: 61250, metadata: { kart: 'red' } }],
});
if (result.status === 'sent') showRank(result.response.results[0].rank);

// After
const answer = await leaderboards(client).post('lap-time-harbor', 61250, { kart: 'red', gameMode: 'race' });
if (answer.status === 'ok' && !answer.value.queued) showRank(answer.value.rank);
```

## Shop

```ts
import { shop } from '@codewrx/discord-game-client/shop';
```

| Older call | Discord Game Client | What changed |
|---|---|---|
| `listProducts()` | `shop(client).listProducts()` | The value is the list of products, not `{ gameId, products }` spread on the answer. Product fields: `displayName` → `name`; `description`, `pictureUrl`, `prices` and `isForSale` are new; `kind` adds `bundle`, `currency` and `currency_pack`. |
| `startCheckout(productId)`, then `openPayStation(checkout, { mode })` | `shop(client).buy(productId, { mode, quantity })` | One call does both, from the player's click. The game never sees the checkout or its token. `mode` is still `overlay` (the default) or `popup`; `quantity` (1 to 100) is new. The answer is `ok` `{ outcome }`, with `outcome` `success`, `error` or `closed` — still a hint, never a grant. `popupBlocked` and `unavailableInActivity` are unchanged; `checkoutFailed` is now `notSent` `serverError`, or `refused` `notConfigured` when the shop's Xsolla keys are missing or wrong; `notForSale` is new. |
| `closePayStation()`, `isPayStationOpen` | — | The Pay Station closes from its own close button or Escape, and `buy` resolves then: the game knows it is open from its own call to `buy`. |
| `readEntitlements()` | `shop(client).owned()` | The value is `{ items: [{ productId, quantity }], subscriptions: [{ productId, isActive, activeUntil }] }`. `playerId`, `gameId` and a subscription's `status` are gone; `expiresAt` is now `activeUntil`. A bundle or a currency pack is listed by what it contains. |
| `entitlements` | — | Keep the last `owned()` value yourself. |
| `isOwned(productId)` | `shop(client).isOwned(productId)` | Now asks the backend each time and answers `{ status: 'ok', value: true or false }` instead of a plain `true` or `false` from the last read. For a whole shop screen, read `owned()` once and check it yourself. |
| `isActive(productId)` | `shop(client).isSubscribed(productId)` | Renamed, and asks the backend each time, like `isOwned`. |
| `onChanged(listener)` | `client.on('entitlementsChanged', listener)`, and `client.on('purchased', listener)` | The event carries no entitlements: call `owned()` again in the listener. `purchased` (`{ productId }`) is new: unlock the product there. Both still return a function that stops listening. Create the shop part early, so grants are followed from the start. |
| `setHubConnection(room)`, the `hubConnection` option | — | Grants reach the game by themselves within seconds, through the Game Backend. No room to pass, no `payments:changed` message. |
| `isDiscordActivityLaunch()` | — | `buy` answers `refused` `unavailableInActivity` by itself inside a Discord Activity; `owned()` works there. |
| `setAuthToken(token)` | — | The Discord Game Client signs in by itself. |
| `gameId`, `httpEndpoint`, `toHttpEndpoint(serverUrl)` | `client.settings.gameId` | There is no game server address to work out. |
| `dispose()` | `client.dispose()` | Ends the whole client, every part with it. |

A buy button, before and after:

```ts
// Before
const payments = new PaymentsClient({ serverUrl: 'wss://game.example.com', authToken, gameId: 'my-kart-racer' });
payments.onChanged(() => refreshShop());
buyButton.onclick = async () => {
  const checkout = await payments.startCheckout('gold-kart');
  if (checkout.status === 'ok') await payments.openPayStation(checkout, { mode: 'overlay' });
};

// After
client.on('purchased', ({ productId }) => unlock(productId));
client.on('entitlementsChanged', () => refreshShop());
buyButton.onclick = async () => {
  const answer = await shop(client).buy('gold-kart');
  if (answer.status === 'refused') showMessage(answer.message);
};
```

## Next

- [Leaderboards](/docs/game-client/leaderboards) and [Recipe: a leaderboard screen](/docs/game-client/recipe-leaderboard-screen).
- [Shop](/docs/game-client/shop) and [Recipe: a shop screen](/docs/game-client/recipe-shop-screen).
- [Sign-in](/docs/game-client/sign-in) — the sign-in the older clients did not need.
