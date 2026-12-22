# Start here

This page takes a browser game from nothing to a signed-in player: install the Discord Game Client, create it from the game's
settings, sign the player in with Discord and read who is playing.

## Three layers

A game's online services come in three layers. A game uses only the layers it needs, and the first one needs
only its switch, [`"enabled": true`](#the-games-settings):

| Layer | What it gives the game | Who runs it |
|---|---|---|
| **CODEWRX Player Services** | Sign-in with Discord, and simple leaderboards. | CODEWRX, for every game that turns it on. |
| **The Game Backend** | Profiles, custom and Competitive leaderboards, cloud saves, who can play, and the shop. | You, in your own Supabase project, set up in the App Builder's **Game Services** panel. |
| **The game server** | Multiplayer rooms, and voice rooms. | You, with your `CODEWRX_API_KEY`. |

What you set up depends on what the game uses:

| The game uses | The developer sets up |
|---|---|
| Sign-in with Discord, a simple leaderboard | Nothing but `"enabled": true` in the settings file |
| Profiles, custom leaderboards, saves, who can play | A Game Backend: connect Supabase, pick the project, name the game |
| A shop | The Game Backend plus their Xsolla keys |
| Multiplayer rooms | The Game Backend plus a game server with their `CODEWRX_API_KEY` |
| Voice rooms | The above plus their own Discord bot and Discord server on the game server |
| A Discord Activity | The Game Backend plus their own Discord application |

The Discord Game Client is the one client of all three layers, and its calls are the same whichever layers a game has.
A call that needs a layer the game does not have answers `refused` `notConfigured`.

## Install

```sh
npm install @codewrx/discord-game-client
```

Without a bundler, load the script-tag build instead. It puts the client and every part on
`window.CodewrxGameClient` (`CodewrxGameClient.createGameClient`, `CodewrxGameClient.signIn` …):

```html
<script src="https://unpkg.com/@codewrx/discord-game-client/dist/codewrx-discord-game-client.iife.js"></script>
```

Each part has its own import, so a page bundles only the parts it uses:

| Part | Import |
|---|---|
| The client | `import { createGameClient } from '@codewrx/discord-game-client'` |
| [Sign-in](/docs/game-client/sign-in) | `import { signIn } from '@codewrx/discord-game-client/sign-in'` |
| [Access](/docs/game-client/access) | `import { access } from '@codewrx/discord-game-client/access'` |
| [Profile](/docs/game-client/profile) | `import { profile } from '@codewrx/discord-game-client/profile'` |
| [Saves](/docs/game-client/saves) | `import { saves } from '@codewrx/discord-game-client/saves'` |
| [Friends and invites](/docs/game-client/friends-and-invites) | `import { friendsAndInvites } from '@codewrx/discord-game-client/friends-and-invites'` |
| [Leaderboards](/docs/game-client/leaderboards) | `import { leaderboards } from '@codewrx/discord-game-client/leaderboards'` |
| [Shop](/docs/game-client/shop) | `import { shop } from '@codewrx/discord-game-client/shop'` |

## The game's settings

The App Builder writes the game's public settings to `src/config/game-backend.json` and keeps the file in the
project. It holds nothing secret. Once `enabled` is `true` it names CODEWRX Player Services, and once you set
up a Game Backend it names that too:

```json
{
  "enabled": true,
  "version": 1,
  "gameId": "my-kart-racer",
  "supabaseRef": "abcdefghijklmnop",
  "supabaseUrl": "https://abcdefghijklmnop.supabase.co",
  "publishableKey": "sb_publishable_0123456789abcdef",
  "gameServerUrl": null,
  "services": ["signIn", "access", "profiles"],
  "kitVersion": 9,
  "playerServices": { "gameKey": "cwx-0a1b2c3d4e5f6g7h8i9j", "url": "https://codewrx.ai" },
  "defaultLeaderboards": [
    { "boardId": "arcade-high", "name": "Arcade" },
    { "boardId": "fastest-clear", "name": "Fastest clear", "sortOrder": "low", "scoreFormat": "time" }
  ]
}
```

`enabled` is the first field and the one switch for every CODEWRX game service. Only `true` turns them on. Without it the App
Builder stamps no game key, syncs no boards and leaves the project out of Game Services, and a codewrx template
makes no client, so you build your own services. A missing field reads as off. **A new project starts with it off**: every
codewrx template ships `"enabled": false`. Set it to `true` and save the file to start sign-in and the leaderboards. While it is on, CODEWRX always signs
players in.

Before a Game Backend is set up, `gameId`, `supabaseRef`, `supabaseUrl` and `publishableKey` are `null`. A game
with no Game Backend at all still has, while `enabled` is on, CODEWRX sign-in (`playerServices`) and up to five leaderboards
(`defaultLeaderboards`): nothing to set up but the list.

The client reads `gameId`, `supabaseUrl`, `publishableKey`, `gameServerUrl` and `playerServices`; the other fields are
for the App Builder and the templates. You can also write the settings by hand:

| Setting | What it is |
|---|---|
| `enabled` | The one switch for CODEWRX game services: only `true` turns them on; missing reads as off; the templates ship `false`. The App Builder and the templates read it; the client does not. |
| `gameId` | The game ID: lowercase letters and digits joined by single dashes, at most 64 characters (`my-kart-racer`). |
| `supabaseUrl` | The Game Backend's Supabase address. Missing → the parts that need a Game Backend answer `refused` `notConfigured`. |
| `publishableKey` | The Supabase project's publishable key. It is public. Missing → the same as a missing `supabaseUrl`. |
| `gameServerUrl` | The game server's address, when the game plays online with others; otherwise `null`. |
| `playerServices` | `{ gameKey, url }`: the game's key on CODEWRX (`cwx-` and 20 lowercase letters and digits) and the address that serves CODEWRX Player Services. Missing or `null` → sign-in and leaderboards need a Game Backend, and the client never contacts CODEWRX. |
| `defaultLeaderboards` | Up to five simple leaderboards the App Builder makes for the game on CODEWRX Player Services, with no Game Backend (see [Leaderboards](/docs/game-client/leaderboards#default-leaderboards-in-the-settings-file)). Missing → the game keeps the boards it has. A game made from a starter lists one, `high-score` (*High score*); a game with no list has the automatic `high-scores`. The App Builder reads this field; the client does not. |
| `redirectUrl` | Where a Discord sign-in returns. Default: the current page's address. |
| `requestTimeoutMs` | How long one call may take, in milliseconds. Default `8000`. |
| `fetchFunction` | The `fetch` the client uses, for tests and hosts without a global `fetch`. Default `globalThis.fetch`. |

## Create the client once

```ts
import { createGameClient, type GameClientSettings } from '@codewrx/discord-game-client';
import gameBackend from './config/game-backend.json';

const client = createGameClient(gameBackend as GameClientSettings);
```

Importing the JSON file needs `resolveJsonModule`, which Vite projects have. The cast covers the file before the
backend is set up, when `gameId` is still `null`.

`createGameClient` never throws. Calling it again with the same `supabaseUrl`, `gameId` and Player Services game key
returns the same client, so every part shares one sign-in. Without a Game Backend, sign-in and simple leaderboards
work through CODEWRX Player Services and every other part answers `refused` with `notConfigured`. With neither, every
call answers `notConfigured`, so the game still runs, offline.

The client itself gives:

| Call | What it does |
|---|---|
| `client.player` | The signed-in player (`{ playerId, displayName, avatarUrl }`), or `null`. `playerId` is `discord:<Discord id>`. |
| `client.settings` | The settings the client was created with. |
| `client.services()` | Which services the game can use: `signIn`, `access`, `profiles`, `saves`, `leaderboards`, `shop` and `multiplayer`, each `'ready'`, `'notConfigured'` or `'offline'`. Without a Game Backend, `signIn` and `leaderboards` are `'ready'` through CODEWRX Player Services and the rest are `'notConfigured'`. |
| `client.on(eventName, listener)` | Listens to `signedIn` (`{ player }`) or `signedOut`, here or in another tab of the game. Returns a function that stops listening. |
| `client.accessToken()` | The player's access token for the game server, or `null`. |
| `client.dispose()` | Stops the client; the next `createGameClient` makes a new one. |

## Every call answers one of three ways

Every call of a part resolves to one of three answers. It never throws and never rejects:

```ts
{ status: 'ok', value }                  // it worked
{ status: 'refused', reason, message }   // the backend answered no, and why
{ status: 'notSent', cause, message }    // no answer: 'offline', 'timeout' or 'serverError'
```

`message` is always one plain sentence you can show to the player. Check `status` first, then `reason` when the game
does something special for one reason. These reasons can come from any call:

| Reason | When | Message |
|---|---|---|
| `notConfigured` | The game has no layer that gives this service: no Game Backend settings, a backend without this service, or no CODEWRX Player Services. | *This online feature is not set up for this game.* |
| `backendOffline` | The game's online services are offline: the developer's plan ended, or they paused them. | *Online features are unavailable right now.* |
| `signInRequired` | The call needs a signed-in player. | *Sign in to use this.* |
| `rateLimited` | Too many calls in a short time. | *Too many requests. Wait a moment and try again.* |
| `updateRequired` | The backend's kit is older than the client needs. | *The game's online services need an update. Try again later.* |
| `serverRefused` | The backend refused for a reason the client does not know. | *The server refused the request.* |

| Not sent | When | Message |
|---|---|---|
| `offline` | No network, or the backend could not be reached. | *The game's online services cannot be reached. Check the connection and try again.* |
| `timeout` | No answer within `requestTimeoutMs`. | *The game's online services took too long to answer. Try again.* |
| `serverError` | The backend failed or answered something broken. | *The game's online services had a problem. Try again later.* |

The messages are exported as `REASON_MESSAGES` and `NOT_SENT_MESSAGES` from `@codewrx/discord-game-client`.

## From nothing to a signed-in player

The start screen labels its Play button with who may play. On Play, `requirePlay()` signs the player in with Discord
when the game needs it, then the game greets the player. Who may play is a Game Backend service: without a Game
Backend the game starts at once, as a guest, and a sign-in button (`signIn(client).withDiscord()`, see
[Sign-in](/docs/game-client/sign-in)) still signs the player in through CODEWRX.

```ts
// start-here.ts — from nothing to a signed-in player: create the client from the game's settings, label the Play
// button with who may play, then on Play make sure the player may play (signing in with Discord when the game needs
// it) and greet them.

import { createGameClient, type GameClient, type GameClientResult, type GameClientSettings, type PlayerIdentity } from "@codewrx/discord-game-client";
import { access, type PlayCheck } from "@codewrx/discord-game-client/access";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/**
 * The game's public settings. In a project, import them instead:
 * `import gameBackend from "./config/game-backend.json";` — the App Builder writes that file.
 */
const gameBackend: GameClientSettings = {
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
    gameServerUrl: null,
};

/** The game's one client. Create it once; every part shares its sign-in. */
const client: GameClient = createGameClient(gameBackend);

/** The Play button of the start screen. */
const playButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#play") ?? document.createElement("button");

/** The line under the Play button that tells the player what is happening. */
const statusLine: HTMLElement = document.querySelector<HTMLElement>("#status") ?? document.createElement("p");

/**
 * Labels the Play button with what pressing it will do.
 * @returns Nothing; the label changes when the check answers.
 */
async function labelPlayButton(): Promise<void> {
    const playCheck: GameClientResult<PlayCheck> = await access(client).canPlay();
    const needsSignIn: boolean = playCheck.status === "ok" && playCheck.value.reason === "signInRequired";
    playButton.textContent = needsSignIn ? "Sign in with Discord to play" : "Play";
}

/**
 * Gets the player into the game when they press Play.
 * @returns Nothing; the game starts, or the status line says why not.
 */
async function startGame(): Promise<void> {
    const playAnswer: GameClientResult<void> = await access(client).requirePlay();
    // Without a Game Backend the game still runs: it plays offline, as a guest.
    const isOffline: boolean = playAnswer.status === "refused" && playAnswer.reason === "notConfigured";
    if (playAnswer.status !== "ok" && !isOffline) {
        statusLine.textContent = playAnswer.message;
        return;
    }
    const player: PlayerIdentity | null = client.player;
    statusLine.textContent = player === null ? "Playing as a guest." : `Welcome, ${player.displayName}!`;
    // Start the game's scene here.
}

client.on("signedIn", ({ player }) => {
    statusLine.textContent = `Signed in as ${player.displayName}.`;
});
client.on("signedOut", () => {
    statusLine.textContent = "Signed out.";
    void labelPlayButton();
});

playButton.addEventListener("click", () => void startGame());
void labelPlayButton();
```

## Next

- [Sign-in](/docs/game-client/sign-in) — sign-in and sign-out buttons, popups, and Discord Activities.
- [Access](/docs/game-client/access) — the game's play modes and the invite list.
- [Profile](/docs/game-client/profile) — keep a little data for each player.
- [Reference](/docs/game-client/reference) — every call.
