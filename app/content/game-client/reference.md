# Reference

Every call the Discord Game Client exports, with the first sentence of its documentation. This page is generated from the code
by `npm run docs:sync`: change the JSDoc in `src/`, not this page.

Every call of a part, and `client.services()`, resolves to a `GameClientResult` — `ok`, `refused` or `notSent` —
and never throws. [Start here](/docs/game-client/start-here) explains the three answers.

## `@codewrx/discord-game-client`

Source: `src/index.ts`

| Call | What it does |
|---|---|
| `createGameClient(settings)` | Creates the client. |
| `client.services()` | Which parts can work. |
| `client.on(eventName, listener)` | Listens to one event. |
| `client.accessToken()` | The current Supabase access token, handed to the game server. |
| `client.dispose()` | Stops listening to sign-in changes and forgets the client; the next `createGameClient` makes a new one. |
| `isValidGameId(candidate)` | Checks a game ID exactly as given: nothing is lowered or trimmed. |

## `@codewrx/discord-game-client/access`

Source: `src/parts/access.ts`

| Call | What it does |
|---|---|
| `access(client)` | Gives the access part of a Discord Game Client. |
| `access(client).canPlay()` | Asks whether the current player (or a guest) may play. |
| `access(client).requirePlay()` | Makes sure the player may play: signs in with Discord first when the play mode needs it, then refuses with the check's reason (`notAllowedToPlay`, `notOnInviteList` …) when the player still may not play. |

## `@codewrx/discord-game-client/friends-and-invites`

Source: `src/parts/friends-and-invites.ts`

| Call | What it does |
|---|---|
| `friendsAndInvites(client, options?)` | Gives the friends-and-invites part of a Discord Game Client. |
| `friendsAndInvites(client, options).inviteLink(sessionName)` | Builds the invite link of a session: the game's current address with `cwxSession=<sessionName>`, plus `cwxInvite=<code>` when the session is protected (published as not visible). |
| `friendsAndInvites(client, options).shareInvite(sessionName)` | Shares a session's invite link: the device's share sheet when the browser has one, else the clipboard. |
| `friendsAndInvites(client, options).readInviteFromAddress()` | Reads an invite from the page's address (`?cwxSession=<name>&cwxInvite=<code>`) and removes it from the address, so a reload or a shared address does not join again. |
| `friendsAndInvites(client, options).discordFriends()` | Reads the player's Discord friends, inside a Discord Activity only. |
| `friendsAndInvites(client, options).openDiscordInviteDialog()` | Opens Discord's own invite dialog over the Activity, where the player picks friends to invite. |

## `@codewrx/discord-game-client/leaderboards`

Source: `src/parts/leaderboards.ts`

| Call | What it does |
|---|---|
| `leaderboards(client)` | Gives the leaderboards part of a Discord Game Client. |
| `leaderboards(client).listBoards()` | Lists the game's boards, by name, with the rules each ranks by. |
| `leaderboards(client).post(boardId, score, metadata?)` | Posts the signed-in player's score to a Casual board, in the board's own home. |
| `leaderboards(client).top(boardId, options?)` | Reads a board's best scores, best first; ties share a rank. |
| `leaderboards(client).aroundMe(boardId, options?)` | Reads the scores just above and below the signed-in player's own on the current season. |
| `leaderboards(client).mine(boardId)` | Reads the signed-in player's own score on the current season. |
| `leaderboards(client).flushPendingScores()` | Sends the scores kept on this device for the signed-in player, oldest first, each to its board's home. |

## `@codewrx/discord-game-client/multiplayer`

Source: `src/parts/multiplayer.ts`

| Call | What it does |
|---|---|
| `multiplayer(client)` | Gives the multiplayer part of a Discord Game Client. |
| `multiplayer(client).connection()` | Gives what the game's networking needs to join the game server: its address, the player's token and the game ID. |
| `multiplayer(client).online()` | Reads how many players are online in this game and how many sessions anyone can join. |
| `multiplayer(client).session(sessionName)` | Reads whether a session exists, still takes players, and has a free seat. |
| `multiplayer(client).checkJoin(sessionName)` | Checks a join before the game makes it: refused `alreadyInRoom` while the game is in another session, `roomClosed` when the session does not exist or is not open, `roomFull` when every seat is taken. |
| `multiplayer(client).members(sessionName)` | Lists the players in a session. |
| `multiplayer(client).joinOptionsForInvite(invite)` | Turns an invite into the options of a join: the session's name and, for a protected session, its invite code. |
| `multiplayer(client).setCurrentSession(sessionName)` | Remembers the session the game is in, so `checkJoin` can refuse a second one, and emits `sessionChanged`. |

## `@codewrx/discord-game-client/profile`

Source: `src/parts/profile.ts`

| Call | What it does |
|---|---|
| `profile(client)` | Gives the profile part of a Discord Game Client. |
| `profile(client).read()` | Reads the signed-in player's profile in this game. |
| `profile(client).writeGameData(data)` | Replaces the game's own data for the player (at most 16 KB as JSON; more is refused `limitReached`). |
| `profile(client).deleteMyAccount()` | Deletes the player's account and everything the game keeps about them, then signs out: the account in the game's Game Backend, and on CODEWRX Player Services the player's agreement to share their Discord name with this game, their sessions and their simple-board scores, so their next sign-in asks again. |

## `@codewrx/discord-game-client/saves`

Source: `src/parts/saves.ts`

| Call | What it does |
|---|---|
| `saves(client)` | Gives the saves part of a Discord Game Client. |
| `saves(client).write(slot, data, expectedRevision)` | Writes one of the player's save slots. |
| `saves(client).read(slot)` | Reads one of the player's save slots. |
| `saves(client).list()` | Lists the player's save slots in this game, by name, without their data. |
| `saves(client).remove(slot)` | Deletes one of the player's save slots. |

## `@codewrx/discord-game-client/shop`

Source: `src/parts/shop.ts`

| Call | What it does |
|---|---|
| `shop(client)` | Gives the shop part of a Discord Game Client. |
| `shop(client).listProducts()` | Lists the game's products, by name, with their prices; products taken off sale are listed with `isForSale` false. |
| `shop(client).buy(productId, options?)` | Buys a product: the Game Backend starts a checkout, then Xsolla's Pay Station opens over the game (`overlay`, the default) or in a window (`popup`). |
| `shop(client).owned()` | Reads what the signed-in player owns in this game: items with their quantity, and subscriptions with whether they are active. |
| `shop(client).isOwned(productId)` | Whether the signed-in player owns a product: an item with a quantity above zero, or an active subscription. |
| `shop(client).isSubscribed(productId)` | Whether the signed-in player's subscription to a product is active and its paid period not over. |

## `@codewrx/discord-game-client/sign-in`

Source: `src/parts/sign-in.ts`

| Call | What it does |
|---|---|
| `signIn(client)` | Gives the sign-in part of a Discord Game Client. |
| `signIn(client).withDiscord(options?)` | Signs the player in with Discord in a browser. |
| `signIn(client).withDiscordActivity(code)` | Signs the player in inside a Discord Activity: the kit's function exchanges the Activity's `code` (from the Embedded App SDK's `authorize`) and answers a one-time token, which this redeems for a session. |
| `signIn(client).signOut()` | Signs the player out of this game on this device; every tab of the game hears it. |
| `signIn(client).current()` | Answers who is playing, after a sign-in that is still finishing. |

## `@codewrx/discord-game-client/voice`

Source: `src/parts/voice.ts`

| Call | What it does |
|---|---|
| `voice(client)` | Gives the voice part of a Discord Game Client. |
| `voice(client).channel(sessionName)` | Reads the Discord voice channel of a game room: its state, its name, its invite once ready, and whether this player may start it. |
| `voice(client).startVoice(sessionName)` | Starts (or retries) the game room's voice channel. |
| `voice(client).openInDiscord(sessionName)` | Opens the game room's voice channel in Discord, in a new tab. |
