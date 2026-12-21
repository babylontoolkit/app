# Friends and invites

The friends-and-invites part brings friends into the same game room. In a browser it makes an **invite link**: the
game's address with the room's name (and a protected room's code), which the player shares or copies; the friend
opens it, and the game joins that room. Inside a **Discord Activity** it also reads the player's Discord friends and
opens Discord's own invite dialog, through the game's own Discord Embedded App SDK.

```ts
import { friendsAndInvites } from '@codewrx/discord-game-client/friends-and-invites';

const invites = friendsAndInvites(client);                  // in a browser
const invites = friendsAndInvites(client, { discordSdk });  // inside a Discord Activity
```

The Discord Game Client keeps no friends list of its own. Discord friends are read from Discord when the game asks, handed
to the game, and never stored, logged or sent anywhere — not to the Game Backend, not to the game server. The client
never loads the Discord SDK itself: the game passes the `DiscordSDK` instance it already made.

Invite links need the game server (`gameServerUrl`), where the rooms are; see [Multiplayer](/docs/game-client/multiplayer).

## Invite links

A link is the page's address with two parameters added:

| Parameter | What it is |
|---|---|
| `cwxSession` | The room's session name. |
| `cwxInvite` | Only for a protected room (published as not visible): its invite code. Without it the game server refuses the join with `inviteInvalid`. |

Anything else in the address (`?level=3`, `#garage`) is kept, so the friend lands on the same page.

### `friendsAndInvites(client).inviteLink(sessionName)`

Builds the room's invite link. Only the room's members may ask the game server for its code, so call it after
joining.

| Answer | When |
|---|---|
| `ok` with the link | The player is in the room. An open room's link has no `cwxInvite`. |
| `refused` `signInRequired` | Nobody is signed in. |
| `refused` `permissionDenied` | The player is not in that room. |
| `refused` `notConfigured` | No `gameServerUrl`, a game server without the invite route yet, or no web address (outside a browser page). |
| `refused` `invalidRequest` | The session name is empty. |
| `notSent` | The game server could not be reached in time (`offline`, `timeout`, `serverError`). |

### `friendsAndInvites(client).shareInvite(sessionName)`

Builds the link and hands it on: to the device's share sheet when the browser has one (`navigator.share`), else to
the clipboard. Call it from the **Invite** button's click — browsers share and copy only right after the player did
something. A dismissed share sheet falls back to the clipboard.

| Answer | When |
|---|---|
| `ok` `shared` | The share sheet took the link. |
| `ok` `copied` | The link is on the clipboard: tell the player (*Invite link copied*). |
| `refused` `permissionDenied` | The browser allowed neither. Show the link from `inviteLink` for the player to copy. |
| any refusal of `inviteLink` | As above. |

### `friendsAndInvites(client).readInviteFromAddress()`

Reads `cwxSession` and `cwxInvite` from the page's address and removes them (with `history.replaceState`, keeping
the rest of the address and the history state), so a reload or a copied address does not join again. It answers
`{ sessionName, inviteCode }` — `inviteCode` is `null` for an open room — or `null` when the address has no invite.
Call it once when the game starts, then turn the invite into join options:

```ts
const invite = await friendsAndInvites(client).readInviteFromAddress();
if (invite.status === 'ok' && invite.value !== null) {
  const join = await multiplayer(client).joinOptionsForInvite(invite.value);
  // join.value: { sessionName, sessionProperties } → runner.startGame({ sessionName, sessionProperties, … })
}
```

## Discord friends (inside an Activity)

Inside a Discord Activity the page's address is Discord's, so a link is not how friends come in: Discord's invite
dialog is. Pass the game's `DiscordSDK` instance and ask for the `relationships.read` scope when the Activity calls
`authorize` (see the example below). Outside an Activity there is no SDK, and both calls answer
`friendsNotAvailable` — show the **Invite** link button instead.

### `friendsAndInvites(client, { discordSdk }).discordFriends()`

Reads the player's Discord friends: `{ discordId, username, displayName, avatarUrl }` for each (blocked users and
pending requests are left out). The list goes to the game and nowhere else.

| Answer | When |
|---|---|
| `ok` with the friends | Discord answered. |
| `refused` `friendsNotAvailable` | No `discordSdk`: the game is not in a Discord Activity. |
| `refused` `permissionDenied` | Discord refused: the Activity did not ask for `relationships.read`, or the player said no. |
| `notSent` `timeout` | Discord did not answer within `requestTimeoutMs`. |

`relationships.read` is a Discord scope an application may need Discord's approval to use; until Discord grants it,
the call answers `permissionDenied` and the invite dialog below still works.

### `friendsAndInvites(client, { discordSdk }).openDiscordInviteDialog()`

Opens Discord's invite dialog over the Activity, where the player picks friends to invite. Discord sends the
invites itself; the friend joins the same Activity instance.

| Answer | When |
|---|---|
| `ok` | The dialog opened. |
| `refused` `friendsNotAvailable` | No `discordSdk`. |
| `refused` `permissionDenied` | Discord refused. |

## Reasons

| Reason | Message |
|---|---|
| `friendsNotAvailable` | *Your friends list is not available here.* (or *Discord friends are available only inside a Discord Activity.*) |
| `permissionDenied` | *You are not allowed to do that.* (or a sentence naming what was refused) |
| `signInRequired` | *Sign in to use this.* |
| `notConfigured` | *This online feature is not set up for this game.* |
| `inviteInvalid` | *That invite is no longer valid.* (from the join, when the code is wrong or the room was replaced) |

## Example: Discord Activity sign-in

Inside an Activity the game signs in with the code from the Embedded App SDK's `authorize`, maps the Game Backend's
address through Discord's proxy with `patchUrlMappings`, then reads the player's friends and opens the invite dialog.
In the Discord Developer Portal, add the URL mapping `/supabase` → `<ref>.supabase.co` that the App Builder's
**Game Services** panel lists. The player has the same account, saves and scores as in the browser.

```ts
// activity-sign-in.ts — a game running as a Discord Activity: route the Game Backend through Discord's proxy, ask Discord
// for a sign-in code, sign in with it (the same account, saves and scores as in the browser), authenticate the SDK with
// the Discord token the sign-in answers, then show the player's Discord friends and open Discord's invite dialog. The game brings its own Embedded App SDK; the Discord Game Client never
// loads it.

import { createGameClient, type ActivityPlayer, type DiscordFriend, type GameClient, type GameClientResult, type GameClientSettings } from "@codewrx/discord-game-client";
import { friendsAndInvites, type FriendsAndInvitesPart } from "@codewrx/discord-game-client/friends-and-invites";
import { signIn } from "@codewrx/discord-game-client/sign-in";

// In the game these two come from the SDK: `import { DiscordSDK, patchUrlMappings } from "@discord/embedded-app-sdk";`
// The declarations below stand in for that import, so this example compiles without the SDK installed.

/** The Embedded App SDK's client, as far as this example uses it. */
declare class DiscordSDK {
    /** @param clientId The Discord application's client ID. */
    constructor(clientId: string);
    /** Settles once Discord is ready to take commands. */
    ready(): Promise<void>;
    /** The SDK's commands. */
    commands: {
        /** Asks the player to allow the scopes; answers a one-time code. */
        authorize(args: { client_id: string; response_type: "code"; state: string; prompt: "none"; scope: string[] }): Promise<{ code: string }>;
        /** Signs the SDK in with Discord's access token, for the commands that need it (`setActivity` …). */
        authenticate(args: { access_token: string }): Promise<unknown>;
        /** The player's Discord relationships (needs `relationships.read`). */
        getRelationships(): Promise<{ relationships: unknown[] }>;
        /** Opens Discord's invite dialog over the Activity. */
        openInviteDialog(): Promise<null>;
    };
}

/** Routes requests for a host through the Activity's proxy (`/.proxy/<prefix>`). */
declare function patchUrlMappings(mappings: { prefix: string; target: string }[]): void;

/** The Discord application's client ID (public), from the Discord Developer Portal. */
const DISCORD_CLIENT_ID: string = "123456789012345678";

/** The Game Backend's Supabase project ref: the part before `.supabase.co`. */
const SUPABASE_REF: string = "abcdefghijklmnop";

/**
 * The scopes the Activity asks for: who the player is, their email for the account, and their friends. Leave out
 * `relationships.read` to skip the friends list; the invite dialog works without it.
 */
const ACTIVITY_SCOPES: string[] = ["identify", "email", "relationships.read"];

/**
 * The game's public settings. In a project, import them instead:
 * `import gameBackend from "./config/game-backend.json";` — the App Builder writes that file.
 */
const gameBackend: GameClientSettings = {
    gameId: "my-kart-racer",
    supabaseUrl: `https://${SUPABASE_REF}.supabase.co`,
    publishableKey: "sb_publishable_0123456789abcdef",
    gameServerUrl: null,
};

/** The friends list on the lobby screen. */
const friendsList: HTMLElement = document.querySelector<HTMLElement>("#friends") ?? document.createElement("ul");

/** The lobby's invite button. */
const inviteButton: HTMLButtonElement = document.querySelector<HTMLButtonElement>("#invite") ?? document.createElement("button");

/**
 * Starts the Activity: proxy first (before the client makes any request), then Discord's code, then the sign-in.
 * @returns The client and the friends part, or `null` when the sign-in failed.
 */
async function startActivity(): Promise<{ client: GameClient; invites: FriendsAndInvitesPart } | null> {
    // Inside an Activity the page may reach only Discord's proxy: the panel lists this mapping for the portal.
    patchUrlMappings([{ prefix: "/supabase", target: `${SUPABASE_REF}.supabase.co` }]);

    const discordSdk: DiscordSDK = new DiscordSDK(DISCORD_CLIENT_ID);
    await discordSdk.ready();
    const { code } = await discordSdk.commands.authorize({
        client_id: DISCORD_CLIENT_ID,
        response_type: "code",
        state: "",
        prompt: "none",
        scope: ACTIVITY_SCOPES,
    });

    const client: GameClient = createGameClient(gameBackend);
    const answer: GameClientResult<ActivityPlayer> = await signIn(client).withDiscordActivity(code);
    if (answer.status !== "ok") {
        console.warn(answer.message);
        return null;
    }
    // Discord's token, kept in this answer only: hand it to the SDK and nowhere else. `null` from an older backend kit,
    // when only the SDK commands that need `authenticate` (such as `setActivity`) are unavailable.
    if (answer.value.discordAccessToken !== null) await discordSdk.commands.authenticate({ access_token: answer.value.discordAccessToken });
    return { client, invites: friendsAndInvites(client, { discordSdk }) };
}

/**
 * Shows the player's Discord friends. The list is only drawn: nothing about it is kept or sent.
 * @param invites The friends part.
 */
async function showFriends(invites: FriendsAndInvitesPart): Promise<void> {
    const answer: GameClientResult<DiscordFriend[]> = await invites.discordFriends();
    if (answer.status !== "ok") {
        // `permissionDenied`: the player did not allow `relationships.read`; the invite button still works.
        friendsList.hidden = true;
        return;
    }
    friendsList.replaceChildren(
        ...answer.value.map((friend) => {
            const item: HTMLLIElement = document.createElement("li");
            item.textContent = friend.displayName;
            return item;
        }),
    );
}

/**
 * Signs in and fills the lobby.
 * @returns Nothing.
 */
async function openLobby(): Promise<void> {
    const activity = await startActivity();
    if (activity === null) return;
    await showFriends(activity.invites);
    inviteButton.addEventListener("click", () => void activity.invites.openDiscordInviteDialog());
}

void openLobby();
```

## Example: a lobby with invites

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
