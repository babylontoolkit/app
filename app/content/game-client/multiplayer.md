# Multiplayer

The multiplayer part prepares a game for a network session on the codewrx game server: it hands the game's networking
(the toolkit's `NetworkRunner`) the server address, the player's token and the game ID, checks a session before a join,
counts who is online, lists a session's players, and turns an invite into join options. The client never connects to
the game server itself — the game's networking does, with what the client hands over.

```ts
import { multiplayer } from '@codewrx/discord-game-client/multiplayer';
```

The part needs `gameServerUrl` in the game's settings (`src/config/game-backend.json`). It may be a `wss://` or
`https://` address; the client reaches the server's web routes at the same host. Without it every call is refused
`notConfigured`.

## `multiplayer(client).connection()`

Gives what the game's networking needs to join the game server, in one call:

| Field | What it is |
|---|---|
| `serverUrl` | The game server's address, as configured (`gameServerUrl`). |
| `authToken` | The signed-in player's Game Backend token. |
| `gameId` | The game ID. |

Hand it to the toolkit unchanged: `runner.startGame({ authToken, gameId, config: { serverUrl }, … })`. The game server
checks the token against the game's Game Backend, so a player signed in to one game cannot join another. It does not
matter how the player signed in — through CODEWRX sign-in or inside a Discord Activity — the token is the Game
Backend's either way.

Without a Game Backend the hand-over carries an empty token. A game server run with CODEWRX_API_KEY refuses it:
online play needs a Game Backend session.

| Answer | When |
|---|---|
| `ok` with the hand-over | The game has a game server and a signed-in player. (Without a Game Backend the hand-over is answered with an empty token, which the game server refuses.) |
| `refused` `signInRequired` | The game has a Game Backend and nobody is signed in. |
| `refused` `notConfigured` | No `gameServerUrl`, a bad game ID, or incomplete Game Backend settings. |

## `multiplayer(client).online()`

Reads `{ players, publicRooms }`: how many players are in the game's sessions, and how many sessions anyone can find
and join. Anyone may ask; no sign-in needed.

## `multiplayer(client).session(sessionName)`

Reads `{ exists, isOpen, isFull }` for one session. Anyone may ask.

## `multiplayer(client).checkJoin(sessionName)`

Checks a join before the game makes it. It answers `ok` when the join can go ahead, and otherwise refuses with the
first reason that applies:

| Answer | When |
|---|---|
| `refused` `alreadyInRoom` | The game is in another session (see `setCurrentSession`). |
| `refused` `roomClosed` | No session of that name runs, or it takes no new players. A game that opens rooms may then create it. |
| `refused` `roomFull` | Every seat is taken. |

## `multiplayer(client).members(sessionName)`

Lists `{ playerId, displayName }` for every player in a session. Only the session's members may ask: anyone else is
refused `permissionDenied`, and a guest `signInRequired`.

## `multiplayer(client).joinOptionsForInvite(invite)`

Turns an invite (`{ sessionName, inviteCode }`) into the options of a join: `{ sessionName, sessionProperties }`, where
`sessionProperties` is `{ cwxInvite: <code> }` for a protected session and `{}` for an open one. Pass both to
`startGame`. An invite link carries them in the game's address as `?cwxSession=<name>&cwxInvite=<code>`.

## `multiplayer(client).setCurrentSession(sessionName)`

Remembers the session the game is in, so `checkJoin` can refuse a second one, and emits `sessionChanged`. Call it with
the session's name after a join and with `null` after leaving. It is the one call that answers at once instead of
resolving a `GameClientResult`.

```ts
client.on('sessionChanged', ({ sessionName }) => console.log(sessionName ?? 'not in a session'));
```

## Answers every call shares

| Answer | When |
|---|---|
| `refused` `notConfigured` | No `gameServerUrl`, or a game server without the route yet (it answers 404). |
| `refused` `signInRequired` | The route needs a signed-in player and nobody is, or the server refused the token. |
| `refused` `invalidRequest` | The session name is empty. |
| `notSent` | The game server could not be reached in time (`offline`, `timeout`, `serverError`). |

## Reasons

| Reason | Message |
|---|---|
| `alreadyInRoom` | *You are already in another game room.* |
| `roomClosed` | *That game room is closed.* |
| `roomFull` | *That game room is full.* |
| `permissionDenied` | *You are not allowed to do that.* |
| `signInRequired` | *Sign in to use this.* |
| `notConfigured` | *This online feature is not set up for this game.* |

## Example: BabylonJS

A kart race joined with the Babylon Toolkit's `NetworkRunner`, from an invite link or the default race, with the
host's button that starts the race's [voice](/docs/game-client/voice) channel:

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

## Example: ThreeJS

A ThreeJS game's lobby — how busy the game is, a room check, the room's players — and the join with the hand-over:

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
