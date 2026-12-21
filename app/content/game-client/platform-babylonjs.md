# BabylonJS games

A BabylonJS game made from the codewrx BabylonJS template is ready for the Discord Game Client from its first build. The
client works beside the engine: it never touches the scene, and it never connects to the game server itself — the
Babylon Toolkit's networking does, with the address and the player's token the client hands over.

## What the template already has

| File | What it does |
|---|---|
| `src/config/game-backend.json` | The game's public settings, and the only source of the client's: the game's CODEWRX key (written when the project opens), the `enabled` switch, its default leaderboards, and the Game Backend's settings once you set one up (Backend, beside Media, in the App Builder). |
| `src/config/gameClient.ts` | Exports `gameClient`: the game's one client, or `null` while `"enabled": false` turns CODEWRX game services off. Import it wherever the game needs a part. |
| `src/components/SampleOnlineMenu.tsx` | A sample online menu over the game: sign in, save, post a score, buy a test item, join a room. `app.tsx` loads it only when `gameClient` is not `null`. |
| `src/components/PlayerSignIn.tsx` | The default sign-in button and player chip, bottom right, shown on every page but the game while the game signs in with CODEWRX. Signed in, it shows the player's avatar and name; its menu has High scores (the top 5 of the game's first board) and Sign out. |
| `package.json` | The dependency `@codewrx/discord-game-client`. |

CODEWRX sign-in is on as soon as the App Builder writes the project's game key into `src/config/game-backend.json`
(`playerServices`), the first time the project opens. Players then sign in through CODEWRX and the sign-in button
shows, with or without a Game Backend. `"enabled": false`, the first field of the same file, turns CODEWRX game services off: `gameClient` is `null`, the sign-in button and the sample menu are not loaded, and nothing is sent, so you build your own services. A missing `enabled` reads as on. The settings file is
the only place the client's settings come from.


```ts
import { gameClient } from './config/gameClient';
import { leaderboards } from '@codewrx/discord-game-client/leaderboards';

if (gameClient !== null) {
  const answer = await leaderboards(gameClient).post('lap-time', 61250);
  if (answer.status !== 'ok') showMessage(answer.message);
}
```

## The sample menu

The menu is a React overlay in `src/components/SampleOnlineMenu.tsx`. It keeps React state only for what changes on a
click or a client event (`signedIn`, `signedOut`) — there is no frame loop, so it costs nothing while the game runs.
Each button is one call, and each answer is shown as the sentence the client gives (`answer.message`):

| Button | Calls |
|---|---|
| Sign in with Discord | `signIn(client).withDiscord()` |
| Save | `saves(client).read('sample')`, then `write('sample', data, revision)` with the revision read |
| Post a score | `leaderboards(client).listBoards()`, then `post(boardId, score)` on the first Casual board |
| Buy a test item | `shop(client).listProducts()`, then `buy(productId)` on the first item for sale (test mode takes Xsolla's test cards) |
| Join a room | `multiplayer(client).checkJoin('sample-room')`, then `connection()`, handed to the game (below) |

Replace it with the game's own menu when you are ready; keep the calls.

## Joining a room with the Babylon Toolkit

The sample menu does not join the game server itself. It takes the connection from the client and hands it to the
game with a window event, `codewrx-room-handover`, whose `detail` is `{ serverUrl, authToken, gameId, sessionName }`.
A game mode that plays online listens for it and starts the toolkit's `NetworkRunner` with it:

```ts
import { ROOM_HANDOVER_EVENT, type RoomHandover } from '../../components/SampleOnlineMenu';

/** Joins the room the menu handed over, with the toolkit's networking. */
async function joinHandedOverRoom(event: Event): Promise<void> {
  const { serverUrl, authToken, gameId, sessionName } = (event as CustomEvent<RoomHandover>).detail;
  TOOLKIT.ColyseusTransport.ClientModule = await import('@colyseus/sdk');
  const runner = new TOOLKIT.NetworkRunner(scene);
  await runner.startGame({ gameMode: TOOLKIT.GameMode.Shared, sessionName, authToken, gameId, config: { serverUrl } });
}

window.addEventListener(ROOM_HANDOVER_EVENT, (event: Event) => void joinHandedOverRoom(event));
```

The toolkit's networking needs `@colyseus/sdk` (`npm install @colyseus/sdk`). A whole race lobby — the join check,
the hand-over, an invite link and the host's voice channel — looks like this:

```ts
// multiplayer-babylon.ts — a BabylonJS game joins a race on the codewrx game server with the Babylon Toolkit's
// networking: the Discord Game Client hands over the server address, the player's token and the game ID; the toolkit's
// `NetworkRunner` makes the connection. The client never connects to the game server itself. The room's host also
// gets a button that starts the race's Discord voice channel.

import { createGameClient, type GameClient, type GameClientResult, type GameRoomVoiceAnswer } from "@codewrx/discord-game-client";
import { multiplayer, type GameServerConnection, type InviteJoinOptions } from "@codewrx/discord-game-client/multiplayer";
import { signIn } from "@codewrx/discord-game-client/sign-in";
import { voice } from "@codewrx/discord-game-client/voice";

/**
 * The part of the Babylon Toolkit's `TOOLKIT.NetworkRunner` this example uses. In the game it is the real runner
 * (`new TOOLKIT.NetworkRunner(scene)`); the Discord Game Client never imports the toolkit.
 */
interface NetworkRunnerLike {
    /**
     * Connects and creates or joins a session.
     * @param args The start arguments (the toolkit's `StartGameArgs`).
     * @returns Whether the runner started.
     */
    startGame(args: {
        gameMode: number;
        sessionName: string;
        sessionProperties?: Record<string, string>;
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

/** The toolkit's `TOOLKIT.GameMode.Shared`: every player simulates their own kart. */
const SHARED_GAME_MODE: number = 1;

/** The race a player joins when the address carries no invite. */
const DEFAULT_SESSION_NAME: string = "friday-race";

/** The game's one client, made from its public settings (`src/config/game-backend.json`). */
const client: GameClient = createGameClient({
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
    gameServerUrl: "wss://game.example.com",
});

/** Where the race's state, or a problem, is shown. */
const statusLine: HTMLElement = document.querySelector<HTMLElement>("#race-status") ?? document.createElement("p");

/** The host's button that starts the race's Discord voice channel. */
const startVoiceButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#start-voice") ?? document.createElement("button");

/**
 * Reads the session to join from the address: `?cwxSession=<name>&cwxInvite=<code>` from an invite link, else the
 * default race.
 * @returns The join options for the toolkit.
 */
async function joinOptionsFromAddress(): Promise<InviteJoinOptions> {
    const query: URLSearchParams = new URLSearchParams(window.location.search);
    const sessionName: string = query.get("cwxSession") ?? DEFAULT_SESSION_NAME;
    const answer: GameClientResult<InviteJoinOptions> = await multiplayer(client).joinOptionsForInvite({
        sessionName,
        inviteCode: query.get("cwxInvite"),
    });
    return answer.status === "ok" ? answer.value : { sessionName: DEFAULT_SESSION_NAME, sessionProperties: {} };
}

/**
 * Signs the player in, checks the race, and joins it with the toolkit's runner.
 * @param runner The game's `TOOLKIT.NetworkRunner`.
 * @returns True when the runner joined the race.
 */
export async function joinRace(runner: NetworkRunnerLike): Promise<boolean> {
    let handOver: GameClientResult<GameServerConnection> = await multiplayer(client).connection();
    if (handOver.status === "refused" && handOver.reason === "signInRequired") {
        await signIn(client).withDiscord({ mode: "popup" });
        handOver = await multiplayer(client).connection();
    }
    if (handOver.status !== "ok") {
        statusLine.textContent = handOver.message;
        return false;
    }
    const joinOptions: InviteJoinOptions = await joinOptionsFromAddress();
    const joinCheck: GameClientResult<void> = await multiplayer(client).checkJoin(joinOptions.sessionName);
    // `roomFull` and `alreadyInRoom` stop the join; `roomClosed` means nobody is racing yet, so this player opens it.
    if (joinCheck.status === "refused" && joinCheck.reason !== "roomClosed") {
        statusLine.textContent = joinCheck.message;
        return false;
    }
    const started: { ok: boolean; errorMessage: string | null } = await runner.startGame({
        gameMode: SHARED_GAME_MODE,
        sessionName: joinOptions.sessionName,
        sessionProperties: joinOptions.sessionProperties,
        authToken: handOver.value.authToken,
        gameId: handOver.value.gameId,
        config: { serverUrl: handOver.value.serverUrl },
    });
    if (!started.ok) {
        statusLine.textContent = started.errorMessage ?? "The race could not be joined.";
        return false;
    }
    multiplayer(client).setCurrentSession(joinOptions.sessionName);
    statusLine.textContent = `Racing in ${joinOptions.sessionName}.`;
    await showVoice(joinOptions.sessionName);
    return true;
}

/**
 * Leaves the race and tells the client, so the next `checkJoin` allows another race.
 * @param runner The game's `TOOLKIT.NetworkRunner`.
 * @returns Nothing.
 */
export async function leaveRace(runner: NetworkRunnerLike): Promise<void> {
    await runner.shutdown();
    multiplayer(client).setCurrentSession(null);
    startVoiceButton.hidden = true;
    statusLine.textContent = "You left the race.";
}

/**
 * Shows the race's voice channel: an "Open voice" link once it is ready, a start button for the room's host.
 * @param sessionName The race's session name.
 * @returns Nothing.
 */
async function showVoice(sessionName: string): Promise<void> {
    const answer: GameClientResult<GameRoomVoiceAnswer> = await voice(client).channel(sessionName);
    // `notFound` when the game server runs no voice bot: the race simply has no voice.
    if (answer.status !== "ok") return;
    startVoiceButton.hidden = answer.value.canStart !== true;
    startVoiceButton.onclick = () => void startVoice(sessionName);
    if (answer.value.state === "ready") statusLine.textContent = `Voice: ${answer.value.channelName ?? "ready"}.`;
}

/**
 * Starts the race's voice channel (host only), then opens it in Discord.
 * @param sessionName The race's session name.
 * @returns Nothing; the status line says what happened.
 */
async function startVoice(sessionName: string): Promise<void> {
    const answer: GameClientResult<GameRoomVoiceAnswer> = await voice(client).startVoice(sessionName);
    // `permissionDenied` for anyone but the room's host.
    if (answer.status !== "ok") {
        statusLine.textContent = answer.message;
        return;
    }
    startVoiceButton.hidden = true;
    if (answer.value.state === "ready") await voice(client).openInDiscord(sessionName);
    else statusLine.textContent = "Discord is making the voice channel…";
}

client.on("sessionChanged", ({ sessionName }) => {
    document.body.dataset.raceSession = sessionName ?? "";
});
```

## Testing it

- With an empty `game-backend.json`, build the game: no menu shows and the page sends nothing to Supabase.
- Set up the Game Backend in the App Builder, run the game and open the menu: sign in, save, post a score, buy a test
  item with a test card, and join the room. Each button shows what happened.
