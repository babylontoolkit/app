# Profile

The profile part reads the signed-in player's profile in this game, keeps a little of the game's own data for the
player, and lets the player delete their account. Reading and writing a profile need the Game Backend's **Profiles**
service and a signed-in player; a guest is refused `signInRequired`. Deleting the account works without a Game Backend
too.

```ts
import { profile } from '@codewrx/discord-game-client/profile';
```

A profile is:

| Field | What it is |
|---|---|
| `playerId` | `discord:<Discord id>`. |
| `displayName` | The name to show for the player. |
| `avatarUrl` | The player's Discord avatar address, or `null`. |
| `gameData` | The game's own small data for this player: a plain JSON object, `{}` for a new player. |

## `profile(client).read()`

Reads the player's profile in this game.

| Answer | When |
|---|---|
| `ok` with the profile | The player is signed in. |
| `refused` `signInRequired` | Nobody is signed in. |
| `refused` `notConfigured` | The client has no Game Backend settings, or the backend has no profiles. |
| `refused` `backendOffline` | The developer paused the game's online services. |
| `notSent` | The backend could not be reached in time (`offline`, `timeout`, `serverError`). |

## `profile(client).writeGameData(data)`

Replaces the game's data for the player with `data`, a plain JSON object of at most 16 KB, and answers the profile
with the new data. The whole object is replaced, so write every field the game keeps. Saved games, larger or in
several slots, belong in [Saves](/docs/game-client/saves).

| Answer | When |
|---|---|
| `ok` with the profile | The data was kept. |
| `refused` `invalidRequest` | `data` is not a plain object (an array, `null`, a number …). |
| `refused` `limitReached` | `data` is more than 16 KB as JSON. |
| `refused` `signInRequired` | Nobody is signed in. |
| `refused` `notConfigured`, `backendOffline` | As for `read()`. |
| `notSent` | The backend could not be reached in time. |

## `profile(client).deleteMyAccount()`

Deletes the player's account and everything the game keeps about them, then signs the player out on this device
(`signedOut` fires). It works even while the developer has paused the game's online services, so a player can always
leave. Ask the player to confirm first: nothing can be restored.

It works with or without a Game Backend, and removes the player from every layer the game uses:

| Layer | What is removed |
|---|---|
| CODEWRX Player Services | The player's agreement to share their Discord name with this game, their sign-ins to it, and their scores on its simple leaderboards. Their next sign-in to the game asks the question again. Other games are not touched. |
| The Game Backend | The player's account in this game's backend and everything the game keeps there about them. |
| The game server | Nothing is kept there about a player. |

With a Game Backend, its answer is the call's answer: once the backend's account is gone the call answers `ok`, and
CODEWRX is asked next. Without one, CODEWRX's answer is the call's answer.

| Answer | When |
|---|---|
| `ok` | The account is deleted and the player is signed out. |
| `refused` `signInRequired` | Nobody is signed in. |
| `refused` `notConfigured` | The client has neither CODEWRX Player Services nor Game Backend settings. |
| `notSent` | The backend (or, without one, CODEWRX) could not be reached in time; the account was not deleted. |

## Reasons

| Reason | Message |
|---|---|
| `signInRequired` | *Sign in to use this.* |
| `invalidRequest` | *The game data must be a plain object.* |
| `limitReached` | *That is more than this game allows.* |
| `backendOffline` | *Online features are unavailable right now.* |
| `notConfigured` | *This online feature is not set up for this game.* |

## Example

The player's kart colour kept in the profile, and a button that deletes the account:

```ts
// profile.ts — the player's profile: read it, keep the game's own small data for the player (here, the chosen kart
// colour), and let the player delete their account.

import { createGameClient, type GameClient, type GameClientResult, type PlayerProfile } from "@codewrx/discord-game-client";
import { profile } from "@codewrx/discord-game-client/profile";

/** The game's one client, made from its public settings (`src/config/game-backend.json`). */
const client: GameClient = createGameClient({
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
});

/** The kart colour a new player starts with. */
const DEFAULT_KART_COLOUR: string = "red";

/** Where the profile, or a problem, is shown. */
const profileLine: HTMLElement = document.querySelector<HTMLElement>("#profile") ?? document.createElement("p");

/**
 * Reads the kart colour the player chose last time.
 * @returns The colour, or the default for a new player, a guest, or when the backend cannot be reached.
 */
async function loadKartColour(): Promise<string> {
    const answer: GameClientResult<PlayerProfile> = await profile(client).read();
    if (answer.status !== "ok") return DEFAULT_KART_COLOUR;
    const savedColour: unknown = answer.value.gameData.kartColour;
    profileLine.textContent = `${answer.value.displayName}'s kart`;
    return typeof savedColour === "string" ? savedColour : DEFAULT_KART_COLOUR;
}

/**
 * Keeps the player's kart colour. The game data is replaced as a whole, so every field the game keeps is written.
 * @param kartColour The colour the player picked.
 * @returns True when it was kept.
 */
async function saveKartColour(kartColour: string): Promise<boolean> {
    const answer: GameClientResult<PlayerProfile> = await profile(client).writeGameData({ kartColour });
    if (answer.status === "ok") return true;
    // `signInRequired` for a guest, `limitReached` past 16 KB, `notSent` when the backend cannot be reached.
    profileLine.textContent = answer.message;
    return false;
}

/**
 * Deletes the player's account after they confirm; the client then signs out and emits `signedOut`.
 * @returns Nothing; the profile line says what happened.
 */
async function deleteAccount(): Promise<void> {
    if (!window.confirm("Delete your account and everything this game keeps about you?")) return;
    const answer: GameClientResult<void> = await profile(client).deleteMyAccount();
    profileLine.textContent = answer.status === "ok" ? "Your account was deleted." : answer.message;
}

document.querySelector<HTMLButtonElement>("#delete-account")?.addEventListener("click", () => void deleteAccount());
document.querySelector<HTMLSelectElement>("#kart-colour")?.addEventListener("change", (changeEvent: Event) => {
    const colourPicker: HTMLSelectElement = changeEvent.currentTarget as HTMLSelectElement;
    void saveKartColour(colourPicker.value);
});
void loadKartColour().then((kartColour: string) => {
    profileLine.dataset.kartColour = kartColour;
});
```
