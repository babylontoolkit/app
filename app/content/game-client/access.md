# Access

The access part answers one question: may this player play this game? The developer picks the game's play mode in
the App Builder's Game Services panel (*Who can play*), and the backend checks it on every call.

```ts
import { access } from '@codewrx/discord-game-client/access';
```

| Play mode | Who may play |
|---|---|
| `anyone` | Everybody, signed in or not. |
| `discord_player` | Players signed in with Discord. A guest is refused `signInRequired`. |
| `discord_invite_only` | Players signed in with Discord whose Discord username is on the game's invite list. When the list cannot be checked, nobody gets in (`cannotCheckPlayList`). |

A backend set up before the play modes existed answers as `anyone`.

In the panel the modes are called **Anyone** (the default), **Discord Player** and **Discord Invite Only**. The two
sign-in modes can be picked only once the game's Discord sign-in is Ready, and they take effect at once. Each game
has its own Discord Invite Only list, with a note per entry; a person's first sign-in locks their entry to their
Discord account, and the developer can free it again. Picking another mode keeps the list. See
[Recipe: a Discord Invite Only game](/docs/game-client/recipe-invite-only-game).

## `access(client).canPlay()`

Asks whether the current player, or a guest, may play. It never signs anybody in, so it suits a start screen that
labels its Play button. A refusal to play is still an `ok` answer, with `allowed: false`:

| Field | What it is |
|---|---|
| `allowed` | `true` when the player may play. |
| `mode` | The game's play mode: `anyone`, `discord_player` or `discord_invite_only`. |
| `reason` | Why not, or `null` when allowed: `signInRequired`, `notAllowedToPlay`, `notOnInviteList` or `cannotCheckPlayList`. |
| `triedUsername` | The Discord username the invite list did not have, or `null`. |

| Answer | When |
|---|---|
| `ok` with the check | The backend answered. |
| `refused` `notConfigured` | The client has no Game Backend settings. |
| `refused` `backendOffline` | The developer paused the game's online services. |
| `notSent` | The backend could not be reached in time (`offline`, `timeout`, `serverError`). |

## `access(client).requirePlay()`

Makes sure the player may play before the game starts. When the play mode needs a signed-in player and nobody is
signed in, it first signs the player in with Discord (as `signIn(client).withDiscord()` does: a redirect, or a popup
inside a frame), then checks again.

| Answer | When |
|---|---|
| `ok` | The player may play. |
| `refused` `notOnInviteList` | The game is invite only and the player is not on the list. The message names the Discord username that was tried. |
| `refused` `notAllowedToPlay` | The game is not open to this player. |
| `refused` `cannotCheckPlayList` | The game is invite only and the list cannot be checked right now. |
| `refused` `popupBlocked`, `signInCancelled` | The sign-in it started did not finish (see [Sign-in](/docs/game-client/sign-in)). |
| `refused` `notConfigured` | The client has no Game Backend settings. The game can still run offline. |
| `refused` `backendOffline` | The developer paused the game's online services. |
| `notSent` | The backend could not be reached in time (`offline`, `timeout`, `serverError`). |

## Reasons

| Reason | Message |
|---|---|
| `signInRequired` | *Sign in to use this.* |
| `notAllowedToPlay` | *This game is not open to you.* |
| `notOnInviteList` | *This game is invite only, and your Discord account is not on the list.* — from `requirePlay()`, *This game is invite only, and `<username>` is not on the list.* |
| `cannotCheckPlayList` | *The game cannot check who may play right now. Try again soon.* |
| `backendOffline` | *Online features are unavailable right now.* |
| `notConfigured` | *This online feature is not set up for this game.* |

## Example

The start screen from [Start here](/docs/game-client/start-here): `canPlay()` labels the Play button, and `requirePlay()` lets the
player in, signing them in first when the game needs it.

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
