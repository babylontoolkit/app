# Recipe: cloud saves

Cloud saves keep a player's progress in the game's Game Backend, so a race won on the laptop is there on the phone.
This recipe turns the Saves service on, then builds a load screen, a save after every race and a fair answer when
the same slot was saved on two devices, with [`saves(client)`](/docs/game-client/saves).

## 1. Turn saves on in the App Builder

1. Open the project, choose **Game Services** in the ⋯ project menu and set up the Game Backend if it is not set up yet. **Saves** is one of its
   services; it is Ready once setup finishes.
2. In **Saves**, set how many slots each player may have (10 by default) and how large one slot may be (256 KB by
   default). A write past either limit is refused `limitReached`.
3. **Players** shows each player's slots and lets you delete them, for a player who asks you to.

Saves need a signed-in player who may play the game: a guest is refused `signInRequired`, and the game's
[play mode](/docs/game-client/access) applies to saves too.

## 2. Load, save, settle

- **Load screen**: `list()` gives every slot's name, revision, last write time and size, without the data; `read()`
  the one the player picks and keep its `revision`.
- **Save**: `write(slot, data, revision)` with the revision kept from the load or the last save — `null` for a slot
  that is new. Keep the answer's `revision` for the next save.
- **Conflict**: when the slot was saved (or deleted) on another device in the meantime, the write is refused
  `saveConflict`, and `stored` holds the copy stored now (`null` when it was deleted). Load it, keep yours by writing
  again with `stored.revision`, or ask the player which to keep — never write with a guessed revision.
- **Offline**: a `notSent` answer means nothing was saved. Keep playing and save again later; keep a local copy if
  the game must survive a closed tab without a connection.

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

## Testing it

- Save on one browser, open the game in another browser (or a private window) signed in with the same Discord
  account, and load: the same slot, the same revision.
- Load the same slot in both, save in one, then save in the other: the second save is refused `saveConflict` and
  `stored` is the first one's copy.
- Delete the slot in the App Builder's **Players** section: the next `read` answers `notFound`, and a device still
  holding the old revision gets `saveConflict` with `stored: null`.
