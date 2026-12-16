# Voice

The voice part gives a game room a Discord voice channel, through the codewrx game server's voice bot. Every player
can read the channel and open it in Discord; only the room's host can start it. The calls use the same sign-in as the
rest of the client: the player's Game Backend token goes to the game server with each call.

```ts
import { voice } from '@codewrx/discord-game-client/voice';
```

The part needs `gameServerUrl` in the game's settings, and a game server that runs the Discord voice bot. A channel
answer is:

| Field | What it is |
|---|---|
| `state` | `off` until the host starts voice, `pending` while Discord makes the channel, `ready`, or `unavailable`. |
| `channelName` | The channel's name; absent while `off`. |
| `canStart` | Only while `off` or `unavailable`: `true` when this player is the room's host and may start (or retry) voice. |
| `inviteUrl` | The channel's Discord invite, once `ready`. |
| `needsServerJoin` | `true` when this player must join the game's Discord server before the channel lets them in. |

## `voice(client).channel(sessionName)`

Reads the game room's voice channel. A signed-in player's token is sent, so `canStart` and `inviteUrl` are this
player's own; a guest sees the state only.

| Answer | When |
|---|---|
| `ok` with the channel | The game server has a voice channel record for the room. |
| `refused` `notFound` | The server runs no voice bot, the room is unknown, or it is a private room the player was not let into. |
| `refused` `notConfigured` | No `gameServerUrl`. |
| `notSent` | The game server could not be reached in time. |

## `voice(client).startVoice(sessionName)`

Starts (or retries) the room's voice channel and answers the channel after the start — usually `pending`, then
`ready` on the next `channel()` read. Show the start button only when `channel()` answered `canStart: true`.

| Answer | When |
|---|---|
| `ok` with the channel | The player is the room's host. |
| `refused` `permissionDenied` | Anyone but the room's host. |
| `refused` `signInRequired` | Nobody is signed in, or the server refused the token. |
| `refused` `notFound` | As for `channel()`. |

## `voice(client).openInDiscord(sessionName)`

Reads the channel and opens its `inviteUrl` in a new tab (`window.open(url, '_blank', 'noopener')`). Call it from a
click, so the browser lets the tab open.

| Answer | When |
|---|---|
| `ok` | The invite was opened. |
| `refused` `notFound` | The channel has no invite yet (not `ready`), or as for `channel()`. |
| `refused` `popupBlocked` | There is no browser window to open it from. |

## Reasons

| Reason | Message |
|---|---|
| `permissionDenied` | *You are not allowed to do that.* |
| `notFound` | *That could not be found.* |
| `signInRequired` | *Sign in to use this.* |
| `notConfigured` | *This online feature is not set up for this game.* |

## Example

The [multiplayer](/docs/game-client/multiplayer) BabylonJS example shows the channel after the join, a start button for the host
only, and opens the channel in Discord once it is ready:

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
