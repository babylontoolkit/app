# Recipe: a leaderboard screen

An end-of-race screen that posts the player's lap time, then shows the best times, the times around the player's own
and where the player stands — and keeps a time posted while offline until it can be sent. It uses
[`leaderboards(client)`](/docs/game-client/leaderboards).

## 1. Make the board in the App Builder

1. Open the project, choose **Game Services** in the ⋯ project menu and set up the Game Backend if it is not set up yet. **Leaderboards** is one
   of its services.
2. In **Leaderboards**, add a board: ID `lap-time`, sort **Low** (a smaller time is better), format **Time**, keep
   **Best**, reset **Weekly**, kind **Casual**, and a range that rules out impossible times (a minimum lap of 20 s,
   20000). A score outside the range is refused `scoreOutOfRange`.
3. Pick **Competitive** instead for a board worth cheating for: the game then only reads it, and the game server posts
   the scores of matches it saw. After a match, send each result to the game server's `/game-server/scores/confirm`
   with the player's access token (see
   [Competitive boards](/docs/game-client/leaderboards#competitive-boards-send-the-match-result-to-your-game-server)); `post` on
   that board is refused `competitiveBoard`.

## 2. Post, then show

- **Post** the lap time in milliseconds with `post('lap-time', lapTimeMs)`. `ok` gives the player's new rank; a
  `queued` answer means the player is offline and the time is kept on the device — say so, it is not lost.
- **Show** `top('lap-time', { limit: 10 })` for everyone, and for a signed-in player `aroundMe('lap-time')` (the
  times just above and below their own) or `mine('lap-time')`.
- **Back online**: call `flushPendingScores()` on the browser's `online` event. The next sign-in sends kept times too.

```ts
// leaderboard-screen.ts — a game's end-of-race leaderboard screen: post the lap time to a Casual board, then show the top
// ten, the scores around the player's own and their best. A time posted while offline is kept on the device and sent
// when the game is back online. A Competitive board is only read: the game server posts its scores.

import { createGameClient, type BoardView, type GameClient, type GameClientResult, type ScoreEntry } from "@codewrx/discord-game-client";
import { leaderboards, type PostedScore } from "@codewrx/discord-game-client/leaderboards";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/** The Casual board the game posts lap times to. */
const LAP_TIME_BOARD: string = "lap-time";

/** How many of the best times the screen shows. */
const TOP_SCORE_COUNT: number = 10;

/** How many times above and below the player's own the screen shows. */
const AROUND_ME_WINDOW: number = 3;

/** Milliseconds in one second: lap times are posted in milliseconds and shown in seconds. */
const MILLISECONDS_PER_SECOND: number = 1000;

/** The game's one client, made from its public settings (`src/config/game-backend.json`). */
const client: GameClient = createGameClient({
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
});

/** The screen's status line. */
const statusLine: HTMLElement = document.querySelector<HTMLElement>("#board-status") ?? document.createElement("p");

/** The list of the best times. */
const topList: HTMLElement = document.querySelector<HTMLElement>("#top") ?? document.createElement("ol");

/** The list of the times around the player's own. */
const aroundList: HTMLElement = document.querySelector<HTMLElement>("#around-me") ?? document.createElement("ol");

/**
 * Fills a list with score entries; the player's own entry is marked.
 * @param list The list element.
 * @param entries The entries.
 */
function fillList(list: HTMLElement, entries: ScoreEntry[]): void {
    list.replaceChildren(
        ...entries.map((entry) => {
            const item: HTMLLIElement = document.createElement("li");
            item.textContent = `#${entry.rank} ${entry.displayName} — ${(entry.score / MILLISECONDS_PER_SECOND).toFixed(3)} s`;
            item.classList.toggle("is-me", entry.playerId === client.player?.playerId);
            return item;
        }),
    );
}

/**
 * Posts a finished lap's time and tells the player where it put them.
 * @param lapTimeMs The lap time, in milliseconds.
 * @returns Nothing.
 */
async function postLapTime(lapTimeMs: number): Promise<void> {
    if (client.player === null) {
        statusLine.textContent = "Sign in to put your time on the leaderboard.";
        return;
    }
    const answer: GameClientResult<PostedScore> = await leaderboards(client).post(LAP_TIME_BOARD, lapTimeMs, { kart: "red" });
    if (answer.status !== "ok") {
        // `scoreOutOfRange`, `rateLimited`, `backendOffline` … with a sentence to show.
        statusLine.textContent = answer.message;
        return;
    }
    if (answer.value.queued) {
        statusLine.textContent = "You are offline. Your time is saved and will be sent when you are back online.";
        return;
    }
    statusLine.textContent = answer.value.rank === null ? "Time posted." : `You are #${answer.value.rank}!`;
}

/**
 * Shows the board: the best times, the times around the player's, and the player's best.
 * @returns Nothing.
 */
async function showBoard(): Promise<void> {
    const topAnswer: GameClientResult<ScoreEntry[]> = await leaderboards(client).top(LAP_TIME_BOARD, { limit: TOP_SCORE_COUNT });
    if (topAnswer.status === "ok") fillList(topList, topAnswer.value);
    if (client.player === null) return;
    const aroundAnswer: GameClientResult<ScoreEntry[]> = await leaderboards(client).aroundMe(LAP_TIME_BOARD, {
        window: AROUND_ME_WINDOW,
    });
    if (aroundAnswer.status === "ok") fillList(aroundList, aroundAnswer.value);
}

/**
 * Lists the competitive boards, which the game only reads.
 * @returns The names of the boards only the game server posts to.
 */
async function competitiveBoardNames(): Promise<string[]> {
    const answer: GameClientResult<BoardView[]> = await leaderboards(client).listBoards();
    if (answer.status !== "ok") return [];
    return answer.value.filter((board) => board.kind === "competitive").map((board) => board.name);
}

/**
 * Runs the end-of-race screen.
 * @param lapTimeMs The lap time, in milliseconds.
 * @returns Nothing.
 */
export async function showRaceResult(lapTimeMs: number): Promise<void> {
    await postLapTime(lapTimeMs);
    await showBoard();
}

// Back online: send the times kept while offline, then draw the board again.
window.addEventListener("online", () => {
    void leaderboards(client)
        .flushPendingScores()
        .then(() => showBoard());
});

/** The screen's sign-in button. */
document.querySelector<HTMLButtonElement>("#sign-in")?.addEventListener("click", () => void signIn(client).withDiscord());

void competitiveBoardNames().then((names) => {
    if (names.length > 0) statusLine.title = `Ranked by the game server: ${names.join(", ")}`;
});
```

## Testing it

- Finish a race signed in: the time appears in the top list and around the player's own.
- Turn the network off in the browser's DevTools, finish a race: the screen says the time is saved. Turn it back
  on: the `online` event sends it, and the board shows it.
- Post to a Competitive board from the game: it is refused `competitiveBoard`, and nothing is kept.
