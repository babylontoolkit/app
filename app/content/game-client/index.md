# Discord Game Client docs

The Discord Game Client (`@codewrx/discord-game-client`) connects a browser game to its online services: Discord sign-in
and simple leaderboards on CODEWRX Player Services, which every game has from the first day, and its own Game Backend
for who may play, player profiles, cloud saves, friends and invites, custom leaderboards, a shop, and the hand-over to
multiplayer and voice on the game's server. It works with any engine — BabylonJS, ThreeJS, Unity WebGL, Unreal WASM — because it never
touches the engine.

- [Start here](/docs/game-client/start-here) — install the client, create it from the game's settings and sign a player in.
- [Sign-in](/docs/game-client/sign-in) — Discord sign-in in a browser or a Discord Activity, sign-out, and who is playing.
- [Access](/docs/game-client/access) — who may play the game, and signing in first when the game needs it.
- [Recipe: a Discord Invite Only game](/docs/game-client/recipe-invite-only-game) — let in only the Discord accounts on the game's list.
- [Profile](/docs/game-client/profile) — the player's profile, the game's own data for the player, and deleting an account.
- [Multiplayer](/docs/game-client/multiplayer) — the hand-over to the game's networking, joining checks, who is online, and invites.
- [Voice](/docs/game-client/voice) — a game room's Discord voice channel: read it, start it as the host, open it in Discord.
- [Saves](/docs/game-client/saves) — the player's saved games in named slots, the same on every device, with conflicts caught.
- [Recipe: cloud saves](/docs/game-client/recipe-cloud-saves) — a load screen, a save after every race, and settling a conflict.
- [Friends and invites](/docs/game-client/friends-and-invites) — invite links into a game room, and Discord friends inside an Activity.
- [Recipe: a lobby with invites](/docs/game-client/recipe-lobby-with-invites) — host a private room and bring friends in with a link.
- [Leaderboards](/docs/game-client/leaderboards) — the game's boards, the best scores, the player's own, and posting Casual scores (kept while offline).
- [Recipe: a leaderboard screen](/docs/game-client/recipe-leaderboard-screen) — post a lap time, show the top and the times around the player's.
- [Recipe: a leaderboard page without a game](/docs/game-client/recipe-web-page-without-a-game) — the game's boards on its website, with only the leaderboards part.
- [Shop](/docs/game-client/shop) — the game's products, buying on Xsolla's Pay Station over the game, and what the player owns.
- [Recipe: a shop screen](/docs/game-client/recipe-shop-screen) — list products, buy, and unlock a purchase the moment it is granted.
- [Testing purchases](/docs/game-client/testing-purchases) — test mode, Xsolla's test cards, refunds, and when a test purchase does not arrive.
- [Go-live checklist](/docs/game-client/go-live-checklist) — what to check before turning on real payments.
- [Common problems](/docs/game-client/common-problems) — sign-in windows in the preview, `signInDeclined`, an address that is not on the sign-in list, Activity URL Mappings, legacy keys, `backendOffline`, `updateRequired`, blocked popups and Invite Only refusals.
- [Moving from the older clients](/docs/game-client/moving-from-older-clients) — every call of the toolkits' old `LeaderboardClient` and `PaymentsClient`, moved to the Discord Game Client.

## Platforms

- [BabylonJS games](/docs/game-client/platform-babylonjs) — the BabylonJS template's Discord Game Client, its sample online menu, and joining a room with the Babylon Toolkit.
- [ThreeJS games](/docs/game-client/platform-threejs) — the ThreeJS template's Discord Game Client, its sample online menu, and the networked sample joining with the client's hand-over.
- [Web pages](/docs/game-client/platform-web) — the script-tag build on a plain HTML page: sign in, a leaderboard, saves, scores and a test purchase.
- [Unity games](/docs/game-client/platform-unity) — a Unity WebGL game calls the page's Discord Game Client with `CodewrxGameClient.Call`, with a sample menu that signs in, saves, posts a score, buys and joins a room.
- [Unreal games](/docs/game-client/platform-unreal) — an Unreal Wasm game calls the page's Discord Game Client through the `UCodewrxGameClient` subsystem's Call node, with the sample level's Blueprint calls.

## Every call

- [Reference](/docs/game-client/reference) — every call the client exports, generated from the code.
