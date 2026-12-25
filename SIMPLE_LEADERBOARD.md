# Simple Leaderboards: Developer Guide

How to give your game online leaderboards with **no backend**: no Supabase, no server and no setup panel. You list
the boards in one file, and the App Builder makes them for you.

- [1. What you get](#1-what-you-get)
- [2. Quick start](#2-quick-start)
- [3. The `defaultLeaderboards` list](#3-the-defaultleaderboards-list)
- [4. Ready-made boards for common games](#4-ready-made-boards-for-common-games)
- [5. When your boards are made, and where to see them](#5-when-your-boards-are-made-and-where-to-see-them)
- [6. Posting and reading scores in your game](#6-posting-and-reading-scores-in-your-game)
- [7. Changing boards later](#7-changing-boards-later)
- [8. Messages in Game Services ▸ Leaderboards](#8-messages-in-game-services--leaderboards)
- [9. `enabled`: the one switch](#9-enabled-the-one-switch)
- [10. Sign-in](#10-sign-in)
- [11. When you need a Game Backend instead](#11-when-you-need-a-game-backend-instead)
- [12. Troubleshooting](#12-troubleshooting)

---

## 1. What you get

Every game made in the App Builder already has these, while `"enabled"` is `true` in `src/config/game-backend.json`
(every starter ships it; see [§9](#9-enabled-the-one-switch)):

- **Discord sign-in** through CODEWRX. Players get a *Sign in with Discord* button at the bottom right of the page.
- **Up to 5 simple leaderboards** on CODEWRX Player Services. Anyone can read them. A signed-in player can post to
  them.

Every starter template comes with one board already listed, **High score**:

```json
"defaultLeaderboards": [
  { "boardId": "high-score", "name": "High score" }
]
```

Post to `high-score` and it works. To have your own boards instead (one per mode, a fastest-time board, a
fewest-moves board…), change that list in `src/config/game-backend.json`. Rename it, add up to four more, or
replace it.

| Simple boards can… | Simple boards can't… (you need a [Game Backend](#11-when-you-need-a-game-backend-instead)) |
|---|---|
| rank by highest or lowest score | have more than 5 boards, or keep more than the top 10 scores on each |
| show a score as a number or as a time | be Competitive (only a game server can post scores) |
| keep each player's best or latest score | reset daily, weekly or monthly, or have seasons |
| refuse scores outside a range you set | add up a running total |
| keep scores posted while offline and send them later | |

**Each board is a top 10.** CODEWRX stores the ten best scores of each simple board, so at most 50 a game. A score that
isn't good enough for the top 10 isn't stored, and when a new one gets in, the lowest one is deleted. This limit is the
same for every game and there is no setting for it. For longer leaderboards, use your own
[Game Backend](#11-when-you-need-a-game-backend-instead).

---

## 2. Quick start

**1. List your boards.** Open `src/config/game-backend.json`. The `defaultLeaderboards` list at the end of the file
already holds the starter's High score board. Keep it, change it or replace it. Leave every other line as it is.

```json
"defaultLeaderboards": [
  { "boardId": "high-score", "name": "High score" },
  { "boardId": "fastest-clear", "name": "Fastest clear", "sortOrder": "low", "scoreFormat": "time" }
]
```

**2. Save the file.** About a second later the App Builder makes the boards. You can see them in the ⋯ project menu
under **Game Services ▸ Leaderboards**, marked **In game-backend.json**.

**3. Post and read scores from your game.** Use the board IDs from step 1:

```ts
import { leaderboards } from "@codewrx/discord-game-client/leaderboards";
import { gameClient } from "../config/gameClient";

if (gameClient !== null) {
  const boards = leaderboards(gameClient);
  await boards.post("high-score", 12450);                    // when a run ends
  const best = await boards.top("high-score", { limit: 10 }); // for your leaderboard screen
}
```

That's all. Nothing else to create or set up.

---

## 3. The `defaultLeaderboards` list

### Where it goes

It is the **last field** of `src/config/game-backend.json`. The App Builder writes the other fields, apart from
`enabled`, the first one, which is yours to switch (see [§9](#9-enabled-the-one-switch)). Don't reorder them and don't
remove them.

```json
{
  "enabled": true,
  "version": 1,
  "gameId": null,
  "supabaseRef": null,
  "supabaseUrl": null,
  "publishableKey": null,
  "gameServerUrl": null,
  "services": [],
  "kitVersion": null,
  "playerServices": { "gameKey": "cwx-…", "url": "https://codewrx.ai" },
  "defaultLeaderboards": [
    { "boardId": "arcade-high", "name": "Arcade" }
  ]
}
```

`playerServices` is filled in by the App Builder the first time the project opens. Don't edit it (see
[§10](#playerservices-written-for-you)).

### One board

| Field | Required | Values | Default | What it means |
|---|---|---|---|---|
| `boardId` | **yes** | lowercase letters and digits joined by single dashes, at most 64 characters | — | The name your code uses to post and read. Pick it once; you can't rename it (see [§7](#7-changing-boards-later)). |
| `name` | **yes** | 1 to 100 characters | — | What players see. You can change it any time. |
| `sortOrder` | no | `"high"` or `"low"` | `"high"` | `"high"`: a bigger score ranks first (points). `"low"`: a smaller score ranks first (times, strokes, moves). |
| `scoreFormat` | no | `"number"` or `"time"` | `"number"` | `"time"` means the score is in **milliseconds** and is shown as a time. |
| `keep` | no | `"best"` or `"latest"` | `"best"` | Which score stands for each player: their best or their most recent. (`"total"` needs a Game Backend.) |
| `minimumScore` | no | a number, or `null` | no limit | The lowest score the board accepts. A lower score is refused. |
| `maximumScore` | no | a number, or `null` | no limit | The highest score the board accepts. Use it to block impossible scores. |

You can leave out every optional field: `{ "boardId": "arcade-high", "name": "Arcade" }` is a complete board.

### Board IDs

| ✅ Good | ❌ Refused | Why |
|---|---|---|
| `arcade-high` | `Arcade-High` | uppercase |
| `level-3-time` | `level_3_time` | underscores |
| `rush` | `rush--high` | double dash |
| `coins-total` | `-coins` or `coins-` | starts or ends with a dash |

### The rules of the list

- **At most 5 boards.** A longer list is refused whole, and no board is made until you shorten it.
- **No `kind` and no `reset`.** Simple boards are always Casual and never reset. An entry with
  `"kind": "competitive"` or a `reset` is refused with a message saying why.
- **Each `boardId` once.** A repeated ID is refused.
- **An ID can't also be a custom board's ID.** If your game has a Game Backend with a board of the same ID, the
  entry is refused: an ID lives in one place.
- **One bad entry blocks nothing.** The other boards are still made, and the bad entry is reported by its ID.
- **An empty or missing list changes nothing.** The game keeps the boards it already has.

---

## 4. Ready-made boards for common games

Copy the one that fits and change the IDs and names.

**Highest score (arcade, shooter, endless runner):**

```json
{ "boardId": "high-score", "name": "High score" }
```

**Fastest time (racing, speedrun, puzzle clear).** Time is in milliseconds. The minimum blocks impossible runs, 20
seconds here:

```json
{ "boardId": "fastest-lap", "name": "Fastest lap", "sortOrder": "low", "scoreFormat": "time", "minimumScore": 20000 }
```

**Fewest moves or strokes (golf, puzzle):**

```json
{ "boardId": "fewest-moves", "name": "Fewest moves", "sortOrder": "low", "minimumScore": 1 }
```

**Lifetime total (coins collected, enemies defeated).** A simple board can't add up posts: it stores only its top 10, so
a player outside it has no total to add to. Keep the running total in your game and post it with `"keep": "best"`, or
make a `total` board in a Game Backend:

```json
{ "boardId": "coins-total", "name": "Coins collected", "minimumScore": 0 }
```

**Most recent run (a "this week" feel without resets):**

```json
{ "boardId": "last-run", "name": "Latest run", "keep": "latest" }
```

**One board per mode.** This is what Chomp-Man does: an Arcade board and a Level Rush board, and each run posts to
its mode's board.

```json
"defaultLeaderboards": [
  { "boardId": "chomp-arcade-high", "name": "Arcade" },
  { "boardId": "chomp-rush-high", "name": "Level Rush" }
]
```

```ts
const boardId = mode === "arcade" ? "chomp-arcade-high" : "chomp-rush-high";
await boards.post(boardId, score, { levelNumber });
```

---

## 5. When your boards are made, and where to see them

You never press a button. The App Builder makes or updates the boards:

| When | What happens |
|---|---|
| You open the project | The game gets its key (first open only), then the list is applied. |
| You save `game-backend.json` | The list is applied about 1 second after your last change. |
| You publish to `*.codewrx.games` | The list is applied once more before the game goes live. This never stops a publish. |

None of this happens while `"enabled"` is `false` (see [§9](#9-enabled-the-one-switch)).

**See them:** open the ⋯ project menu, then **Game Services ▸ Leaderboards**. Under *Simple leaderboards (CODEWRX)* each
listed board shows **In game-backend.json**. If anything in your list was refused or skipped, a notice at the top
says what and why (see [§8](#8-messages-in-game-services--leaderboards)).

**You can also make or edit boards there.** If your file has a `defaultLeaderboards` list, the panel writes your
change into it, so the file and the boards always match.

**Local and online are separate.** Boards live on the App Builder that opened the project. On a local App Builder
(`http://localhost:7773`) they are local test boards. When you open or publish the project on codewrx.ai, the same
list makes the same boards there, but the scores posted locally don't move.

---

## 6. Posting and reading scores in your game

Your starter project already has the client in `src/config/gameClient.ts`. It is `null` until the App Builder has
given the game its key, so always check it first.

```ts
import { leaderboards } from "@codewrx/discord-game-client/leaderboards";
import { gameClient } from "../config/gameClient";

const boards = gameClient !== null ? leaderboards(gameClient) : null;
```

### Post a score

```ts
const posted = await boards.post("arcade-high", score, { level: 3 }); // the third argument is optional, up to 2 KB

if (posted.status === "ok") {
  if (posted.value.queued) showToast("Offline: your score is saved and will be sent later.");
  else if (posted.value.rank === null) showToast("Not in the top 10 this time.");
  else showToast(`You're #${posted.value.rank}!`);
} else if (posted.status === "refused" && posted.reason === "signInRequired") {
  showToast("Sign in with Discord to post your score.");
}
```

- **`rank` is `null` when the score didn't make the top 10** (and while a score is queued offline). Handle it, or your
  game shows "#null".
- **The player must be signed in.** A guest's post is refused `signInRequired` and nothing is kept. Keep the guest's
  best score on the device so it isn't lost.
- **Offline posts aren't lost.** They are kept on the device (up to 50) and sent at the next sign-in, or when you
  call `boards.flushPendingScores()`, for example on the browser's `online` event.
- **Time boards take milliseconds.** Post `61250` for 1:01.250.
- At most 30 posts a minute.

### Read scores (no sign-in needed)

```ts
const top = await boards.top("arcade-high", { limit: 10 });  // best first, 10 at most
const near = await boards.aroundMe("arcade-high");           // scores above and below the player's own (signed in)
const mine = await boards.mine("arcade-high");               // the player's own score, or null when it isn't in the top 10 (signed in)
const list = await boards.listBoards();                      // every board the game shows

if (top.status === "ok") {
  for (const entry of top.value) {
    // entry: { rank, playerId, displayName, avatarUrl, score, achievedAt }
  }
}
```

Every call answers `{ status: "ok", value }`, `{ status: "refused", reason }`, or `{ status: "notSent" }` when the
service could not be reached. Calls never throw.

### Answers to handle

| Answer | Meaning | What to do |
|---|---|---|
| `refused` `signInRequired` | Nobody is signed in. | Ask the player to sign in; keep their best on the device. |
| `refused` `notFound` | The board doesn't exist yet, or it was archived. | Check the ID matches your list. Right after you add a board, save the file and wait a second. |
| `refused` `scoreOutOfRange` | The score is outside `minimumScore` – `maximumScore`. | Usually a bug or a cheat; don't retry. |
| `refused` `rateLimited` | More than 30 posts in a minute. | Post once per run, not every frame. |
| `refused` `invalidRequest` | A bad board ID, or a score that isn't a finite number. | Fix the call. |
| `ok` with `queued: true` | Offline; the score is saved on the device. | Tell the player it will be sent later. |
| `notSent` | The service didn't answer in time. | Try again later; the board still has its scores. |

The full reference is the Game Client's [Leaderboards page](/docs/game-client), in the *Leaderboards* section.

---

## 7. Changing boards later

| You want to… | Do this | Notes |
|---|---|---|
| **Rename a board** | Change its `name` and save. | Always works, even with scores. |
| **Change a rule** (`sortOrder`, `scoreFormat`, `keep`, a limit) | Change it and save. | Works only while the board has **no scores**. Once players have posted, the board keeps its rules, so old and new scores aren't ranked differently; the panel tells you. Give the board a **new `boardId`** instead. |
| **Add a board** | Add an entry and save. | Up to 5. |
| **Remove a board** | Archive it in **Game Services ▸ Leaderboards**. | **Archiving deletes the board's scores for good**; the panel asks first. It also removes the board from your list. Only taking it out of the list does **not** delete anything. |
| **Bring an archived board back** | List it again and save. | It comes back empty. |
| **Change a board's ID** | You can't. Add a new board with the new ID and archive the old one. | Scores don't move to the new ID. |

### The starter's `high-score` board

Every starter lists `{ "boardId": "high-score", "name": "High score" }`. It is an ordinary listed board: rename it,
change its rules while it has no scores, or replace it with your own. Once it has scores, a replaced `high-score`
stays (nothing is deleted); archive it in the panel when you no longer need it.

### The automatic `high-scores` board

Separately, every new game is given `high-scores` (with an **s**) by CODEWRX, so even a game with no list has a board. When your list **doesn't name it**
and it has **no scores**, it is archived for you, so all 5 places are yours. If it already has scores, it stays,
and it counts as one of the 5. Archive it in the panel when you no longer need it. To keep it, list it:
`{ "boardId": "high-scores", "name": "High scores" }`.

---

## 8. Messages in Game Services ▸ Leaderboards

| Message | Why | Fix |
|---|---|---|
| *`<id>` already has scores, so its rules were not changed.* | You changed a rule on a board with scores. | Change it in the panel, or give the board a new ID. |
| *`<id>` was not made: a game has at most 5 simple boards that are not archived.* | Other visible boards fill the 5 places. | Archive a board you no longer use, then save the file again. |
| *`high-scores` was archived…* | Your list doesn't name it and it was empty. | Nothing to do. List it to bring it back. |
| Too many boards | The list has more than 5 entries. | Shorten the list. Nothing was made. |
| *A simple leaderboard stores only its top 10 scores, so it cannot add up a total…* | An entry has `"keep": "total"`. | Use `"best"` or `"latest"`, or make the board in a Game Backend. |
| Competitive board refused | An entry has `"kind": "competitive"`. | Remove `kind`, or make the board in a Game Backend. |
| Board refused (invalid) | A bad ID, an empty name, an unknown value, a minimum above the maximum, a `reset`, or a repeated ID. | Fix the entry; the message names it. |
| ID already taken | A custom board in your Game Backend uses that ID. | Pick another ID. |
| Player Services can't be reached | The App Builder couldn't reach the service. | Nothing to do: the list is applied again the next time you save, open or publish. |

---

## 9. `enabled`: the one switch

`"enabled"` is the **first field** of `src/config/game-backend.json`, and the one switch for every CODEWRX game
service in your project. Every starter ships `"enabled": true`. Only `false` turns the services off; a missing or
broken value counts as on.

| `"enabled"` | What your game gets | What the App Builder does |
|---|---|---|
| `true` (default) | Players always sign in through CODEWRX. Up to 5 simple boards from `defaultLeaderboards` work with no setup. Custom leaderboards, cloud saves, the Xsolla shop and the other extended services work once you set up your own Supabase Game Backend and Xsolla account (see [§11](#11-when-you-need-a-game-backend-instead)). | Gives the game its key, makes your boards, opens the **Game Services** panel, and lists the project in **Settings ▸ Game Backends**. |
| `false` | Nothing from CODEWRX. `gameClient` is `null`, the *Sign in with Discord* button is hidden, and nothing is sent. You build your own services. | Nothing for this project: no key, no boards (on open, on save or before a publish). The ⋯ menu's **Game Services** row is greyed out with *Off in src/config/game-backend.json*, the panel doesn't open, and the project is left out of **Settings ▸ Game Backends**. |

What to know:

- **Turning it off changes nothing else in the file.** Your `defaultLeaderboards`, `playerServices` and Game
  Backend fields stay as they are.
- **Turning it back on picks up where you left off** the next time you save the file. No reload is needed.
- **Extended services still need your own accounts.** Turning the switch on never sets up Supabase or Xsolla for
  you.
- Turn it off only when you want to run your own sign-in, leaderboards or backend instead of CODEWRX's. It is not a
  fix for a sign-in problem: see [§12](#12-troubleshooting).

---

## 10. Sign-in

While `enabled` is on, CODEWRX signs your players in with Discord: every page but the game shows the *Sign in with
Discord* button, and signed-in players can post to your simple boards. There is no other sign-in setting and no
environment variable.

### `signInProvider` (removed)

Older projects have a `"signInProvider"` field. It is gone: the App Builder removes it the first time it reads the
file and writes `"enabled": true` at the top instead. Don't add it back. Browser sign-in is always CODEWRX; to turn
it off, set `"enabled": false`, which turns off every CODEWRX game service ([§9](#9-enabled-the-one-switch)).

Your own Discord application is still used for one thing: a Discord Activity, which needs a Game Backend. Its
settings are in **Game Services ▸ Sign-in ▸ Advanced: Discord Activity**.

### `playerServices` (written for you)

`playerServices` connects the game to its CODEWRX account: who signs players in, and where your simple boards live.
**You never write it.** The App Builder fills it in, and every starter ships it as `null`.

| Value | When |
|---|---|
| `null` | In the starters, and in a project that has not been opened in the App Builder yet. |
| `{ "gameKey": "cwx-…", "url": "…" }` | After the first open. The App Builder writes it automatically. |

| Field | What it is | Accepted values |
|---|---|---|
| `gameKey` | The game's CODEWRX key. It is public, not a secret. Your players and your simple boards belong to it. | `cwx-` then exactly 20 lowercase letters or digits, e.g. `cwx-0a1b2c3d4e5f6g7h8i9j` |
| `url` | The App Builder that serves sign-in and simple boards for this game. | `https://codewrx.ai` when you build on codewrx.ai; `http://localhost:7773` on a local App Builder. Any `https://` address is accepted; plain `http://` only for `localhost`. |

What to know:

- **The App Builder fills it in when the project opens.** It gets the game's key and writes `playerServices` only
  when it differs from what the file holds, and never while `enabled` is `false`.
- **Each project gets its own key.** A remix or an imported project gets a new key the first time it is opened, so
  it never shares the original game's players or boards.
- **Local and online are separate.** Opening the project on a local App Builder writes its `localhost` address;
  opening it on codewrx.ai writes `https://codewrx.ai`. Each has its own players and boards.
- **While it is `null`, the game has no online features.** `gameClient` is `null`, the sign-in button is hidden and
  nothing is sent. The exception is a game with a Game Backend, which still has a client through its own `gameId`.
  Open the project once in the App Builder to fix it.
- **A broken value counts as `null`.** If either field is missing or malformed, the whole field is ignored. Don't
  hand-edit it, and never copy another game's key: that game's players and boards would become yours.

---

## 11. When you need a Game Backend instead

Simple boards cover most games. Set up a Game Backend (your own Supabase, from **Game Services** in the ⋯ project menu)
only when you need:

- **more than 5 boards**;
- **Competitive boards**, where only your game server posts scores (ranked matches, prizes);
- **seasons and resets** (daily, weekly, monthly);
- cloud saves, profiles, who-can-play rules, a shop (Xsolla) or multiplayer rooms.

Boards made in the Game Backend are **custom boards**, made in **Game Services ▸ Leaderboards**, not in
`defaultLeaderboards`. Your game can use simple and custom boards together: the same `post` / `top` calls find each
board by its ID.

---

## 12. Troubleshooting

**My board isn't showing up.**
- Check that `"enabled"` is `true`. While it is `false`, no boards are made.
- Check that the file is valid JSON (no trailing commas) and that the board is inside `defaultLeaderboards`.
- Check the ID is lowercase letters, digits and single dashes.
- Open **Game Services ▸ Leaderboards** and read the notice at the top.
- Make sure the list has 5 boards or fewer, counting `high-scores` if it has scores.

**`post` answers `notFound`.**
- The ID in your code doesn't match the list, or the board was archived. IDs must match exactly. The starter's
  board is `high-score`; the automatic one is `high-scores`.

**`post` answers `signInRequired`.**
- The player isn't signed in. Reading works for everyone; posting needs a sign-in.

**`gameClient` is `null`.**
- The project hasn't been opened in the App Builder yet, so the game has no key. Open it once.
- Or `"enabled"` is `false`, so CODEWRX game services are off for this project. Set it to `true` if you want them.

**The Game Services row in the ⋯ menu is greyed out.**
- `"enabled"` is `false` in `src/config/game-backend.json`. Set it to `true` and save; the panel and your boards come
  back without a reload.

**I changed `sortOrder` and nothing happened.**
- The board already had scores. Use a new `boardId`.

**I removed a board from the list but it's still there.**
- That's on purpose: a board is never deleted for you. Archive it in the panel; that deletes its scores.

**A player's score isn't on the board.**
- Each simple board keeps its top 10. A score below that isn't stored, and `rank` is `null`.

**My local test scores aren't on the published game.**
- Local and codewrx.ai boards are separate (see [§5](#5-when-your-boards-are-made-and-where-to-see-them)).
