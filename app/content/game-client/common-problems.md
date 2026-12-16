# Common problems

The problems developers meet most often with the Discord Game Client, what causes each one, and how to fix it. Every reason
and message below is the one the client gives; the full list is in [Start here](/docs/game-client/start-here#every-call-answers-one-of-three-ways).

## Sign-in in the preview opens a window

**What you see.** In the App Builder's preview, pressing the sign-in button opens Discord in a new window instead of
moving the page to Discord. The published game moves the page instead.

**Why.** The preview runs the game inside a frame, and Discord's sign-in page cannot be shown in a frame. Inside a
frame `signIn(client).withDiscord()` and `access(client).requirePlay()` use `mode: 'popup'` by default; on a normal page
they use `mode: 'redirect'` (see [Sign-in](/docs/game-client/sign-in)).

**What to do.** Nothing — this is expected. Sign in through the window; the preview hears the sign-in and the
`signedIn` event fires. When the browser blocks the window, see [A popup is blocked](#a-popup-is-blocked). To test the
redirect, open the published game, or the preview in its own tab.

## Sign-in fails inside a Discord Activity

**What you see.** Inside a Discord Activity, `signIn(client).withDiscordActivity(code)` answers `notSent` `offline`,
or every call after it does, while the same game works in a browser.

**Why.** An Activity runs behind Discord's proxy and may reach only the addresses its **URL Mappings** list. Without a
mapping for the Game Backend, every request to Supabase is stopped before it leaves Discord.

**What to do.** In the Discord Developer Portal, open the application's **Activities → URL Mappings** and add the
mapping the App Builder's **Sign-in** section lists: `/supabase` → `<ref>.supabase.co`, where `<ref>` is the Supabase
project's ref. In the game, call the Embedded App SDK's `patchUrlMappings` with the same mapping before creating the
client, as the [Discord Activity example](/docs/game-client/friends-and-invites#example-discord-activity-sign-in) does. The Discord Game Client
does not include the Embedded App SDK; the game brings its own.

## The game server refuses signed-in players (legacy JWT keys)

**What you see.** Players sign in, but joining a room answers `refused` `signInRequired`, and the game server's log
says `supabaseLegacyKeys` with *Move this Supabase project to signing keys*. The Game Backend panel shows the
**Multiplayer** service as *Needs attention* with the action *Move to signing keys*.

**Why.** The Supabase project still signs its sign-ins with the old shared secret (legacy JWT keys). The game server
checks every sign-in against the project's public signing keys, so it cannot accept those tokens. Projects created
since October 2025 use signing keys already; older ones must move.

**What to do.** In the Supabase dashboard, open **Project Settings → JWT Keys** and move the project to signing keys
(Supabase's [signing keys guide](https://supabase.com/docs/guides/auth/signing-keys) walks through it). Players sign in
again once, and the game server accepts them. Sign-in, saves, leaderboards and the shop do not depend on this; only the
game server does.

## Every call answers `backendOffline`

**What you see.** Calls answer `refused` `backendOffline`, with the message *Online features are unavailable right
now.*

**Why.** The Game Backend's services are offline. They need an active codewrx monthly plan: when a plan ends, the
services keep working for a 14-day notice period, then go offline for every game of that developer. The App Builder and
the Game Backend panel warn before that happens, with the date and how to renew.

**What to do.** As the developer, renew the codewrx plan; the services come back without anything to set up again. In
the game, treat `backendOffline` as "play offline": keep the game playable, show the message, and do not retry in a
loop. A match already being played on the game server carries on until it ends.

## Calls answer `updateRequired`

**What you see.** A call answers `refused` `updateRequired`, with the message *The game's online services need an
update. Try again later.*

**Why.** The game uses a newer Discord Game Client than the Game Backend set up in the developer's Supabase project. The parts
that still fit keep working; the call that needs the newer backend is refused.

**What to do.** Open the project's Game Backend panel. The **Overview** shows the service as *Update available*, with
the installed and the latest version, and its **Next step** button opens the section that updates it. Nothing in the
game has to change.

## A popup is blocked

**What you see.** A call answers `refused` `popupBlocked`, with the message *The browser blocked the window. Allow
pop-ups for this page and try again.*

**Why.** Browsers allow a new window only straight from the player's click. Sign-in opens one in `popup` mode (the
default inside a frame), and so does `shop(client).buy()` with `mode: 'popup'`. A call made after an `await`, a timer
or a page load is no longer "inside the click", and the browser blocks the window.

**What to do.** Call `withDiscord()`, `requirePlay()` or `buy()` directly from the button's click handler, before
awaiting anything else. Show the message and let the player press the button again after allowing pop-ups. For
purchases, the default `mode: 'overlay'` opens the Pay Station over the game and no pop-up blocker can stop it (see
[Shop](/docs/game-client/shop)).

## A player is refused by a Discord Invite Only game

**What you see.** `access(client).requirePlay()` answers `refused` `notOnInviteList` with *This game is invite only,
and `<username>` is not on the list.*, or `canPlay()` answers `ok` with `allowed: false` and the reason
`notOnInviteList`.

**Why.** The game's play mode is **Discord Invite Only**, and the Discord account that signed in is not on this game's
list. Each game has its own list; another project's list never lets anyone in. A person's first sign-in locks their
entry to their Discord account, so a different account with the same username is refused too. The developer needs an
entry as well — there are no exceptions.

**What to do.** In the Game Backend panel's **Who can play** section, add the player's Discord username (and your own
with **Add me**). When a player has moved to a new Discord account, press **Free** on their entry so their next sign-in
locks it again. In the game, show the message and offer to sign in with another Discord account, as the
[Invite Only recipe](/docs/game-client/recipe-invite-only-game) does.

**Other answers from the same check.**

| Reason | Message | What to do |
|---|---|---|
| `cannotCheckPlayList` | *The game cannot check who may play right now. Try again soon.* | The list could not be read; let the player try again in a moment. |
| `notAllowedToPlay` | *This game is not open to you.* | The game is not open to this player; show the message. |
| `signInRequired` | *Sign in to use this.* | The game needs a signed-in player (**Discord Player** or **Discord Invite Only**); `requirePlay()` signs them in for you. |
