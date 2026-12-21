# codewrx Game Backend kit

What the App Builder installs into a developer's own Supabase project when they set up a Game Backend
(supabase-game-backend plan, D30–D36). The App Builder ships this folder inside its build through
`app/lib/.server/game-backend/kit-manifest.ts` (`?raw` imports); setup never reads it from disk.

## Layout

| Path | What it is |
|---|---|
| `sql/000_extensions.sql` | `pg_cron`, `pg_net`, `supabase_vault` (Supabase only) |
| `sql/010_core.sql` | Schemas `codewrx` / `codewrx_private`, the core tables, guards, the access-token hook, the pass, player calls |
| `sql/020_access.sql` | Who can play: play modes, the Discord Invite Only list, `can_play`, the real `require_play` |
| `sql/030_saves.sql` | Cloud saves (`saves`, the four `codewrx.save_*` calls) and the Players section's service functions |
| `sql/040_leaderboards.sql` | Leaderboards: boards, seasons, scores, hidden players, score keys; the player reads and posts, the score relay's service functions and the Leaderboards section's |
| `sql/055_shop_admin.sql` | The shop's admin service functions (T24): products as the panel edits them (`admin_save_product` / `admin_delete_product` with `check_only`, `admin_mark_out_of_step`, `admin_set_in_step`), `admin_orders`, `grant_manually` / `revoke_manually` / `resolve_unmatched`, `live_payment_checks`, `set_live_payments` |
| `sql/070_codewrx_sign_in.sql` | CODEWRX sign-in statements (codewrx-player-services D21): `sign_in_statements` keeps each used nonce for a day, and `use_sign_in_statement(nonce)` answers `true` only the first time |
| `sql/090_schedule.sql` | The `codewrx-pass` cron job (Supabase only, always the last file) |
| `functions/codewrx/` | The `codewrx` Edge Function: `index.ts` (the only file that touches `Deno`), `router.ts`, `answers.ts`, `environment.ts`, `postgrest.ts`, `auth-admin.ts`, `pass.ts`, `discord-accounts.ts` (the account of a Discord id, shared by the two sign-ins below), `activity-sign-in.ts`, `codewrx-sign-in.ts`, `account.ts`, `scores.ts`, the shop's `xsolla-*.ts` and `shop.ts`, and its admin routes `admin-products.ts` (products in Xsolla and the database together, D49) and `admin-orders.ts` (keys, orders, grants, real payments) |

## Rules every kit file keeps

- **Only two schemas.** Players call functions in `codewrx`; every table and every service-only function lives in
  `codewrx_private`, which `anon` and `authenticated` cannot use. Nothing is created in `public`.
- **Idempotent.** Setup applies every file on every run: `create … if not exists`, `create or replace`, guarded
  `alter`, `on conflict do nothing`. A file never drops, renames or rewrites a developer's object or a kit row.
- **Every function** is `security definer set search_path = ''`, uses fully qualified names, and checks its own
  caller. Errors are `raise exception using message = '<snake_case code>', errcode = 'P0001'`.
- **Player calls start with `codewrx_private.require_online()`** (or `require_play`), except `delete_my_account`,
  Xsolla messages, admin read/export routes and the pass route (D58).
- **The player id** (`codewrx_player = 'discord:<id>'`) comes only from `auth.identities` or the `app_metadata` the
  Activity sign-in and the CODEWRX sign-in write — never from `user_metadata`.

## Who can play (`020_access.sql`)

Each game has one `play_mode` in `codewrx_private.games`: `anyone` (the default — sign-in only for what needs an
account), `discord_player` (any signed-in Discord account) or `discord_invite_only` (only accounts on that game's
own list in `codewrx_private.invite_entries`; lists are never shared between games).

- `codewrx.can_play(game_id)` (anon and players) answers `{ allowed, mode, reason, tried_username }` and never
  raises for a refusal. Reasons: `backend_offline` (checked first — an unverifiable list refuses), `not_found`,
  `sign_in_required` (only in the two sign-in modes), `not_on_invite_list` (with the username tried).
- `codewrx_private.require_play(game_id)` raises the same reason, then still requires a sign-in in `anyone` mode,
  so every player call that writes holds the mode in the database. `delete_my_account` does not use it.
- Usernames are normalised like the game server's `normalizeDiscordUsername` (whitespace and a leading `@` or
  `#1234` dropped, lower case, at most 32). A listed username's first sign-in locks the entry to that Discord id;
  a rename keeps access, another account with the old name is refused. In a read-only transaction the entry is
  let in without locking, and the next writing call locks it.
- Panel service functions: `set_play_mode(game_id, mode)` → `{ mode, listSize }`, `invite_list(game_id)`,
  `invite_add(game_id, username, note)` (adds, or updates the note), `invite_remove(game_id, username)` →
  `{ removed }`, `invite_free(game_id, username)` → `{ freed }` (clears the lock).

## Saves (`030_saves.sql`)

Each player has named slots per game in `codewrx_private.saves` (`slot` matches `^[A-Za-z0-9_-]{1,64}$`), private to
them. Every player call starts with `require_play`, so offline and Discord Invite Only refuse here too.

- `codewrx.save_write(game_id, slot, data, expected_revision)` answers the slot `{ slot, data, revision, updatedAt }`.
  `expected_revision` is the revision last read, `null` for a new slot; anything else (including `null` for a slot
  that exists) raises `save_conflict` with `detail` = `{ "stored": <slot or null> }` as JSON. Over the game's
  `max_save_bytes` (bytes of `data::text`), or a new slot past `max_save_slots` → `limit_reached`.
- `save_read(game_id, slot)` (`not_found` when missing), `save_list(game_id)` →
  `[{ slot, revision, updatedAt, sizeBytes }]`, `save_delete(game_id, slot)` → `{ removed }`.
- Panel service functions: `set_save_limits(game_id, max_slots, max_bytes)` (1–100 slots, 1 KB–1 MB),
  `player_list(game_id, search, page)` (50 per page from page 1: players with game data, a save, a score or a locked
  invite entry in this game; `purchases` stays `null` until the shop's file replaces it), and
  `delete_player_data(game_id, discord_id)` → `{ saves, player_game_data[, scores] }`.

## Leaderboards (`040_leaderboards.sql`)

Each game has its own boards (`board_id` follows the game-ID rule). A board ranks one live score per player and
season: `keep = best` replaces it only with a better one, `latest` always, `total` adds. `rank = 1 +` the live scores
that are better (greater for `high`, smaller for `low`), so ties share a rank. Hidden players and removed scores are
left out of every read and rank.

- **Casual** boards take `codewrx.post_score(game_id, board_id, score, metadata)` → `{ rank }` (`require_play`;
  `score_out_of_range`, metadata over 2048 bytes → `limit_reached`, over 30 posts a minute → `rate_limited`).
  **Competitive** boards refuse it with `competitive_board`: their scores come only from `POST /scores/relay`, which
  `record_confirmed_score` keeps once per `dedupe_id` (a repeat answers `counted: false`; every confirmed result
  keeps a row, retired as `replaced` / `not_better` when it is not the live score, so its id stays known).
- Reads need no sign-in but need the backend online: `list_boards(game_id)` (shown boards, `BoardView` plus `keep`,
  `reset`, `minimumScore`, `maximumScore`), `top_scores(game_id, board_id, limit, season)` (1–100, default 10;
  season `null` = current), and, signed in, `scores_around_me(game_id, board_id, window)` (1–25 each side, default
  5) and `my_score(game_id, board_id)`. Entries are `ScoreEntry` `{ rank, playerId, displayName, avatarUrl, score,
  achievedAt }`.
- Visibility: `shown` is listed, read and posted to; `hidden` takes scores but players cannot list or read it;
  `archived` stays readable and takes no scores (`not_found`).
- Seasons: `daily` / `weekly` / `monthly` boards start the next season when a read or post finds the period over
  (`date_trunc(unit, started_at) + 1 unit`; nothing is written in a read-only transaction); `manual` and `never`
  only through `board_new_season`.
- Panel service functions: `board_save(game_id, board)` (form `{ boardId, name, sortOrder, scoreFormat, keep,
  minimumScore, maximumScore, reset, kind }`; creates, or edits everything but `boardId`), `board_list(game_id)` →
  `{ boards: [… visibility, createdAt, entries], scoreKeyCreatedAt }`, `board_set_visibility`, `board_new_season` →
  `{ season }`, `board_entries(game_id, board_id, season, page)` (50 a page, hidden players last with rank `null`),
  `score_remove(id, reason)`, `player_hide` / `player_unhide(game_id, discord_id)`, and `score_key_create(game_id)` →
  `{ scoreKey }`, shown once (32 bytes base64url; only `encode(sha256(key), 'hex')` is stored, a new key stops the
  old one). The relay checks the key with `score_key_matches(game_id, key_hash)`.

## Shop (`050_shop.sql`, `shop.ts`, `xsolla-*.ts`)

Each game sells its own products (`products`: `item`, `bundle`, `currency`, `currency_pack`, `subscription`); a
bundle or pack lists what it holds in `product_contents`. Xsolla is called only from the function, with the game's
keys from Vault (`codewrx:<game_id>:xsolla_{project_id,merchant_id,api_key,company_api_key,webhook_secret}`, written
by `save_xsolla_keys(game_id, keys)` → `{ stored: [names] }`, read only by `xsolla_keys(game_id)`).

- **Buying**: `POST /shop/checkout` (player token, `{ gameId, productId, quantity? }`) → `read_profile` with the
  player's token (online + play mode) → `begin_checkout` (`product_unknown`, `not_for_sale`) → an item token
  (Basic `project_id:api_key`, country from `cf-ipcountry`, else the first public IPv4 of `x-forwarded-for` in
  `X-User-Ip`) or a subscription token (Basic `merchant_id:company_api_key`), each carrying
  `custom_parameters.checkout_id` and `settings.external_id` = the checkout id → `{ ok: true, payStationUrl,
  checkoutId }` (sandbox host until `live_payments`). Refused inside an Activity (`unavailable_in_activity`); a 401
  or 403 from Xsolla → `xsolla_key_refused`, recorded in `payment_status.last_failure`.
- **Xsolla's messages**: `POST /xsolla/<game_id>`, signature `hex(SHA-1(raw body ‖ secret))` checked over the exact
  bytes first (wrong → `400 { error: { code: 'INVALID_SIGNATURE' } }` and `last_failure = 'signature'`). Each
  message is one database transaction (`apply_paid_order`, `apply_refund`, `apply_partial_refund`,
  `apply_subscription`) and Xsolla gets `200` only after it committed; a database failure is `500` (it sends
  again); an unmatched paid order or subscription is kept in `unmatched_orders` with its reason (`no_checkout`,
  `unknown_product`, …) and answered `400 INVALID_PARAMETER`; `user_validation` accepts a `discord:<id>` this backend
  knows, else `400 INVALID_USER`. No `require_online`: payments are recorded while offline (D58).
- **Grants** come from `product_contents` (or the product itself × its `quantity`) × each message line's quantity —
  never from the message's item list — into `codewrx.entitlements` with `source_ref = order:xsolla:<order>:<line>`,
  once per order. `order.mode = 'sandbox'` is a test order; once `live_payments` is on, a test order is recorded
  and grants nothing, and test grants stop counting. A refund or cancel revokes (`revoked_at`); one that arrives
  first stores a `refunded` order so the paid message grants nothing; a partial refund is recorded and the items
  kept. Orders are never deleted; a product really sold (and what it holds) becomes `ever_sold`.
- **Players**: `codewrx.list_products(game_id)` (`ProductView[]`, no sign-in) and `codewrx.my_ownership(game_id)` →
  `{ items: [{ productId, quantity }], subscriptions: [{ productId, isActive, activeUntil }] }`; Realtime on
  `codewrx.entitlements`, which players can read (their own rows) and never write.
- This file also replaces `player_list` (`purchases` = the player's real paid orders) and `status_report`
  (`lastPaymentMessage: { at, type, lastFailure, lastFailureAt }`).

## The function

- No dependencies: plain `fetch` against PostgREST (`/rest/v1/rpc/<name>` with `Content-Profile`) and Supabase
  Auth, WebCrypto for the pass signature. No `npm:` or `jsr:` imports.
- The sources import each other without an extension (the App Builder's `tsc` refuses `.ts` in an import path);
  the manifest adds `.ts` to every relative import in the copy it deploys, because Deno needs it.
- Secrets: `CODEWRX_SECRET_KEY`, `CODEWRX_ADMIN_KEY`, `CODEWRX_BACKEND_KEY`, `CODEWRX_PASS_PUBLIC_KEY`,
  `CODEWRX_APP_URL` (plus `SUPABASE_URL`, which Supabase sets). None is ever logged or answered.
- The service functions are called through PostgREST with `Content-Profile: codewrx_private`, so the project's
  PostgREST schema list must expose `codewrx_private` as well as `codewrx`. That is safe: `anon` and
  `authenticated` have no `usage` on it, so a player request is refused by the database.

| Route | Caller check | Body | Answer |
|---|---|---|---|
| `POST /pass/refresh` | `x-codewrx-admin-key` | none | `{ ok, skipped }`, `{ ok, state, validForSeconds }` or `{ ok: false, reason }` |
| `POST /activity/sign-in` | the Discord code | `{ code }` | `{ ok: true, tokenHash, discordAccessToken }` (the token Discord gave the same code exchange, for the game's Discord SDK `authenticate`) or `code_invalid` / `discord_busy` / `not_set_up` / `backend_offline` |
| `POST /sign-in/codewrx` (kit 9; an older kit answers 404 `not_found`) | a statement CODEWRX signed with the pass key: `service: 'player_sign_in'`, unexpired (`issuedAt` + `validForSeconds`, at most 300), this project's ref in `projectRef`, the body's game in `gameId`, a `nonce` never used before | `{ statement, gameId }` | `{ ok: true, tokenHash }` (redeemed like the Activity's; the account is the one that Discord id already has here, else a new one; either way its `discord_id` / `username` / `display_name` / `avatar_url` are refreshed in `app_metadata`, and `provider` is never rewritten) or `invalid_request` / `statement_invalid` (400) / `not_found` (404: a game this backend does not have) / `backend_offline` |
| `POST /account/delete` | player token | none | `{ ok: true }` or `sign_in_required` |
| `POST /scores/relay` | `x-codewrx-server-pass` (a 3.0 game server's codewrx pass: signed by codewrx, `game_server`, active or notice, unexpired, this project's ref in `projectRefs`; else `invalidServerPass` 401, checked first) or, from an older server, `x-codewrx-score-key` (the game's key, checked by its SHA-256) | `{ gameId, boardId, discordId, score, metadata?, dedupeId, achievedAt }` | `{ ok: true, counted, rank }` or `not_allowed` (401) / `invalid_request` / `not_found` / `score_out_of_range` / `limit_reached` (400s: the server drops them) / `backend_offline` (503: it sends again) |
| `POST /admin/discord-secret` | `x-codewrx-admin-key` | `{ clientId, clientSecret }` | `{ ok: true }` (the secret is kept in Vault as `codewrx:discord_client_secret`, never returned) |
| `POST /shop/checkout` | player token | `{ gameId, productId, quantity? }` | `{ ok: true, payStationUrl, checkoutId }` or `unavailable_in_activity` / `sign_in_required` / `product_unknown` / `not_for_sale` / `shop_not_configured` / `xsolla_key_refused` / `xsolla_unavailable` / `backend_offline` |
| `POST /xsolla/:gameId` | Xsolla's signature | Xsolla's message | `200 { ok: true, outcome }`, or `{ ok: false, reason, error: { code } }` with 400 / 413 / 500 |
| `POST /admin/xsolla-keys` | `x-codewrx-admin-key`; online | `{ gameId, keys: { projectId?, merchantId?, apiKey?, companyApiKey?, webhookSecret? } }` (empty keeps the stored key) | `{ ok: true, stored: string[] }` — Vault names only (`codewrx:<game>:xsolla_<key>`), never a value; `invalid_request` / `not_found` |
| `POST /admin/products/save` | `x-codewrx-admin-key`; online | `{ gameId, create: boolean, product: { productId, kind, name, description, pictureUrl, quantity, period, prices: [{ currency, amount }], contents: [{ productId, quantity }], isForSale } }` or `{ gameId, deleteProductId }` | `{ ok: true, product }` / `{ ok: true, deleted }`; Xsolla first, then the database, undone in Xsolla when the database fails (`database_failed`, 500), else `out_of_step` (502, with `productId`, `syncReason`); `product_exists` / `product_sold` / `product_in_use` / `kind_cannot_change` / `shop_not_configured` (409), `content_unknown` / `invalid_request` (400), `not_found`, `xsolla_key_refused` / `xsolla_refused` (with `message`) / `xsolla_unavailable` (502) |
| `POST /admin/products/reconcile` | `x-codewrx-admin-key`; online only with `productId` or `importFromXsolla` | `{ gameId, productId? , importFromXsolla? }` | `{ ok: true, imported: string[], fixed: string[], differences: [{ productId, difference }] }`; differences `missing_in_xsolla`, `only_in_xsolla`, `out_of_step`, `name_differs`, `prices_differ`, `sale_differs` |
| `POST /admin/orders` | `x-codewrx-admin-key` (works offline) | `{ gameId, page?, pageSize? }` (≤ 100) | `{ ok: true, orders: [{ provider, orderId, status, isTest, amount, currency, discordId, createdAt, transactionId, lines, xsollaLink }], subscriptions: [{ subscriptionId, productId, discordId, status, activeUntil, isTest }], totals: [{ currency, amount, orders }] (not tests), total }` |
| `POST /admin/grant` | `x-codewrx-admin-key`; online | `{ gameId, discordId, productId, quantity }` | `{ ok: true, sourceRef: 'manual:<uuid>' }`; `player_unknown` / `product_unknown` (404) |
| `POST /admin/revoke` | `x-codewrx-admin-key`; online | `{ gameId, sourceRef }` | `{ ok: true, revoked }`; `not_found` when nothing of it still counts |
| `POST /admin/unmatched/resolve` | `x-codewrx-admin-key`; online | `{ gameId, unmatchedId, discordId, productId, quantity }` | `{ ok: true, sourceRef }` (the unmatched order is marked resolved by it); `already_resolved` (409) |
| `POST /admin/live-payments` | `x-codewrx-admin-key`; online | `{ gameId, on: boolean, supabasePlan: 'free' \| 'pro' \| 'team' \| 'enterprise' \| 'unknown' }` | `{ ok: true, livePayments, warnings }` (`['supabase_free_plan']` when turned on on the free plan), or `409 { ok: false, reason: 'checks_failed', failed: ('keys_work' \| 'product_for_sale' \| 'message_received')[] }` |

## Adding to the kit (later tasks)

1. Add the SQL file before `090_schedule.sql` in `KIT_SQL_FILES`; mark it `supabaseOnly` only if it needs an
   extension a plain Postgres lacks.
2. Add new function files to `KIT_FUNCTION_FILES` and their routes to `ROUTES` in `router.ts`.
3. Raise `KIT_VERSION` by one.

Tests: `.agents/specs/supabase-game-backend/tests/kit-*.spec.ts`, run in PGlite with the Supabase prelude of
`tests/support/kit-database.ts`, the function through `tests/support/fake-postgrest.ts`.
