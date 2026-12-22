# ThreeJS games

A ThreeJS game made from the codewrx ThreeJS template is ready for the Discord Game Client from its first build. The client
works beside the engine: it never touches the scene, and it never connects to the game server itself — the ThreeJS
Toolkit's networking does, with the address and the player's token the client hands over.

## What the template already has

| File | What it does |
|---|---|
| `src/config/game-backend.json` | The game's public settings, and the only source of the client's: the game's CODEWRX key (written once `enabled` is on), the `enabled` switch, its default leaderboards, and the Game Backend's settings once you set one up (Backend, beside Media, in the App Builder). |
| `src/config/gameClient.ts` | Exports `gameClient`: the game's one client, or `null` while `"enabled": false` turns CODEWRX game services off. Import it wherever the game needs a part. |
| `src/components/SampleOnlineMenu.tsx` | A sample online menu over the game: sign in, save, post a score, buy a test item, join a room. `app.tsx` loads it only when `gameClient` is not `null`. |
| `src/three/classes/NetworkGameMode.ts` | The networked sample. With a Game Backend it joins with the client's hand-over; without one, the local game server (`npm run game-server`). |
| `src/components/PlayerSignIn.tsx` | The default sign-in button and player chip, bottom right, shown on every page but the game while the game signs in with CODEWRX. Signed in, it shows the player's avatar and name; its menu has High scores (the top 5 of the game's first board) and Sign out. |
| `package.json` | The dependency `@codewrx/discord-game-client`. |

The template ships with CODEWRX game services off (`"enabled": false`, the first field of `src/config/game-backend.json`).
Set it to `true` and save the file to use them. Sign-in is then on as soon as the App Builder writes the project's game key into the same file
(`playerServices`), a moment later. Players then sign in through CODEWRX and the sign-in button
shows, with or without a Game Backend. While it is `false`, `gameClient` is `null`, the sign-in button and the sample menu are not loaded, and nothing is sent, so you can build your own services. A missing `enabled` reads as off. The settings file is
the only place the client's settings come from.
Without a Game Backend the networked sample joins the local game server exactly as before.


## The sample menu

The menu is a React overlay in `src/components/SampleOnlineMenu.tsx`. It keeps React state only for what changes on a
click or a client event (`signedIn`, `signedOut`) — there is no frame loop, so it costs nothing while the game runs.

| Button | Calls |
|---|---|
| Sign in with Discord | `signIn(client).withDiscord()` |
| Save | `saves(client).read('sample')`, then `write('sample', data, revision)` with the revision read |
| Post a score | `leaderboards(client).listBoards()`, then `post(boardId, score)` on the first Casual board |
| Buy a test item | `shop(client).listProducts()`, then `buy(productId)` on the first item for sale (test mode takes Xsolla's test cards) |
| Join a room | `multiplayer(client).checkJoin('three-template-sample')`, then opens `/play` with `NetworkGameMode` |

## Joining a room: `NetworkGameMode`

When `gameClient` is set, `NetworkGameMode` asks `multiplayer(gameClient).connection()` for the game server's address,
the game ID and the player's token, and passes them to the toolkit's `runner.startGame` (`config.serverUrl`, `gameId`,
`authToken`). A refusal — the player is signed out, or the backend has no game server — shows on the game's notice
banner instead. Once joined it calls `setCurrentSession(sessionName)`, and `setCurrentSession(null)` when the player
leaves, so the next `checkJoin` allows another room.

A lobby that shows how busy the game is and who is in a room before joining:

```ts
// multiplayer-three.ts — a ThreeJS game's lobby: how busy the game is, whether a room takes players, who is in it, then
// the join through the toolkit's networking with the hand-over from the Discord Game Client. The ThreeJS scene is not touched:
// the client works beside any engine, and never connects to the game server itself.

import { createGameClient, type GameClient, type GameClientResult, type RoomMember } from "@codewrx/discord-game-client";
import { multiplayer, type GameServerConnection, type OnlineCount } from "@codewrx/discord-game-client/multiplayer";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/**
 * The part of the toolkit's networking runner this example uses. In the game it is the real runner; the Discord Game Client
 * never imports the toolkit.
 */
interface NetworkRunnerLike {
    /**
     * Connects and creates or joins a session.
     * @param args The start arguments.
     * @returns Whether the runner started.
     */
    startGame(args: {
        gameMode: number;
        sessionName: string;
        authToken: string;
        gameId: string;
        config: { serverUrl: string };
    }): Promise<{ ok: boolean; errorMessage: string | null }>;
    /**
     * Leaves the session and disconnects.
     * @returns Nothing.
     */
    shutdown(): Promise<void>;
}

/** The toolkit's `GameMode.Shared`: every player simulates what they own. */
const SHARED_GAME_MODE: number = 1;

/** The game's one client, made from its public settings (`src/config/game-backend.json`). */
const client: GameClient = createGameClient({
    gameId: "space-dogfight",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
    gameServerUrl: "wss://game.example.com",
});

/** The lobby's line of how busy the game is. */
const onlineLine: HTMLElement = document.querySelector<HTMLElement>("#online") ?? document.createElement("p");

/** The lobby's list of players in the chosen room. */
const memberList: HTMLElement = document.querySelector<HTMLElement>("#members") ?? document.createElement("ul");

/**
 * Shows how many players are online and how many rooms anyone can join.
 * @returns Nothing.
 */
async function showOnline(): Promise<void> {
    const answer: GameClientResult<OnlineCount> = await multiplayer(client).online();
    onlineLine.textContent =
        answer.status === "ok" ? `${answer.value.players} pilots online in ${answer.value.publicRooms} open rooms` : answer.message;
}

/**
 * Shows who is in a room. Only the room's members may ask, so it is shown once the player is in.
 * @param sessionName The room's session name.
 * @returns Nothing.
 */
async function showMembers(sessionName: string): Promise<void> {
    const answer: GameClientResult<RoomMember[]> = await multiplayer(client).members(sessionName);
    memberList.replaceChildren();
    if (answer.status !== "ok") return;
    for (const member of answer.value) {
        const item: HTMLLIElement = document.createElement("li");
        item.textContent = member.displayName;
        memberList.append(item);
    }
}

/**
 * Joins a room that is open and has a free seat.
 * @param runner The game's networking runner.
 * @param sessionName The room to join.
 * @returns True when the runner joined.
 */
export async function joinRoom(runner: NetworkRunnerLike, sessionName: string): Promise<boolean> {
    const joinCheck: GameClientResult<void> = await multiplayer(client).checkJoin(sessionName);
    if (joinCheck.status !== "ok") {
        // `roomClosed`, `roomFull` or `alreadyInRoom`, with a sentence to show.
        onlineLine.textContent = joinCheck.message;
        return false;
    }
    let handOver: GameClientResult<GameServerConnection> = await multiplayer(client).connection();
    if (handOver.status === "refused" && handOver.reason === "signInRequired") {
        await signIn(client).withDiscord({ mode: "popup" });
        handOver = await multiplayer(client).connection();
    }
    if (handOver.status !== "ok") {
        onlineLine.textContent = handOver.message;
        return false;
    }
    const { authToken, gameId, serverUrl } = handOver.value;
    const started: { ok: boolean; errorMessage: string | null } = await runner.startGame({
        gameMode: SHARED_GAME_MODE,
        sessionName,
        authToken,
        gameId,
        config: { serverUrl },
    });
    if (!started.ok) return false;
    multiplayer(client).setCurrentSession(sessionName);
    await showMembers(sessionName);
    return true;
}

/**
 * Leaves the room and tells the client.
 * @param runner The game's networking runner.
 * @returns Nothing.
 */
export async function leaveRoom(runner: NetworkRunnerLike): Promise<void> {
    await runner.shutdown();
    multiplayer(client).setCurrentSession(null);
    memberList.replaceChildren();
    await showOnline();
}

void showOnline();
```

## Testing it

- With an empty `game-backend.json`, build the game: no menu shows and the page sends nothing to Supabase.
- Set up the Game Backend (with a game server) in the App Builder, run the game and open the menu: sign in, save, post a
  score, buy a test item with a test card, then Join a room — the capsule scene opens and joins
  `three-template-sample`. Open a second tab to see a second player.
