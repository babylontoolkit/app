# Saves

The saves part keeps the player's saved games in the Game Backend, in named slots, so a game saved on one device
opens on another. Each player sees only their own slots. It needs the Game Backend's **Saves** service and a
signed-in player who may play the game; a guest is refused `signInRequired`.

```ts
import { saves } from '@codewrx/discord-game-client/saves';
```

A slot is:

| Field | What it is |
|---|---|
| `slot` | The slot's name: 1 to 64 letters, digits, `_` or `-` (`slot-1`, `autosave`, `chapter_2`). |
| `data` | Any JSON value the game saved. |
| `revision` | Goes up by one with every write. Keep it: the next write passes it back. |
| `updatedAt` | When the slot was last written (ISO 8601). |

Each game has two limits, set in the App Builder's **Game Services** panel: at most `max_save_slots` slots per player
(10 by default) and at most `max_save_bytes` per slot as JSON (256 KB by default).

## Revisions and conflicts

A player may play on a laptop and a phone. If both kept writing blindly, the later write would silently throw away
progress made on the other device. So every write names the revision it read:

- a new slot is written with `expectedRevision` `null`;
- an existing slot with the `revision` the game last read or wrote.

When the slot changed since — another device wrote it, or deleted it — the write is refused `saveConflict`, and the
refusal carries the copy stored now in `stored` (`null` when the slot was deleted). The game decides: load the stored
copy, keep its own by writing again with `stored.revision`, or ask the player. `stored` appears only on a
`saveConflict` refusal; it is absent on every other answer, and when the stored copy could not be read.

## `saves(client).write(slot, data, expectedRevision)`

Writes one slot and answers it as stored, with its new revision.

| Answer | When |
|---|---|
| `ok` with the slot | The slot was written; keep `revision` for the next write. |
| `refused` `saveConflict` | The slot changed on another device; `stored` is the copy stored now, or `null` when it was deleted. |
| `refused` `limitReached` | The data is larger than `max_save_bytes`, or a new slot would pass `max_save_slots`. |
| `refused` `invalidRequest` | A bad slot name, `data` left out, or an `expectedRevision` that is not `null` or a whole number. Nothing is sent. |

## `saves(client).read(slot)`

Reads one slot with its data.

| Answer | When |
|---|---|
| `ok` with the slot | The player has that slot. |
| `refused` `notFound` | The player has no slot of that name. |
| `refused` `invalidRequest` | A bad slot name. Nothing is sent. |

## `saves(client).list()`

Lists the player's slots in this game, by name, without their data: `{ slot, revision, updatedAt, sizeBytes }` for
each. Use it for a load screen, then `read` the slot the player picks.

## `saves(client).remove(slot)`

Deletes one slot. Deleting a slot that is not there is not an error. A device that still holds the slot's revision
gets `saveConflict` with `stored: null` at its next write.

## Answers every call shares

| Answer | When |
|---|---|
| `refused` `signInRequired` | Nobody is signed in. |
| `refused` `notAllowedToPlay`, `notOnInviteList` | The game's play mode does not let this player in (see [Access](/docs/game-client/access)). |
| `refused` `backendOffline` | The developer paused the game's online services. |
| `refused` `notConfigured` | The client has no Game Backend settings, or the backend has no saves. |
| `notSent` | The backend could not be reached in time (`offline`, `timeout`, `serverError`). Keep the save on the device and try again. |

## Reasons

| Reason | Message |
|---|---|
| `saveConflict` | *This save was changed somewhere else. Load it again before saving.* |
| `limitReached` | *That is more than this game allows.* |
| `notFound` | *That could not be found.* |
| `signInRequired` | *Sign in to use this.* |
| `backendOffline` | *Online features are unavailable right now.* |

## Example

A save, load and delete flow with conflict handling — the [Cloud saves recipe](/docs/game-client/recipe-cloud-saves) explains it:

```ts
// cloud-saves.ts — cloud saves with a load screen: list the player's slots, load one, save over it with the revision
// it was loaded at, and settle a conflict when the same slot was saved on another device in the meantime.

import { createGameClient, type GameClient, type GameClientResult, type GameClientSettings, type SaveSlot, type SaveSlotSummary } from "@codewrx/discord-game-client";
import { saves } from "@codewrx/discord-game-client/saves";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/** What the game keeps in a save slot. */
interface KartRacerSave {
    /** The highest unlocked track. */
    unlockedTrack: number;
    /** Coins earned. */
    coins: number;
}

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

/** The game's one client. */
const client: GameClient = createGameClient(gameBackend);

/** The game's progress in memory. */
let progress: KartRacerSave = { unlockedTrack: 1, coins: 0 };

/** The slot being played, and the revision it was loaded or last saved at (`null` for a slot not saved yet). */
const current: { slot: string; revision: number | null } = { slot: "slot-1", revision: null };

/**
 * Fills the load screen with the player's slots.
 * @returns The slots, newest first; empty when nothing could be read.
 */
async function listSaves(): Promise<SaveSlotSummary[]> {
    const answer: GameClientResult<SaveSlotSummary[]> = await saves(client).list();
    if (answer.status !== "ok") {
        console.warn(answer.message);
        return [];
    }
    return [...answer.value].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt));
}

/**
 * Loads one slot into the game, remembering its revision for the next save.
 * @param slot The slot's name.
 * @returns True when the slot was loaded; a slot that does not exist yet starts a new game.
 */
async function loadGame(slot: string): Promise<boolean> {
    const answer: GameClientResult<SaveSlot> = await saves(client).read(slot);
    if (answer.status === "refused" && answer.reason === "notFound") {
        progress = { unlockedTrack: 1, coins: 0 };
        current.slot = slot;
        current.revision = null;
        return true;
    }
    if (answer.status !== "ok") {
        console.warn(answer.message);
        return false;
    }
    progress = answer.value.data as KartRacerSave;
    current.slot = slot;
    current.revision = answer.value.revision;
    return true;
}

/**
 * Saves the game's progress to the current slot.
 * @returns True when it was saved.
 */
async function saveGame(): Promise<boolean> {
    const answer: GameClientResult<SaveSlot> = await saves(client).write(current.slot, progress, current.revision);
    if (answer.status === "ok") {
        current.revision = answer.value.revision;
        return true;
    }
    if (answer.status === "refused" && answer.reason === "saveConflict") return settleConflict(answer.stored);
    // Not saved (offline, paused, a limit): keep playing; the next save tries again.
    console.warn(answer.message);
    return false;
}

/**
 * Settles a conflict: the slot was saved (or deleted) on another device since this one loaded it. This game keeps
 * whichever copy has gone further; a game could also ask the player.
 * @param stored The copy stored now, `null` when it was deleted, or `undefined` when it could not be read.
 * @returns True when the game's own copy was saved after all.
 */
async function settleConflict(stored: SaveSlot | null | undefined): Promise<boolean> {
    if (stored === undefined) return false;
    const storedProgress: KartRacerSave | null = stored === null ? null : (stored.data as KartRacerSave);
    const storedIsFurther: boolean = storedProgress !== null && storedProgress.unlockedTrack > progress.unlockedTrack;
    if (stored !== null && storedIsFurther) {
        progress = storedProgress as KartRacerSave;
        current.revision = stored.revision;
        return false;
    }
    // Write over the stored copy once: name its revision (or `null` to make the deleted slot again). Another conflict
    // now means a third device is saving too; the next save tries again.
    const overwriteRevision: number | null = stored === null ? null : stored.revision;
    const answer: GameClientResult<SaveSlot> = await saves(client).write(current.slot, progress, overwriteRevision);
    if (answer.status !== "ok") return false;
    current.revision = answer.value.revision;
    return true;
}

/**
 * Deletes a slot from the load screen.
 * @param slot The slot's name.
 */
async function deleteSave(slot: string): Promise<void> {
    const answer: GameClientResult<void> = await saves(client).remove(slot);
    if (answer.status !== "ok") console.warn(answer.message);
}

/**
 * Signs in, then loads the newest slot or starts a new game.
 * @returns Nothing.
 */
async function startGame(): Promise<void> {
    const player = await signIn(client).current();
    if (player.status !== "ok" || player.value === null) {
        await signIn(client).withDiscord();
        return;
    }
    const slots: SaveSlotSummary[] = await listSaves();
    await loadGame(slots[0]?.slot ?? "slot-1");
}

/** Saves when a race ends. */
document.addEventListener("race-finished", () => void saveGame());

/** The load screen's delete buttons name their slot in `data-slot`. */
document.querySelectorAll<HTMLButtonElement>("button[data-slot]").forEach((button) => {
    button.addEventListener("click", () => void deleteSave(button.dataset.slot ?? ""));
});

void startGame();
```
