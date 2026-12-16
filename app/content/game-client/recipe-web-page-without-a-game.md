# Recipe: a leaderboard page without a game

The game's website can show its leaderboards on an ordinary web page — the home page, a news post, a tournament page —
without loading the game. The page imports only the client and the leaderboards part, so it carries no multiplayer,
voice, shop or engine code: a small, fast page.

```ts
import { createGameClient } from '@codewrx/discord-game-client';
import { leaderboards } from '@codewrx/discord-game-client/leaderboards';
```

Without a bundler, the script-tag build works too (`CodewrxGameClient.createGameClient`,
`CodewrxGameClient.leaderboards`), but it carries every part.

## How the page works

- **Same settings as the game.** Create the client from the game's `src/config/game-backend.json` (the game ID,
  Supabase address and publishable key — all public). `gameServerUrl` is not needed.
- **No sign-in needed to read.** `listBoards()` and `top()` work for every visitor. On the game's own site the page
  shares the game's sign-in, so a player who signed in to play also sees `mine()`.
- **Drawn on events, not in a loop.** A page is not a game: draw when it opens, when the visitor picks a board, when
  the `signedIn` / `signedOut` events fire, and when the tab becomes visible again. No `requestAnimationFrame`, no
  timer.

```ts
// leaderboard-page.ts — a web page with no game on it: the game's leaderboards on its website. It imports only the
// client and the leaderboards part, so the page carries no multiplayer, voice, shop or engine code, and it draws only
// when something happens (the page opens, the player picks a board, signs in elsewhere on the site, or comes back to
// the tab) — there is no frame loop.

import { createGameClient, type BoardView, type GameClient, type GameClientResult, type ScoreEntry } from "@codewrx/discord-game-client";
import { leaderboards } from "@codewrx/discord-game-client/leaderboards";

/** How many of a board's best scores the page shows. */
const TOP_SCORE_COUNT: number = 20;

/** Milliseconds in one second, for boards whose scores are times. */
const MILLISECONDS_PER_SECOND: number = 1000;

/** Seconds in one minute. */
const SECONDS_PER_MINUTE: number = 60;

/**
 * The game's one client, made from the same public settings as the game (`src/config/game-backend.json`). On the
 * game's own site it shares the game's sign-in, so a player who signed in to play sees their own score here too.
 */
const client: GameClient = createGameClient({
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
});

/** The board picker. */
const boardPicker: HTMLSelectElement = document.querySelector<HTMLSelectElement>("#board") ?? document.createElement("select");

/** The table body of the scores. */
const scoreRows: HTMLElement = document.querySelector<HTMLElement>("#scores") ?? document.createElement("tbody");

/** The line with the signed-in player's own score. */
const myScoreLine: HTMLElement = document.querySelector<HTMLElement>("#my-score") ?? document.createElement("p");

/** The boards the game shows, by ID. */
const boardsById: Map<string, BoardView> = new Map();

/**
 * Writes a score as the board shows it: a time (`1:01.250`) or a number.
 * @param score The score.
 * @param board The board it is on.
 * @returns The score as text.
 */
function formatScore(score: number, board: BoardView): string {
    if (board.scoreFormat !== "time") return score.toLocaleString();
    const totalSeconds: number = score / MILLISECONDS_PER_SECOND;
    const minutes: number = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
    const seconds: string = (totalSeconds % SECONDS_PER_MINUTE).toFixed(3).padStart(6, "0");
    return `${minutes}:${seconds}`;
}

/**
 * Fills the board picker with the game's boards.
 * @returns Nothing.
 */
async function loadBoards(): Promise<void> {
    const answer: GameClientResult<BoardView[]> = await leaderboards(client).listBoards();
    if (answer.status !== "ok") {
        myScoreLine.textContent = answer.message;
        return;
    }
    boardsById.clear();
    boardPicker.replaceChildren(
        ...answer.value.map((board) => {
            boardsById.set(board.boardId, board);
            return new Option(board.name, board.boardId);
        }),
    );
}

/**
 * Draws the picked board: its best scores, and the player's own when someone is signed in.
 * @returns Nothing.
 */
async function showPickedBoard(): Promise<void> {
    const board: BoardView | undefined = boardsById.get(boardPicker.value);
    if (board === undefined) return;
    const topAnswer: GameClientResult<ScoreEntry[]> = await leaderboards(client).top(board.boardId, { limit: TOP_SCORE_COUNT });
    scoreRows.replaceChildren();
    if (topAnswer.status === "ok") {
        for (const entry of topAnswer.value) {
            const row: HTMLTableRowElement = document.createElement("tr");
            for (const cellText of [String(entry.rank), entry.displayName, formatScore(entry.score, board)]) {
                row.insertCell().textContent = cellText;
            }
            scoreRows.append(row);
        }
    }
    await showMyScore(board);
}

/**
 * Shows the signed-in player's own score on a board; a visitor who is not signed in sees nothing.
 * @param board The board.
 * @returns Nothing.
 */
async function showMyScore(board: BoardView): Promise<void> {
    myScoreLine.textContent = "";
    if (client.player === null) return;
    const answer: GameClientResult<ScoreEntry | null> = await leaderboards(client).mine(board.boardId);
    if (answer.status !== "ok") return;
    myScoreLine.textContent =
        answer.value === null
            ? "You have no score on this board yet."
            : `You are #${answer.value.rank} with ${formatScore(answer.value.score, board)}.`;
}

boardPicker.addEventListener("change", () => void showPickedBoard());
client.on("signedIn", () => void showPickedBoard());
client.on("signedOut", () => void showPickedBoard());
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void showPickedBoard();
});

void loadBoards().then(showPickedBoard);
```

## Testing it

- Open the page signed out: the boards and their best scores show.
- Sign in to the game in another tab on the same site, then come back: the page shows your own score.
- Build the page and look at its size: it contains only the client, the leaderboards part and supabase-js.
