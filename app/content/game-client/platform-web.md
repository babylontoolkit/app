# Web pages

The Discord Game Client works on any web page, with or without a game on it: the game's website, a tournament page, a page
that sells a season pass. A page that is built with a bundler imports only the parts it uses
(see [the leaderboard page recipe](/docs/game-client/recipe-web-page-without-a-game)); a plain HTML page loads the script-tag build:

```html
<script src="https://unpkg.com/@codewrx/discord-game-client/dist/codewrx-discord-game-client.iife.js"></script>
```

It puts the client and every part on `window.CodewrxGameClient`: `createGameClient`, `signIn`, `access`, `profile`,
`saves`, `leaderboards`, `shop`, `friendsAndInvites`, `multiplayer` and `voice`. Every call answers the same
`GameClientResult` as the module build.

## How the page works

- **Same settings as the game.** Create the client from the game's `src/config/game-backend.json` (the game ID,
  Supabase address and publishable key — all public). `gameServerUrl` is not needed on a page without a game.
- **Signing in returns to the page.** `signIn(client).withDiscord()` goes to Discord and comes back to the page's own
  address, signed in. On the game's own site the page shares the game's sign-in.
- **Reading needs no sign-in.** The board's best scores show for every visitor; saving, posting a score and buying need
  a signed-in player.
- **Drawn on events, not in a loop.** The page draws when it opens, when a button is pressed and when the `signedIn` /
  `signedOut` events fire. No `requestAnimationFrame`, no timer.

## In a codewrx template

The pages of every codewrx template (BabylonJS, ThreeJS, Phaser, Unity, Unreal and Generic Engine) already have a
sign-in button: `src/components/PlayerSignIn.tsx`, bottom right on every page but the game. Signed in, it shows the
player's avatar and name; its menu has High scores (the top 5 of the game's first board) and Sign out. It shows while the game signs in
with CODEWRX: once `"enabled"` is `true` in the settings file and the App Builder has written the game's key into
`src/config/game-backend.json`. The templates ship `"enabled": false`, the first field of that file: CODEWRX game services are off, the template's client is
`null`, the button is not shown and nothing is sent, until you set it to `true` and save. A missing `enabled` reads as off.

## The sample page

A page that signs in, shows a leaderboard, saves, posts a score and buys a test item:

```html
<!doctype html>
<!--
  web-page.html — a plain web page with no game and no bundler: the script-tag build of the Discord Game Client
  (`window.CodewrxGameClient`) signs a player in with Discord, shows a leaderboard's best scores, saves, posts a score
  and buys a test item. It draws only when something happens (the page opens, a button is pressed, the player signs in
  or out) — there is no frame loop.
-->
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My Kart Racer — online</title>
    <style>
      body { max-width: 560px; margin: 40px auto; padding: 0 16px; font: 15px/1.5 system-ui, sans-serif; color: #1d1b24; }
      button { min-height: 36px; margin: 0 6px 6px 0; padding: 0 14px; border: 0; border-radius: 8px; color: #fff; background: #5865f2; font: inherit; cursor: pointer; }
      button[hidden] { display: none; }
      table { width: 100%; border-collapse: collapse; }
      td { padding: 6px 4px; border-bottom: 1px solid #e4e2ea; }
      #status { min-height: 1.5em; color: #5b5866; }
    </style>
  </head>
  <body>
    <h1>My Kart Racer</h1>
    <p id="player">Not signed in</p>
    <p>
      <button type="button" id="sign-in">Sign in with Discord</button>
      <button type="button" id="sign-out" hidden>Sign out</button>
    </p>
    <p id="player-actions" hidden>
      <button type="button" id="save">Save</button>
      <button type="button" id="post-score">Post a score</button>
      <button type="button" id="buy">Buy a test item</button>
    </p>
    <p id="status" role="status"></p>

    <h2>Best laps</h2>
    <table>
      <tbody id="scores"></tbody>
    </table>

    <script src="https://unpkg.com/@codewrx/discord-game-client/dist/codewrx-discord-game-client.iife.js"></script>
    <script>
      /** The Discord Game Client's calls, put on the page by the script-tag build. */
      const { createGameClient, signIn, leaderboards, saves, shop } = window.CodewrxGameClient;

      /** The leaderboard the page shows and posts to. */
      const BOARD_ID = 'lap-time';

      /** The save slot the page writes. */
      const SAVE_SLOT = 'web';

      /** The score the page posts: a lap time in milliseconds. */
      const SAMPLE_SCORE = 61250;

      /** How many of the board's best scores the page shows. */
      const TOP_SCORE_COUNT = 10;

      /** The game's one client, made from its public settings (`src/config/game-backend.json`). */
      const client = createGameClient({
        gameId: 'my-kart-racer',
        supabaseUrl: 'https://abcdefghijklmnop.supabase.co',
        publishableKey: 'sb_publishable_0123456789abcdef',
      });

      const playerLine = document.querySelector('#player');
      const statusLine = document.querySelector('#status');
      const scoreRows = document.querySelector('#scores');
      const signInButton = document.querySelector('#sign-in');
      const signOutButton = document.querySelector('#sign-out');
      const playerActions = document.querySelector('#player-actions');

      /**
       * Shows who is playing and the buttons that need a signed-in player.
       * @param {{ displayName: string } | null} player The player, or null when signed out.
       */
      function showPlayer(player) {
        playerLine.textContent = player === null ? 'Not signed in' : `Signed in as ${player.displayName}`;
        signInButton.hidden = player !== null;
        signOutButton.hidden = player === null;
        playerActions.hidden = player === null;
      }

      /**
       * Fills the table with the board's best scores. Reading needs no sign-in.
       * @returns {Promise<void>}
       */
      async function showTopScores() {
        const answer = await leaderboards(client).top(BOARD_ID, { limit: TOP_SCORE_COUNT });
        scoreRows.replaceChildren();
        if (answer.status !== 'ok') {
          statusLine.textContent = answer.message;
          return;
        }
        for (const entry of answer.value) {
          const row = document.createElement('tr');
          for (const text of [`#${entry.rank}`, entry.displayName, (entry.score / 1000).toFixed(3) + ' s']) {
            const cell = document.createElement('td');
            cell.textContent = text;
            row.append(cell);
          }
          scoreRows.append(row);
        }
      }

      /**
       * Saves the page's slot, passing the revision last read so a save from another device is never overwritten.
       * @returns {Promise<string>} The sentence to show.
       */
      async function saveProgress() {
        const stored = await saves(client).read(SAVE_SLOT);
        const isNewSlot = stored.status === 'refused' && stored.reason === 'notFound';
        if (stored.status !== 'ok' && !isNewSlot) return stored.message;
        const expectedRevision = stored.status === 'ok' ? stored.value.revision : null;
        const answer = await saves(client).write(SAVE_SLOT, { visitedAt: new Date().toISOString() }, expectedRevision);
        return answer.status === 'ok' ? `Saved (revision ${answer.value.revision}).` : answer.message;
      }

      /**
       * Posts the sample lap time, then shows the board again.
       * @returns {Promise<string>} The sentence to show.
       */
      async function postScore() {
        const answer = await leaderboards(client).post(BOARD_ID, SAMPLE_SCORE);
        if (answer.status !== 'ok') return answer.message;
        await showTopScores();
        return answer.value.rank === null ? 'Score posted.' : `Score posted — rank ${answer.value.rank}.`;
      }

      /**
       * Buys the game's first item on sale; in test mode the Pay Station takes Xsolla's test cards.
       * @returns {Promise<string>} The sentence to show.
       */
      async function buyTestItem() {
        const products = await shop(client).listProducts();
        if (products.status !== 'ok') return products.message;
        const testItem = products.value.find((product) => product.isForSale && product.kind === 'item');
        if (testItem === undefined) return 'The shop has no item on sale yet.';
        const answer = await shop(client).buy(testItem.productId);
        if (answer.status !== 'ok') return answer.message;
        return answer.value.outcome === 'success' ? `${testItem.name} bought.` : `The Pay Station closed (${answer.value.outcome}).`;
      }

      /**
       * Runs one button's action and shows its sentence.
       * @param {() => Promise<string>} action The action.
       */
      async function runAction(action) {
        statusLine.textContent = 'Working…';
        statusLine.textContent = await action();
      }

      signInButton.addEventListener('click', () => void runAction(async () => {
        const answer = await signIn(client).withDiscord();
        return answer.status === 'ok' ? `Welcome, ${answer.value.displayName}.` : answer.message;
      }));
      signOutButton.addEventListener('click', () => void runAction(async () => {
        const answer = await signIn(client).signOut();
        return answer.status === 'ok' ? 'Signed out.' : answer.message;
      }));
      document.querySelector('#save').addEventListener('click', () => void runAction(saveProgress));
      document.querySelector('#post-score').addEventListener('click', () => void runAction(postScore));
      document.querySelector('#buy').addEventListener('click', () => void runAction(buyTestItem));

      client.on('signedIn', ({ player }) => showPlayer(player));
      client.on('signedOut', () => showPlayer(null));
      void signIn(client).current().then((answer) => showPlayer(answer.status === 'ok' ? answer.value : null));
      void showTopScores();
    </script>
  </body>
</html>
```

## Testing it

- Open the page signed out: the board's best scores show, and the player buttons are hidden.
- Sign in with Discord: the page comes back with your name and the Save, Post a score and Buy a test item buttons.
- Buy with one of Xsolla's test cards while the shop is in test mode (see [Testing purchases](/docs/game-client/testing-purchases)).
