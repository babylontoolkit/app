# Sign-in

The sign-in part signs the player in with their Discord account, signs them out, and tells who is playing. A player's
ID is `discord:<Discord id>`, the same in every game and on the game server.

```ts
import { signIn } from '@codewrx/discord-game-client/sign-in';
```

The sign-in is kept in the browser: a player who reloads the page, or opens the game in another tab, is still signed
in, and every tab of the game hears a sign-in or a sign-out (the `signedIn` and `signedOut` events of
`client.on`). Sign-in needs the Game Backend's **Sign-in** service; without it every call answers `refused`
`notConfigured`.

## `signIn(client).withDiscord(options?)`

Signs the player in with Discord in a browser, asking Discord for the player's identity and email.

| Option | What it does |
|---|---|
| `mode: 'redirect'` | The page moves to Discord and back. When the game loads again, `createGameClient` finishes the sign-in and `signedIn` fires. The default on a normal page. |
| `mode: 'popup'` | Discord opens in a popup and the page stays. The default inside a frame, such as the App Builder's preview or an embed, where a redirect cannot work. |

The page returns to the `redirectUrl` setting, or by default to the address it left from.

| Answer | When |
|---|---|
| `ok` with the player | The player signed in. A player who is already signed in is answered at once. |
| `refused` `popupBlocked` | The browser blocked the popup. Ask the player to allow pop-ups and press the button again. |
| `refused` `signInCancelled` | The player closed the popup, Discord or Supabase refused (the message carries their words), or a redirect did not leave the page. |
| `refused` `invalidRequest` | There is no browser window. |
| `refused` `notConfigured` | The client has no Game Backend settings. |

With a redirect the page normally leaves before the call answers; the `signedIn` event, or `signIn(client).current()`
after the game loads again, tells the result.

## `signIn(client).withDiscordActivity(code)`

Signs the player in inside a Discord Activity. Pass the `code` that the Discord Embedded App SDK's `authorize`
returned; the Game Backend exchanges it with Discord and the client turns the answer into a session. The game brings
its own Embedded App SDK — the Discord Game Client does not include it.

| Answer | When |
|---|---|
| `ok` with the player | The player signed in. |
| `refused` `invalidRequest` | The code is missing. |
| `refused` `signInCancelled` | The backend's one-time sign-in token was refused. |
| `refused` with the backend's reason | The backend refused the code, e.g. `backendOffline` or `rateLimited`; an unknown reason, or an account without a Discord player ID, is `serverRefused`. |
| `refused` `notConfigured` | The client has no Game Backend settings. |
| `notSent` | The backend could not be reached in time (`offline`, `timeout`, `serverError`). |

## `signIn(client).signOut()`

Signs the player out of this game on this device. Every tab of the game hears it, and `signedOut` fires.

| Answer | When |
|---|---|
| `ok` | The player is signed out. |
| `refused` `notConfigured` | The client has no Game Backend settings. |
| `notSent` `timeout` | The sign-out did not finish within `requestTimeoutMs`. |

## `signIn(client).current()`

Answers who is playing, waiting first for a sign-in that is still finishing (the return from Discord, or a session
read from the browser's storage). `client.player` gives the same player at once, without waiting.

| Answer | When |
|---|---|
| `ok` with the player, or `null` | `null` means nobody is signed in. |
| `refused` `notConfigured` | The client has no Game Backend settings. |
| `notSent` `timeout` | The sign-in did not finish within `requestTimeoutMs`. |

## Reasons

| Reason | Message |
|---|---|
| `popupBlocked` | *The browser blocked the window. Allow pop-ups for this page and try again.* |
| `signInCancelled` | *Sign-in was cancelled.* (or Discord's or Supabase's own words) |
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
