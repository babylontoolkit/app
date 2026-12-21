# Recipe: a Discord Invite Only game

A Discord Invite Only game lets in only the Discord accounts on its own list: playtesters, a closed beta, a
group of friends. This recipe sets the game up in the App Builder, then gates the game's main menu with
[`access(client).requirePlay()`](/docs/game-client/access).

## 1. Set it up in the App Builder

1. Open the project, choose **Game Services** in the ⋯ project menu and set up Discord sign-in in **Sign-in**. Until it is Ready, **Discord
   Player** and **Discord Invite Only** cannot be picked.
2. In **Who can play**, add the Discord usernames of the people who may play, each with a note (*Playtester*,
   *Artist*). There are no exceptions: you need an entry too — type your own Discord username and press **Add me**.
3. Pick **Discord Invite Only**. It takes effect at once, without restarting anything. While the list is empty,
   the panel warns that nobody can play.

Each game has its own list; another project's list never lets anyone in here. A person's first sign-in locks
their entry to their Discord account, so a later rename keeps their place, and someone else who takes the old name
is refused. **Free** unlocks an entry, for when a player moves to a new Discord account. Picking another mode keeps
the list for later.

The mode holds everywhere, not only on a screen in the game: someone not on the list cannot play, save, post scores,
buy or join a room. It does not hide the game's files from someone determined.

## 2. Gate the main menu

Call `requirePlay()` before the main menu shows. It signs the player in with Discord when nobody is signed in, then
checks the list:

| Answer | Show |
|---|---|
| `ok` | The main menu. |
| `refused` `notOnInviteList` | The message, which names the Discord username that was tried — *This game is invite only, and `<username>` is not on the list.* — and a way to sign in with another Discord account. |
| `refused` `cannotCheckPlayList` | The message and **Try again**. The list could not be checked, so nobody is let in; never offer a way around it. |
| anything else | The message and **Try again** (a cancelled or blocked sign-in, the backend paused or unreachable). |

```ts
// invite-only.ts — a Discord Invite Only game: before the main menu shows, `requirePlay()` signs the player in with
// Discord and checks the game's list. A listed player gets the menu; anyone else is told so, with the Discord
// username that was tried, and can sign in with another account. When the list cannot be checked, nobody gets in.

import { createGameClient, type GameClient, type GameClientResult, type GameClientSettings } from "@codewrx/discord-game-client";
import { access } from "@codewrx/discord-game-client/access";
import { signIn } from "@codewrx/discord-game-client/sign-in";

/**
 * The game's public settings. In a project, import them instead:
 * `import gameBackend from "./config/game-backend.json";` — the App Builder writes that file.
 */
const gameBackend: GameClientSettings = {
    gameId: "my-kart-racer",
    supabaseUrl: "https://abcdefghijklmnop.supabase.co",
    publishableKey: "sb_publishable_0123456789abcdef",
    gameServerUrl: null,
};

/** The game's one client. */
const client: GameClient = createGameClient(gameBackend);

/** The main menu, hidden until the player may play. */
const mainMenu: HTMLElement = document.querySelector<HTMLElement>("#main-menu") ?? document.createElement("nav");

/** The screen shown instead of the menu when the player may not play. */
const gateScreen: HTMLElement = document.querySelector<HTMLElement>("#gate") ?? document.createElement("section");

/** The gate screen's message. */
const gateMessage: HTMLElement = gateScreen.querySelector<HTMLElement>("p") ?? document.createElement("p");

/** The gate screen's button: try again, or sign in with another Discord account. */
const gateButton: HTMLButtonElement = gateScreen.querySelector<HTMLButtonElement>("button") ?? document.createElement("button");

/** What the gate button does next. */
let gateAction: () => Promise<void> = openGame;

/**
 * Shows the gate screen with a message and one button.
 * @param message What to tell the player.
 * @param buttonLabel The button's label.
 * @param action What the button does.
 */
function showGate(message: string, buttonLabel: string, action: () => Promise<void>): void {
    mainMenu.hidden = true;
    gateScreen.hidden = false;
    gateMessage.textContent = message;
    gateButton.textContent = buttonLabel;
    gateAction = action;
}

/**
 * Signs the player out, so the next `requirePlay()` asks Discord again and they can pick another account.
 * @returns Nothing; the gate opens again.
 */
async function switchAccount(): Promise<void> {
    await signIn(client).signOut();
    await openGame();
}

/**
 * Lets the player in before the menu shows: signs in with Discord when needed, then checks the invite list.
 * @returns Nothing; the menu shows, or the gate says why not.
 */
async function openGame(): Promise<void> {
    const playAnswer: GameClientResult<void> = await access(client).requirePlay();

    if (playAnswer.status === "ok") {
        gateScreen.hidden = true;
        mainMenu.hidden = false;
        return;
    }

    if (playAnswer.status === "refused" && playAnswer.reason === "notOnInviteList") {
        // The message names the Discord username that was tried, e.g. "… and kartfan is not on the list."
        showGate(playAnswer.message, "Sign in with another Discord account", switchAccount);
        return;
    }

    if (playAnswer.status === "refused" && playAnswer.reason === "cannotCheckPlayList") {
        // The list could not be checked, so nobody is let in: offer a retry, never a way around it.
        showGate(`${playAnswer.message} Nobody can play until it can.`, "Try again", openGame);
        return;
    }

    // A cancelled or blocked sign-in, the backend paused or unreachable: say so and let the player try again.
    showGate(playAnswer.message, "Try again", openGame);
}

gateButton.addEventListener("click", () => void gateAction());
void openGame();
```

## Testing it

- Signed in with an account on the list, the menu shows.
- Signed in with an account that is not on the list, the gate names that account's username. **Sign in with another
  Discord account** signs out and asks Discord again.
- Remove an entry in the panel and that player is refused at their next check; a match already running is not
  interrupted.
