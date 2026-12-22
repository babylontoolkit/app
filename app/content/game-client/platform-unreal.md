# Unreal games

An Unreal Engine Wasm game runs in a frame of the codewrx Unreal template's page, and the Discord Game Client runs in that
page. The game reaches it through the UnrealToolkit web message bus: the `UCodewrxGameClient` subsystem posts
`gameClient:call`, the page's Discord Game Client runs the call, and the answer comes back as `gameClient:result`. The game
never talks to Supabase itself.

## What is already in place

| Where | What it does |
|---|---|
| Template `src/config/game-backend.json` and `src/config/gameClient.ts` | The game's public settings and its one client, `null` while `"enabled": false` turns CODEWRX game services off. |
| Template `src/messaging/GameClientBridge.ts` | `startGameClientBridge(bus, gameClient)`, started by `src/unreal/system/unreal.tsx` with the frame's bus. It answers the game's calls and forwards the client's events. |
| Template `src/components/PlayerSignIn.tsx` | The default sign-in button and player chip, bottom right, shown on every page but the game while the game signs in with CODEWRX. Signed in, it shows the player's avatar and name; its menu has High scores (the top 5 of the game's first board) and Sign out. It uses the client the bridge serves, so a sign-in from the chip reaches the game as `signedIn`, and a sign-in from the game updates the chip. |
| Plugin `UnrealToolkit`, `CodewrxGameClient.h` / `.cpp` | `UCodewrxGameClient`, a game instance subsystem: the `Call` node and the `On Game Client Event` event. |

The template ships with CODEWRX game services off (`"enabled": false`, the first field of `src/config/game-backend.json`).
Set it to `true` and save the file to use them. Sign-in is then on as soon as the App Builder writes the project's game key into the same file
(`playerServices`), a moment later: sign-in and leaderboards work through CODEWRX with or without a
Game Backend, and the sign-in button shows. While it is `false`, the client is `null`, the sign-in button is not shown, and every call answers `refused` `notConfigured`, so you can build your own services. A missing `enabled` reads as off. The settings file is the
only place the client's settings come from.


## Calling the client

In Blueprint, get the subsystem with **Get Discord Game Client** and use **Call**:

| Pin | What it takes |
|---|---|
| Part | `signIn`, `access`, `profile`, `saves`, `friendsAndInvites`, `leaderboards`, `shop`, `multiplayer`, `voice` or `client` |
| Method | the part's method, for example `read` |
| Arguments Json | the arguments as a JSON array, for example `["sample"]`; empty for none |
| Callback | an event with one `Discord Game Client Result` input |

The result has `Status` (`ok`, `refused`, `notSent`), `Reason`, `Message` (a sentence to show the player) and
`Value Json`; read fields from `Value Json` with **Parse Web Message JSON** and **Get Field**. Arguments that are not a
JSON array are refused `invalidRequest` at once, as is a part or method the client does not have.

In C++:

```cpp
#include "CodewrxGameClient.h"

FOnGameClientResult OnPosted;
OnPosted.BindDynamic(this, &AMyRaceHud::HandleScorePosted);   // a UFUNCTION taking const FGameClientResult&
UCodewrxGameClient::Get(this)->Call(TEXT("leaderboards"), TEXT("post"), TEXT("[\"lap-time\", 61250]"), OnPosted);
```

Bind **On Game Client Event** for `signedIn`, `signedOut`, `purchased`, `entitlementsChanged` and `sessionChanged`;
its `Data Json` is the event's data as JSON text.

## The sample

The sample level `GameClientSample` has one Blueprint menu (UMG) with five buttons. Each is one **Call**:

| Button | Part · Method · Arguments Json |
|---|---|
| Sign in with Discord | `signIn` · `withDiscord` · `[{"mode":"popup"}]` |
| Save | `saves` · `read` · `["sample"]`, then `saves` · `write` · `["sample", {"level":1}, <revision or null>]` |
| Post a score | `leaderboards` · `post` · `["lap-time", 61250]` |
| Buy a test item | `shop` · `listProducts` · empty, then `shop` · `buy` · `["<productId>"]` |
| Join a room | `multiplayer` · `checkJoin` · `["sample-room"]`, then `multiplayer` · `connection` · empty |

`connection` answers `{ serverUrl, authToken, gameId }` for the game's networking; call `multiplayer` ·
`setCurrentSession` · `["sample-room"]` once joined and `[null]` when the player leaves. The menu sets its text only in
the callbacks — no Tick, no binding that runs every frame.

## Testing it

- In the editor there is no page: calls wait. Answer one with the console command
  `WebMessageBus.Inject gameClient:result "{\"callId\":1,\"result\":{\"status\":\"ok\",\"value\":null}}"`.
- In the template, open the Wasm package on `/play` with an empty `game-backend.json`: every button answers that the
  game has no Game Backend yet.
- Set up the Game Backend in the App Builder and try each button.
