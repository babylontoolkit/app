# Unity games

A Unity WebGL game runs in a frame of the codewrx Unity template's page, and the Discord Game Client runs in that page. The
game reaches it through the web message bus it already uses: `CodewrxGameClient.Call` posts `gameClient:call`, the
page's Discord Game Client runs the call, and the answer comes back as `gameClient:result`. The game never talks to Supabase
itself, and the page needs nothing but its Game Backend settings.

## What is already in place

| Where | What it does |
|---|---|
| Template `src/config/game-backend.json` and `src/config/gameClient.ts` | The game's public settings and its one client, `null` while `"enabled": false` turns CODEWRX game services off. |
| Template `src/messaging/GameClientBridge.ts` | `startGameClientBridge(bus, gameClient)`, started by `src/unity/system/unity.tsx` with the frame's bus. It answers the game's calls and forwards the client's events. |
| Template `src/components/PlayerSignIn.tsx` | The default sign-in button and player chip, bottom right, shown on every page but the game while the game signs in with CODEWRX. Signed in, it shows the player's avatar and name; its menu has High scores (the top 5 of the game's first board) and Sign out. It uses the client the bridge serves, so a sign-in from the chip reaches the game as `signedIn`, and a sign-in from the game updates the chip. |
| Package `com.codewrx.webmessagebus`, `Runtime/CodewrxGameClient.cs` | `CodewrxGameClient.Call(part, method, params arguments)` and the `EventReceived` event. |
| Test project `Assets/Samples/GameClientSample/` | The sample: `GameClientSampleMenu` (sign in, save, post a score, buy a test item, join a room) and `Editor/GameClientSampleSceneBuilder`, which makes its scene. |

The template ships with CODEWRX game services off (`"enabled": false`, the first field of `src/config/game-backend.json`).
Set it to `true` and save the file to use them. Sign-in is then on as soon as the App Builder writes the project's game key into the same file
(`playerServices`), a moment later: sign-in and leaderboards work through CODEWRX with or without a
Game Backend, and the sign-in button shows. While it is `false`, the client is `null`, the sign-in button is not shown, and every call answers `refused` `notConfigured`, so you can build your own services. A missing `enabled` reads as off. The settings file is the
only place the client's settings come from.


## Calling the client

`Call` takes the part, the method and the method's arguments, exactly as the page would call them; each argument is
sent as JSON. It answers a `GameClientResult` and never throws:

| Field | What it holds |
|---|---|
| `status` | `ok`, `refused` or `notSent` |
| `reason` | why a call was refused, for example `signInRequired` |
| `message` | a sentence to show the player when the call did not succeed |
| `valueJson` | the value as JSON text; read it with `ReadValue<T>()` |

```csharp
using Codewrx.Messaging;

GameClientResult posted = await CodewrxGameClient.Call("leaderboards", "post", "lap-time", 61250);
if (!posted.IsOk) statusText.text = posted.message;

GameClientResult stored = await CodewrxGameClient.Call("saves", "read", "slot-1");
SaveSlot slot = stored.ReadValue<SaveSlot>();   // your own class with the fields you need: revision, data …
```

The parts and methods are the page's: `signIn`, `access`, `profile`, `saves`, `friendsAndInvites`, `leaderboards`,
`shop`, `multiplayer`, `voice`, and `client` for `services()`. An option object is a dictionary:
`CodewrxGameClient.Call("signIn", "withDiscord", new Dictionary<string, object> { ["mode"] = "popup" })`. A part or
method the client does not have is refused `invalidRequest`.

Events arrive on `CodewrxGameClient.EventReceived` with their name (`signedIn`, `signedOut`, `purchased`,
`entitlementsChanged`, `sessionChanged`) and their data as JSON text:

```csharp
CodewrxGameClient.EventReceived += (eventName, dataJson) =>
{
    if (eventName == "entitlementsChanged") _ = RefreshInventory();
};
```

## The sample

`GameClientSampleMenu` builds a small uGUI menu once and changes its text only when a call answers or an event
arrives — nothing runs per frame. Its buttons:

| Button | Calls |
|---|---|
| Sign in with Discord | `signIn.withDiscord({ mode: 'popup' })`, so the game keeps running while the player signs in |
| Save | `saves.read('sample')`, then `saves.write('sample', data, revision)` with the revision read |
| Post a score | `leaderboards.post('lap-time', 61250)` |
| Buy a test item | `shop.listProducts()`, then `shop.buy(productId)` on the first item for sale (test mode takes Xsolla's test cards) |
| Join a room | `multiplayer.checkJoin('sample-room')`, `multiplayer.connection()`, then `multiplayer.setCurrentSession('sample-room')` |

`connection()` answers `{ serverUrl, authToken, gameId }`: pass them to the game's own networking to join the room.
Call `setCurrentSession(null)` when the player leaves.

Build it from the terminal: make the scene the build's only scene with
`Codewrx.Samples.Editor.GameClientSampleSceneBuilder.UseAsBuildScene`, then build the WebGL player
(`UnityToolkit/Tools/build-webgl.sh`).

## Testing it

- In the Editor there is no page: calls wait. Answer one by hand with the bus's loopback
  (`WebMessageBus.Inject`) to test a screen.
- In the template, open the WebGL build on `/play` with an empty `game-backend.json`: every button answers that the
  game has no Game Backend yet.
- Set up the Game Backend in the App Builder and try each button: the menu shows the page's answer.
