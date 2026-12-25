# Leaderboards

The leaderboards part lists the game's boards, reads their best scores, the scores around the player's own and the
player's own, and posts the player's score to a Casual board. It works in a game and on a plain web page with no
game on it. Simple boards work from the first day, on CODEWRX Player Services; custom boards need the Game Backend's
**Leaderboards** service.

```ts
import { leaderboards } from '@codewrx/discord-game-client/leaderboards';
```

Reading needs no sign-in: anyone may see a board. Posting, and reading the player's own scores, needs a signed-in
player.

## Simple and custom boards

A board lives in one of two homes, and the same calls serve both:

| Board | Where it lives | What it is |
|---|---|---|
| Simple | CODEWRX Player Services | Ready once `enabled` is `true` in the settings file, with nothing else to set up: a game made from a starter lists one, `high-score` (*High score*); a game with no list gets the automatic `high-scores`. Always Casual, never reset, at most 5 a game. The player signs in through CODEWRX sign-in. |
| Custom | Your Game Backend | Every rule on this page: Casual or Competitive, seasons and resets, as many as you need. |

Simple boards are listed in the game's settings file as `defaultLeaderboards` (below), or made in the App Builder's
**Game Services ▸ Leaderboards** section. Custom boards are made in that section. A board ID lives in one place: the App
Builder refuses a simple board whose ID a custom board uses, and the other way round. `listBoards()` marks each board with
its `home`, and every other call finds the board's home by itself — the game never chooses. If an ID ever exists in
both, the Game Backend's board is the one the game sees. Custom boards keep working while CODEWRX cannot be reached,
and a score for a simple board posted meanwhile waits on the device.

Posting to a simple board needs a sign-in through CODEWRX, which every browser sign-in is since 3.2.0. A player
signed in inside a [Discord Activity](/docs/game-client/sign-in#signinclientwithdiscordactivitycode) can read simple boards and
posts to custom boards only.

A simple board is a **top 10**: CODEWRX stores its ten best scores and nothing else, and no setting changes that. A
custom board, in your own Game Backend, has no such limit.

## Default leaderboards in the settings file

A game lists its simple boards in `src/config/game-backend.json`, and the App Builder makes them on CODEWRX Player
Services by itself: when the project opens, when the list changes, and before the game is published. No Game
Backend, no Supabase, no panel:

```json
"defaultLeaderboards": [
  { "boardId": "arcade-high", "name": "Arcade" },
  { "boardId": "rush-high", "name": "Level Rush" },
  { "boardId": "fastest-clear", "name": "Fastest clear", "sortOrder": "low", "scoreFormat": "time", "minimumScore": 1000 }
]
```

| Field | What it is |
|---|---|
| `boardId` | Required. Lowercase letters and digits joined by single dashes, at most 64 characters. The game posts and reads by it. |
| `name` | Required. The name players see, 1 to 100 characters. |
| `sortOrder` | `"high"` (default): a bigger score ranks first. `"low"`: a smaller one does (times, strokes). |
| `scoreFormat` | `"number"` (default) or `"time"` (milliseconds). |
| `keep` | Which score stands for a player: `"best"` (default) or `"latest"`. `"total"` is for custom boards only: a simple board stores its top 10, so it cannot add up a total. |
| `minimumScore`, `maximumScore` | The lowest and highest score the board takes. Missing or `null`: no limit. |

The rules of the list:

- **At most five.** A longer list is refused whole. Competitive boards, seasons, resets and more than five boards
  are custom boards, in a Game Backend. An entry with `"kind": "competitive"` or a `reset` is refused and says so.
- **The starters list `high-score`.** A game made from a starter ships `[{ "boardId": "high-score", "name": "High score" }]`: set `"enabled": true` (the starters ship it `false`), post to `high-score` and it works, or replace it with your own boards.
- **`high-scores` makes room.** Every new game also gets the automatic `high-scores`. When the list does not name it and it has
  no scores, it is archived, so five listed boards fit. List it to keep it.
- **Taking a board out of the list deletes nothing.** Archive it in **Game Services ▸ Leaderboards** when it should go;
  archiving a simple board deletes its scores.
- **Scores keep their meaning.** A board's rules (`sortOrder`, `scoreFormat`, `keep`, the limits) change only while
  it has no scores. Once it has some, a different rule in the list is reported in **Game Services ▸ Leaderboards** and the
  board keeps its rules; give the board a new ID instead. A new `name` always applies.
- **One bad entry blocks nothing.** Each refused entry is reported by its ID, and the others are made.
- **A missing or empty list changes nothing**: the game keeps the boards it has.

A board made or edited in **Game Services ▸ Leaderboards** is written into the list when the file has one, and a listed
board archived there is taken out, so the file and the boards agree.

The boards live on the App Builder that opened the project: a local App Builder keeps its own. Open the project on
codewrx.ai, or publish it from there, and the same list makes the same boards there.

## Import custom boards from a file

A game with many custom boards does not need them typed in one by one. In **Game Services ▸ Leaderboards**, under your
Game Backend's boards, press **Import boards** and choose a JSON file:

```json
[
  { "boardId": "fastest-lap", "name": "Fastest lap", "sortOrder": "low", "scoreFormat": "time" },
  { "boardId": "race-wins", "name": "Race wins", "keep": "total" },
  { "boardId": "ranked-race", "name": "Ranked race", "reset": "monthly", "kind": "competitive" }
]
```

`boardId` and `name` are required. The other settings are `sortOrder`, `scoreFormat`, `keep`, `minimumScore`,
`maximumScore`, `reset` and `kind`, with the values under [A board](#a-board); a missing one has the default of the
**New board** form (`high`, `number`, `best`, no limits, `never`, `casual`).

- **You see it first.** The panel lists the new boards and any it cannot make, with the reason. Nothing is made until you press **Create**.
- **Boards you already have are left as they are**, with their scores, so you can add boards to the file and import it again.
- **A field it does not know is refused**, so a misspelled setting never makes a board with the wrong rules.
- **At most 200 boards** a file.

## Casual and Competitive boards

Each custom board, set up in the App Builder's **Game Services** panel, is one of two kinds (a simple board is always
`casual`):

| Kind | Who posts | Use it for |
|---|---|---|
| `casual` | The game, with `post`. | Lap times, high scores, anything the player's own device can report. |
| `competitive` | Only the game server, which confirms that the player was in the match. | Ranked matches, prizes, anything worth cheating for. |

The client never posts to a Competitive board: `post` is refused `competitiveBoard` (*This board only takes scores
the game server confirms.*). The game server sends those scores to the Game Backend itself.

### Competitive boards: send the match result to your game server

After a match, the game (or the room's code on the server) sends each player's result to the game server, which checks
that the player was in that match and passes the score on to the Game Backend. The game's entry on the game server
needs a score key, which the **Game Services** panel's Leaderboards section gives you.

```ts
const response = await fetch(`${gameServerUrl}/game-server/scores/confirm`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${await client.accessToken()}` },
  body: JSON.stringify({ gameId: 'my-kart-racer', sessionName: 'race-12', boardId: 'ranked-race', score: 61250 }),
});
```

The body is `{ gameId, sessionName, boardId, score, metadata? }`, with the player's own access token.

| Answer | When |
|---|---|
| 202 `{ ok: true, queued: true }` | Accepted. The score waits on the game server until the Game Backend takes it, and counts once however often it is sent. |
| 403 `notInMatch` | The player did not join that session of the game in the last 24 hours. |
| 409 `noScoreKey` | The game server has no score key for this game. |
| 401 `signInRequired` | No valid access token for this game's backend. |

A dedicated server can report results itself, without a player's token — see "Checked scores" in the game server's
README.

## A board

| Field | What it is |
|---|---|
| `boardId` | The board's ID: lowercase letters and digits joined by single dashes (`lap-time`). |
| `name` | The name to show. |
| `sortOrder` | `high`: a greater score ranks first; `low`: a smaller one does (a lap time). |
| `scoreFormat` | `number`, or `time` for a score in milliseconds to show as a time. |
| `kind` | `casual` or `competitive`. |
| `season` | The current season's number. A board that resets `daily`, `weekly` or `monthly` starts a new season by itself. |
| `keep` | Which of a player's scores counts: their `best`, their `latest`, or the `total` of all of them. |
| `reset` | When a new season starts: `never`, `daily`, `weekly`, `monthly`, or `manual` (from the panel). |
| `minimumScore`, `maximumScore` | The range the board takes, or `null` for no limit. |
| `home` | Where the board lives: `backend` (a custom board in your Game Backend) or `codewrx` (a simple board on CODEWRX Player Services). Present when the game's settings name `playerServices`; a game with only a Game Backend gets no `home`, which means `backend`. |

A score entry is `{ rank, playerId, displayName, avatarUrl, score, achievedAt }`. Ties share a rank.

## `leaderboards(client).listBoards()`

Lists the boards the game shows, by name. Boards the developer hid are left out; finished (archived) ones are left out
of the list but stay readable by ID. A game with both homes gets the Game Backend's boards first, then the simple
boards; the list is answered when at least one of the two homes could be read.

## `leaderboards(client).post(boardId, score, metadata?)`

Posts the signed-in player's score to a Casual board and answers `{ rank, queued }`. `metadata` is an optional small
JSON object (at most 2 KB) kept with the score, such as the kart the player drove. The board's `keep` rule decides
whether the score replaces the player's last one, beats it, or adds to it.

| Answer | When |
|---|---|
| `ok` `{ rank, queued: false }` | The score was posted. `rank` is the player's rank now (`null` when the score did not make a simple board's top 10, or while the developer has hidden the player). |
| `ok` `{ rank: null, queued: true }` | The score could not be sent (offline, no answer in time). It is kept on this device and sent later. |
| `refused` `competitiveBoard` | The board is Competitive: only the game server posts to it. |
| `refused` `scoreOutOfRange` | The score is outside the board's `minimumScore` – `maximumScore`. |
| `refused` `limitReached` | The metadata is over 2 KB. |
| `refused` `rateLimited` | More than 30 posts in a minute. |
| `refused` `notFound` | No such board, or it is archived. |
| `refused` `signInRequired` | Nobody is signed in — for a simple board, nobody is signed in through CODEWRX sign-in. Nothing is kept. |
| `refused` `invalidRequest` | A bad board ID, a score that is not a finite number, or metadata that is not a plain object. Nothing is sent. |

### Scores kept while offline

A Casual score that cannot be sent is kept in the browser's storage (at most `MAXIMUM_PENDING_SCORES`, 50, per game;
past it the oldest is dropped) for the player who posted it, whichever home its board lives in. They are sent, oldest
first, each to its board's home:

- when the game calls `flushPendingScores()` — for example on the browser's `online` event;
- at the player's next sign-in, by itself.

A kept score is only ever sent for the player who posted it. Purchases are never kept this way.

## `leaderboards(client).flushPendingScores()`

Sends the signed-in player's kept scores, oldest first, and answers how many were sent.

| Answer | When |
|---|---|
| `ok` with a count | Every kept score was sent, or dropped because the board refused it (out of range, archived, Competitive). `0` when none were kept. |
| `ok` with a count, some left | Some were sent, then a home could not be reached; its scores wait for next time. One home being unreachable never holds back the other's scores. |
| `notSent`, or `refused` `backendOffline` / `rateLimited` / `signInRequired` | Nothing could be sent now; every kept score stays. |

## `leaderboards(client).top(boardId, options?)`

Reads a board's best scores, best first. `options.limit` is how many (1 to 100, default 10; a simple board has 10 at most); `options.season` reads an
earlier season by number. No sign-in needed.

## `leaderboards(client).aroundMe(boardId, options?)`

Reads the scores just above and below the signed-in player's own on the current season, with the player's own among
them: `options.window` above and below (1 to 25, default 5). Empty when the player has no score there; refused
`signInRequired` for a visitor.

## `leaderboards(client).mine(boardId)`

Reads the signed-in player's own score on the current season, or `null` when they have none there.

## Answers every call shares

| Answer | When |
|---|---|
| `refused` `notFound` | No such board, or the developer hid it. |
| `refused` `backendOffline` | The developer paused the game's online services. |
| `refused` `notConfigured` | The client has neither CODEWRX Player Services nor Game Backend settings, or the backend has no leaderboards. |
| `refused` `notAllowedToPlay`, `notOnInviteList` | Posting only: the game's play mode does not let this player in (see [Access](/docs/game-client/access)). |
| `notSent` | The board's home could not be reached in time (`offline`, `timeout`, `serverError`). |

## Reasons

| Reason | Message |
|---|---|
| `competitiveBoard` | *This board only takes scores the game server confirms.* |
| `scoreOutOfRange` | *That score is outside what this leaderboard accepts.* |
| `rateLimited` | *Too many requests. Wait a moment and try again.* |
| `limitReached` | *That is more than this game allows.* |
| `notFound` | *That could not be found.* |
| `signInRequired` | *Sign in to use this.* |

## Example

An end-of-race screen — the [Leaderboard screen recipe](/docs/game-client/recipe-leaderboard-screen) explains it:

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
