# Sign-in

The sign-in part signs the player in with their Discord account, signs them out, and tells who is playing. A player's
ID is `discord:<Discord id>`, the same in every game and on the game server.

```ts
import { signIn } from '@codewrx/discord-game-client/sign-in';
```

The sign-in is kept in the browser: a player who reloads the page, or opens the game in another tab, is still signed
in, and every tab of the game hears a sign-in or a sign-out (the `signedIn` and `signedOut` events of
`client.on`).

Sign-in works as soon as `enabled` is on (below), through **CODEWRX Player Services**: CODEWRX signs players in to every game with its
own connection to Discord, so there is nothing else to set up, with or without a Game Backend. It is the only browser
sign-in: since 3.2.0 every game signs players in through CODEWRX.

CODEWRX game services have one switch: `enabled`, the first field of `src/config/game-backend.json`. Only
`"enabled": true` turns them on — without it the App Builder stamps no game key and syncs no boards, and a codewrx
template makes no client and shows no sign-in button, so you build your own services. A missing field reads as off.
The templates ship `"enabled": false`, so a new project shows no sign-in button until you set it to `true` and save.

## What you set up

| The game uses | The developer sets up |
|---|---|
| Sign-in with Discord, a simple leaderboard | Nothing but `"enabled": true` in the settings file |
| Profiles, custom leaderboards, saves, who can play | A Game Backend: connect Supabase, pick the project, name the game |
| A shop | The Game Backend plus their Xsolla keys |
| Multiplayer rooms | The Game Backend plus a game server with their `CODEWRX_API_KEY` |
| Voice rooms | The above plus their own Discord bot and Discord server on the game server |
| A Discord Activity | The Game Backend plus their own Discord application |

Sign-in is the first of the three layers a game can use — CODEWRX Player Services, then the Game Backend, then the
game server ([Start here](/docs/game-client/start-here#three-layers)).

## CODEWRX sign-in

`signIn(client).withDiscord()` sends the player to CODEWRX's sign-in page, which sends them on to Discord. CODEWRX asks
Discord only who the player is — their Discord ID, username, display name and avatar. It never asks for an email
address.

**The question, once per game.** The first time a player signs in to a game, CODEWRX asks them whether to share their
Discord name with it, naming the game and its developer. *Continue* returns to the game signed in; *Not now* returns
without signing anyone in, and a popup sign-in answers `refused` `signInDeclined`. The answer is kept for that game
only: another game asks again, even one by the same developer. A player who removes their account
(`profile(client).deleteMyAccount()`, see [Profile](/docs/game-client/profile)) is asked again the next time.

**Where a sign-in may return.** CODEWRX returns a player only to an address on the game's list:

- the App Builder's preview, for the game's own developer;
- `http://localhost:5173` and `http://localhost:4173`, for a local server;
- the game's published address on `codewrx.games`;
- every address you add in the App Builder's **Game Services ▸ Sign-in** section — your own domain, for one. At most 50.

An address is matched by its origin (`https://play.example.com`), so every page of a site you added is allowed. From
an address that is not on the list the player sees a CODEWRX page that says so, and is not sent back.

**With a Game Backend.** Players still sign in through CODEWRX, and end up signed in to the Game Backend, exactly as
before: the same `playerId` (`discord:<Discord id>`), so their saves,
scores, purchases and place on an invite list are untouched. It needs the Game Backend's kit at version 9; an older
one answers `refused` `updateRequired` before anything opens (update it from the panel's **Overview**).

## `signIn(client).withDiscord(options?)`

Signs the player in with Discord in a browser.

| Option | What it does |
|---|---|
| `mode: 'redirect'` | The page moves to Discord and back. When the game loads again, `createGameClient` finishes the sign-in and `signedIn` fires. The default on a normal page. |
| `mode: 'popup'` | Discord opens in a popup and the page stays. The default inside a frame, such as the App Builder's preview or an embed, where a redirect cannot work. |

The page returns to the `redirectUrl` setting, or by default to the address it left from.

| Answer | When |
|---|---|
| `ok` with the player | The player signed in. A player who is already signed in is answered at once. |
| `refused` `popupBlocked` | The browser blocked the popup. Ask the player to allow pop-ups and press the button again. |
| `refused` `signInDeclined` | CODEWRX sign-in, in a popup: the player chose *Not now* on the question. |
| `refused` `signInCancelled` | The player closed the popup or left Discord's page, Discord refused (the message carries its words), or a redirect did not leave the page. |
| `refused` `backendOffline` | CODEWRX cannot sign anyone in to this game right now — for one, because the developer's plan has ended. |
| `refused` `updateRequired` | CODEWRX sign-in with a Game Backend whose kit is older than version 9. |
| `refused` `invalidRequest` | There is no browser window. |
| `refused` `notConfigured` | The settings have no CODEWRX Player Services link (`playerServices`). Game Backend settings alone do not sign players in. |
| `notSent` | CODEWRX could not be reached. Nothing opened and the page did not move. |

With a redirect the page normally leaves before the call answers; the `signedIn` event, or `signIn(client).current()`
after the game loads again, tells the result. A player who chose *Not now* after a redirect simply comes back signed
out.

A player who is already signed in to the Game Backend stays signed in while CODEWRX cannot be reached.

## Upgrading from 3.1: `signInProvider` is ignored

Before 3.2.0 a game with a Game Backend could sign players in in a browser with a Discord application of its own
(`"signInProvider": "developer"`). That sign-in is gone: the `signInProvider` setting and the `SignInProvider` type are
deprecated and ignored, so code that still passes them compiles and signs in through CODEWRX. Players keep their
accounts, saves and scores, because the player ID (`discord:<Discord id>`) is the same. The Game Backend's kit must be
at version 9 for CODEWRX sign-in (`refused` `updateRequired` otherwise; update it from the panel's **Overview**).

You need your own Discord application for one thing only: a
[Discord Activity](#signinclientwithdiscordactivitycode).

## `signIn(client).withDiscordActivity(code)`

Signs the player in inside a Discord Activity. Pass the `code` that the Discord Embedded App SDK's `authorize`
returned; the Game Backend exchanges it with Discord and the client turns the answer into a session. The game brings
its own Embedded App SDK — the Discord Game Client does not include it. An Activity always runs under your own Discord
application and needs a Game Backend; CODEWRX sign-in is never used inside one.

To set one up, create your own Discord application in the Discord Developer Portal, then paste its Client ID and Client
Secret, and map the Activity's URL, under **Advanced: Discord Activity** in the App Builder's **Game Services** panel.

| Answer | When |
|---|---|
| `ok` with the player and `discordAccessToken` | The player signed in. |
| `refused` `invalidRequest` | The code is missing. |
| `refused` `signInCancelled` | The backend's one-time sign-in token was refused. |
| `refused` with the backend's reason | The backend refused the code, e.g. `backendOffline` or `rateLimited`; an unknown reason, or an account without a Discord player ID, is `serverRefused`. |
| `refused` `notConfigured` | The client has no Game Backend settings. |
| `notSent` | The backend could not be reached in time (`offline`, `timeout`, `serverError`). |

**Discord's own token for the SDK.** Some Embedded App SDK commands — `setActivity` (the player's "Playing" status),
for one — work only after the game calls `discordSdk.commands.authenticate({ access_token })` with Discord's access
token. The answer's `discordAccessToken` is that token, from the same code exchange as the sign-in:

```ts
const answer = await signIn(client).withDiscordActivity(code);
if (answer.status === 'ok' && answer.value.discordAccessToken !== null) {
  await discordSdk.commands.authenticate({ access_token: answer.value.discordAccessToken });
}
```

It is `null` when the Game Backend's Activity sign-in sends no token: the sign-in
still works, and only the SDK commands that need `authenticate` are unavailable. The client keeps the token in this
answer only — it is never stored and never on `client.player` — so ask Discord again (`authorize`, then
`withDiscordActivity`) on each new page. Never store, log or send it anywhere but the SDK. To use `setActivity`, add
`rpc.activities.write` to the scopes the Activity's `authorize` asks for.

## `signIn(client).signOut()`

Signs the player out of this game on this device. Every tab of the game hears it, and `signedOut` fires.

| Answer | When |
|---|---|
| `ok` | The player is signed out, of the Game Backend and of CODEWRX. |
| `refused` `notConfigured` | The client has neither CODEWRX Player Services nor Game Backend settings. |
| `notSent` `timeout` | The sign-out did not finish within `requestTimeoutMs`. |

## `signIn(client).current()`

Answers who is playing, waiting first for a sign-in that is still finishing (the return from Discord, or a session
read from the browser's storage). `client.player` gives the same player at once, without waiting.

| Answer | When |
|---|---|
| `ok` with the player, or `null` | `null` means nobody is signed in. |
| `refused` `notConfigured` | The client has neither CODEWRX Player Services nor Game Backend settings. |
| `notSent` `timeout` | The sign-in did not finish within `requestTimeoutMs`. |

## Reasons

| Reason | Message |
|---|---|
| `popupBlocked` | *The browser blocked the window. Allow pop-ups for this page and try again.* |
| `signInDeclined` | *You chose not to share your Discord name with this game.* |
| `signInCancelled` | *Sign-in was cancelled.* (or Discord's or Supabase's own words) |
| `backendOffline` | *Online features are unavailable right now.* |
| `updateRequired` | *The game's online services need an update. Try again later.* |
| `invalidRequest` | *The game sent a request the server could not use.* (or a sentence naming what is missing) |
| `serverRefused` | *The server refused the request.* |
| `notConfigured` | *This online feature is not set up for this game.* |

## Example

A sign-in button and a sign-out button, the answers the player can get, the events, and a Discord Activity sign-in:

```ts
// sign-in.ts — a sign-in button and a sign-out button: Discord sign-in (a redirect on a normal page, a popup inside a
// frame), the answers the player can get, the signed-in and signed-out events, and Discord Activity sign-in.

import { createGameClient, type GameClient, type GameClientResult, type PlayerIdentity } from "@codewrx/discord-game-client";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/** The game's one client, made from its public settings (`src/config/game-backend.json`). */
const client: GameClient = createGameClient({
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
});

/** The button that signs the player in. */
const signInButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#sign-in") ?? document.createElement("button");

/** The button that signs the player out. */
const signOutButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#sign-out") ?? document.createElement("button");

/** Where the player's name, or a problem, is shown. */
const playerLine: HTMLElement = document.querySelector<HTMLElement>("#player") ?? document.createElement("p");

/**
 * Shows who is playing and which button makes sense.
 * @param player The signed-in player, or `null` for a guest.
 */
function showPlayer(player: PlayerIdentity | null): void {
    playerLine.textContent = player === null ? "Not signed in." : `Signed in as ${player.displayName}.`;
    signInButton.hidden = player !== null;
    signOutButton.hidden = player === null;
}

/**
 * Signs the player in with Discord. On a normal page the page moves to Discord and back, and the client finishes
 * the sign-in when the game loads again; inside a frame (the App Builder's preview) Discord opens in a popup.
 * @returns Nothing; the `signedIn` event updates the page.
 */
async function signInWithDiscord(): Promise<void> {
    const answer: GameClientResult<PlayerIdentity> = await signIn(client).withDiscord();
    if (answer.status === "ok") return;
    if (answer.status === "refused" && answer.reason === "popupBlocked") {
        playerLine.textContent = "Allow pop-ups for this page, then press Sign in again.";
        return;
    }
    playerLine.textContent = answer.message;
}

/**
 * Signs the player out on this device; every open tab of the game hears it.
 * @returns Nothing; the `signedOut` event updates the page.
 */
async function signOutOfGame(): Promise<void> {
    const answer: GameClientResult<void> = await signIn(client).signOut();
    if (answer.status !== "ok") playerLine.textContent = answer.message;
}

/**
 * Signs the player in inside a Discord Activity, with the `code` the Embedded App SDK's `authorize` returned.
 * @param activityCode The `code` from `discordSdk.commands.authorize(...)`.
 * @returns The player, or `null` when the sign-in did not work (the reason is shown).
 */
export async function signInInsideActivity(activityCode: string): Promise<PlayerIdentity | null> {
    const answer: GameClientResult<PlayerIdentity> = await signIn(client).withDiscordActivity(activityCode);
    if (answer.status === "ok") return answer.value;
    playerLine.textContent = answer.message;
    return null;
}

/**
 * Shows the player once the page has loaded, after a sign-in that is still finishing (a return from Discord).
 * @returns Nothing.
 */
async function showCurrentPlayer(): Promise<void> {
    const answer: GameClientResult<PlayerIdentity | null> = await signIn(client).current();
    showPlayer(answer.status === "ok" ? answer.value : null);
}

client.on("signedIn", ({ player }) => showPlayer(player));
client.on("signedOut", () => showPlayer(null));
signInButton.addEventListener("click", () => void signInWithDiscord());
signOutButton.addEventListener("click", () => void signOutOfGame());
void showCurrentPlayer();
```
