# Recipe: a lobby with invites

A private lobby lets a player host a room nobody else can find, then bring friends in with a link — or, inside a
Discord Activity, with Discord's own invite dialog. This recipe uses
[`friendsAndInvites(client)`](/docs/game-client/friends-and-invites) for the link and
[`multiplayer(client)`](/docs/game-client/multiplayer) for the join.

## 1. What it needs

- The game server, with the game listed in its `games` and the Game Backend's address (`gameServerUrl` in
  `src/config/game-backend.json`).
- Players signed in: only a room's members may ask for its invite link.

## 2. Host, invite, join

1. **Host**: start the room with `isVisible: false`. The game server leaves it out of the room list and gives it an
   invite code.
2. **Invite**: the **Invite** button calls `shareInvite(sessionName)` from its click. On a phone the share sheet opens
   (`shared`); on a desktop the link is copied (`copied` — say *Invite link copied*). The link is the game's address
   with `?cwxSession=<room>&cwxInvite=<code>`.
3. **Join**: when the game starts, `readInviteFromAddress()` reads the invite and removes it from the address, so a
   reload does not join again. `checkJoin` refuses a room that closed (`roomClosed`) or filled up (`roomFull`);
   `joinOptionsForInvite` turns the invite into `{ sessionName, sessionProperties: { cwxInvite } }` for
   `runner.startGame`. A wrong or old code is refused by the game server with `inviteInvalid`.
4. Call `multiplayer(client).setCurrentSession(name)` after the join and `setCurrentSession(null)` after leaving, so
   the game never joins two rooms at once (`alreadyInRoom`).

```ts
// lobby-with-invites.ts — a private lobby in a browser: the host makes a room nobody can find in the room list, the
// **Invite** button shares (or copies) its link, and a friend who opens the link joins the same room, with the room's
// invite code passed to the toolkit's networking. Works with any engine: the Discord Game Client never touches the scene.

import { createGameClient, type GameClient, type GameClientResult, type GameClientSettings, type SessionInvite } from "@codewrx/discord-game-client";
import { friendsAndInvites, type InviteShareOutcome } from "@codewrx/discord-game-client/friends-and-invites";
import { multiplayer, type GameServerConnection, type InviteJoinOptions } from "@codewrx/discord-game-client/multiplayer";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/**
 * The part of the toolkit's networking runner this example uses. In the game it is the real runner; the Discord Game Client
 * never imports the toolkit.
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
        /** `false` publishes the room as not visible: it is left out of the room list and gets an invite code. */
        isVisible?: boolean;
        sessionProperties?: Record<string, string>;
        authToken: string;
        gameId: string;
        config: { serverUrl: string };
    }): Promise<{ ok: boolean; errorMessage: string | null }>;
}

/** The toolkit's `GameMode.Shared`: every player simulates what they own. */
const SHARED_GAME_MODE: number = 1;

/**
 * The game's public settings. In a project, import them instead:
 * `import gameBackend from "./config/game-backend.json";` — the App Builder writes that file.
 */
const gameBackend: GameClientSettings = {
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
    gameServerUrl: "wss://game.example.com",
};

/** The game's one client. */
const client: GameClient = createGameClient(gameBackend);

/** The lobby's status line. */
const lobbyStatus: HTMLElement = document.querySelector<HTMLElement>("#lobby-status") ?? document.createElement("p");

/** The host's button that makes a private room. */
const hostButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#host") ?? document.createElement("button");

/** The button that invites a friend into the current room. */
const inviteButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#invite") ?? document.createElement("button");

/** The room the player is in, or `null`. */
let currentRoom: string | null = null;

/**
 * Gives the hand-over for the game's networking, signing in first when nobody is.
 * @returns The hand-over, or `null` when the player did not sign in.
 */
async function handOver(): Promise<GameServerConnection | null> {
    let answer: GameClientResult<GameServerConnection> = await multiplayer(client).connection();
    if (answer.status === "refused" && answer.reason === "signInRequired") {
        await signIn(client).withDiscord({ mode: "popup" });
        answer = await multiplayer(client).connection();
    }
    if (answer.status !== "ok") {
        lobbyStatus.textContent = answer.message;
        return null;
    }
    return answer.value;
}

/**
 * Starts the runner in a room and tells the client which room the game is in.
 * @param runner The game's networking runner.
 * @param joinOptions The room and its session properties (an invite code, for a private room).
 * @param isVisible False when hosting a private room.
 * @returns True when the runner joined.
 */
async function enterRoom(runner: NetworkRunnerLike, joinOptions: InviteJoinOptions, isVisible: boolean): Promise<boolean> {
    const connection: GameServerConnection | null = await handOver();
    if (connection === null) return false;
    const started: { ok: boolean; errorMessage: string | null } = await runner.startGame({
        gameMode: SHARED_GAME_MODE,
        sessionName: joinOptions.sessionName,
        isVisible,
        sessionProperties: joinOptions.sessionProperties,
        authToken: connection.authToken,
        gameId: connection.gameId,
        config: { serverUrl: connection.serverUrl },
    });
    if (!started.ok) {
        // A wrong or expired invite code is refused `inviteInvalid` by the game server.
        lobbyStatus.textContent = started.errorMessage ?? "Could not join the room.";
        return false;
    }
    multiplayer(client).setCurrentSession(joinOptions.sessionName);
    currentRoom = joinOptions.sessionName;
    inviteButton.hidden = false;
    lobbyStatus.textContent = `In room ${joinOptions.sessionName}.`;
    return true;
}

/**
 * Hosts a private room with a fresh name.
 * @param runner The game's networking runner.
 * @returns Nothing.
 */
async function hostPrivateRoom(runner: NetworkRunnerLike): Promise<void> {
    const sessionName: string = `lobby-${crypto.randomUUID().slice(0, 8)}`;
    await enterRoom(runner, { sessionName, sessionProperties: {} }, false);
}

/**
 * Shares the current room's invite link, or copies it.
 * @returns Nothing.
 */
async function inviteFriend(): Promise<void> {
    if (currentRoom === null) return;
    const answer: GameClientResult<InviteShareOutcome> = await friendsAndInvites(client).shareInvite(currentRoom);
    if (answer.status !== "ok") {
        lobbyStatus.textContent = answer.message;
        return;
    }
    lobbyStatus.textContent = answer.value === "copied" ? "Invite link copied. Send it to a friend." : "Invite sent.";
}

/**
 * Joins the room of an invite link the page was opened with, after checking the room still takes players.
 * @param runner The game's networking runner.
 * @returns True when the page had an invite and the room was joined.
 */
async function joinFromInviteLink(runner: NetworkRunnerLike): Promise<boolean> {
    const inviteAnswer: GameClientResult<SessionInvite | null> = await friendsAndInvites(client).readInviteFromAddress();
    if (inviteAnswer.status !== "ok" || inviteAnswer.value === null) return false;
    const joinCheck: GameClientResult<void> = await multiplayer(client).checkJoin(inviteAnswer.value.sessionName);
    if (joinCheck.status !== "ok") {
        // `roomClosed` (the host left) or `roomFull`, with a sentence to show.
        lobbyStatus.textContent = joinCheck.message;
        return false;
    }
    const joinOptions: GameClientResult<InviteJoinOptions> = await multiplayer(client).joinOptionsForInvite(inviteAnswer.value);
    if (joinOptions.status !== "ok") return false;
    return enterRoom(runner, joinOptions.value, false);
}

/**
 * Opens the lobby: an invite link joins its room at once; otherwise the player may host.
 * @param runner The game's networking runner.
 * @returns Nothing.
 */
export async function openLobby(runner: NetworkRunnerLike): Promise<void> {
    inviteButton.hidden = true;
    hostButton.addEventListener("click", () => void hostPrivateRoom(runner));
    inviteButton.addEventListener("click", () => void inviteFriend());
    await joinFromInviteLink(runner);
}
```

## Inside a Discord Activity

Inside an Activity the page's address is Discord's, so invite through Discord instead: pass the game's `DiscordSDK`
instance as `friendsAndInvites(client, { discordSdk })`, show `discordFriends()` and open
`openDiscordInviteDialog()` from the **Invite** button. Without the SDK — in a browser — both answer
`friendsNotAvailable`, so one lobby works in both places: show the friends list when it answers, the link button
when it does not. Friends are never stored, logged or sent anywhere. See the Activity example on the
[Friends and invites](/docs/game-client/friends-and-invites) page.

## Testing it

- Host in one browser and press **Invite**: the link is copied, with `cwxSession` and `cwxInvite`.
- Open the link in a second browser, signed in with another Discord account: it joins the same room, and the address
  no longer shows the invite.
- Change one letter of the code and open it: the join is refused `inviteInvalid`.
- Inside the Activity, the friends list shows and **Invite** opens Discord's dialog; in a browser no friends list
  appears.
