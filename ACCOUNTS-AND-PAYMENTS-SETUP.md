# Setting up accounts, payments and email

For the owner. Do the parts in this order, first for a test site, then again for the live one. Wherever you see `<site>`, use that site's address, for example `staging.codewrx.ai` or `codewrx.ai`. Menus at these companies move now and then; if a name differs, search for it there.

**Where keys go.** Each part ends with names in `CAPITALS`. Put them in the server settings of the site (DEPLOY.md, section 1.4) and, for your own computer, in `AgentWorkspace/.env.local`. Restart the server afterwards. **Never paste a key into a chat, an email or a document.** A key that was seen by someone else must be replaced at its company.

## 1. Resend: sends the emails

The same account sends the sign-up emails (part 2) and the warning before credits expire.

1. At resend.com, open **Domains**, choose **Add domain** and enter `codewrx.ai`.
2. Resend shows a few DNS records. Copy each one to the place where the domain's DNS is managed, then press **Verify**. You should see **Verified**; it can take some hours.
3. Under **API keys**, create one key for the app and a second one for Supabase.
4. Set `RESEND_API_KEY` to the first. Leave `EMAIL_FROM` empty to send from `codewrx.ai <credits@codewrx.ai>`.

Resend's free plan sends 100 emails a day. `EMAIL_DAILY_LIMIT=80` keeps the rest free for sign-ups. Raise it when you have a paid plan.

## 2. Supabase: accounts and the database

1. At supabase.com, create a project. Make a separate one for the test site and the live site.
2. Create the tables. In a terminal, in the `AgentWorkspace` folder, run these three lines. The project's reference is the word before `.supabase.co` in its address.
   ```
   npx supabase login
   npx supabase link --project-ref <reference>
   npx supabase db push
   ```
   Under **Table Editor** you should now see `profiles`, `credit_batches` and `payments`. Always do this before a new version of the server starts.
3. **Authentication → URL Configuration**: set **Site URL** to `https://<site>` and add `https://<site>/**` under **Redirect URLs**.
4. **Authentication → Email → SMTP Settings**: turn on custom SMTP. Sender `accounts@codewrx.ai`, name `codewrx.ai`, host `smtp.resend.com`, port `465`, username `resend`, password: the second key from part 1.
5. **Authentication → Rate Limits**: raise the emails per hour. It starts at 30, which a good day of sign-ups can pass.
6. **Authentication → Email → Templates**: replace the subject and the text of three templates with our files from `supabase/templates/`. Our links also work on another device.

   | Template at Supabase | Our file | Subject |
   |---|---|---|
   | Confirm sign up | `confirm-signup.html` | Confirm your email for codewrx.ai |
   | Reset password | `reset-password.html` | Reset your codewrx.ai password |
   | Change email address | `change-email.html` | Confirm your new email for codewrx.ai |

7. **Authentication → Sign In / Providers**: for email, keep **Confirm email** and **Secure email change** on. For Google and GitHub, create a sign-in app at each company, give it the callback address that Supabase shows there (`https://<reference>.supabase.co/auth/v1/callback`), and paste its ID and secret into Supabase.
8. From the project's API keys page, set `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`. The last one opens everything: server only.

**Make yourself the first admin.** Sign up on the site and confirm your email. Then open **SQL Editor** in Supabase, put your own address in this line and run it:

```sql
update public.profiles set is_admin = true where id = public.user_id_for_email('you@example.com');
```

Reload the site. **Settings** now has an **Admin** tab.

## 3. Stripe: payments

1. In the Stripe dashboard, switch to test mode (Stripe also calls it a sandbox).
2. Under **Developers → API keys**, copy the secret key into `STRIPE_SECRET_KEY`. A test key starts with `sk_test_`. Our server does not use the publishable key.
3. Under **Developers → Webhooks**, add the address `https://<site>/api/stripe-webhook` and choose exactly these events:
   - `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`
   - `invoice.paid`, `invoice.payment_failed`
   - `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
   - `charge.refunded`, `charge.dispute.closed`
4. Copy that webhook's signing secret into `STRIPE_WEBHOOK_SECRET`.
5. Under **Settings → Billing → Customer portal**, leave updating **Payment methods** on, turn **Cancel subscription** and **Switch plan** off, and save. People change and cancel plans on our own page; Stripe's page is only for a new card.

You do not enter products or prices. The server creates them from our price list.

**To go live:** Stripe asks for your business details and bank account first. Then repeat steps 2 to 5 outside test mode. Both keys are new ones, and the secret key starts with `sk_live_`.

## 4. Xsolla: payments, optional

Stripe works without Xsolla. **Ask Xsolla first whether they accept a shop that sells AI credits.** If they say no, skip this part.

1. In the Publisher Account, create a project only for the App Builder. Set `XSOLLA_PROJECT_ID` and, from the company settings, `XSOLLA_MERCHANT_ID`.
2. Under **Company settings → API keys**, create a key. It is shown once. Set `XSOLLA_API_KEY`.
3. Add the three extra packs by hand as virtual items. The SKU and the price in US dollars must be exactly these:

   | SKU | Credits | Price |
   |---|---:|---:|
   | `credits_starter` | 3,000 | $36 |
   | `credits_pro` | 9,500 | $108 |
   | `credits_studio` | 25,000 | $270 |

4. Create the three monthly plans ($30, $90 and $225) with our script. It needs the three settings above in `.env.local`. In the `AgentWorkspace` folder, run `node scripts/xsolla-plans.mjs`. You should see three lines that end in `created.` Running it again is safe. Do not put the plans in a product group: during an upgrade a person has two of them for a moment.
5. In the project's **Webhooks** settings, enter `https://<site>/api/xsolla-webhook` and copy the secret key into `XSOLLA_WEBHOOK_SECRET`. **The secret changes every time you change that address.**
6. Ask Xsolla's support to turn on custom parameters, and the `non_renewal_subscription` and `dispute` messages, for this project.
7. Keep `XSOLLA_SANDBOX=true` while testing. **To go live**, sign their agreement and set it to exactly `false`.

If you ever change a price, it must change in our price list and at Xsolla together. A payment with another price is not credited and waits for you in Admin.

## 5. CODEWRX Player Services: sign-in and simple leaderboards for games

Player Services sign players in to every game made here, with one Discord application that belongs to us, and keep a simple leaderboard for every game. Developers set up nothing for it. Until this part is done, a project's **Backend** panel says `Not set up on this server` for both services; everything else works.

1. **The Discord application.** At discord.com/developers, create a **team** for the company, so the application does not belong to one person's account. In that team, create an application named for the product, because players see this name when they sign in. Under **OAuth2**, add the redirect `https://<site>/players/sign-in/callback` (for the live site: `https://codewrx.ai/players/sign-in/callback`). Copy the **Client ID** and the **Client Secret**. The application needs no bot and no other setting: we ask Discord only who the player is (the `identify` scope), never for an email address.
2. **The store.** At supabase.com, in the company organisation, create a new project only for Player Services. It must be separate from the project of part 2, and from the test site's store. Under **Project Settings → API keys**, create a **secret** key. The store holds what we keep about players: Discord ID, username, display name, avatar, which games they agreed to sign in to, and their simple-leaderboard scores.
3. **Install it.** In a terminal, in the `AgentWorkspace` folder, run these two lines. The access token is a personal access token of the Supabase account that owns the store (supabase.com → **Account → Access Tokens**); the address is the store's `https://<reference>.supabase.co`.
   ```
   SUPABASE_ACCESS_TOKEN=… PLAYER_SERVICES_SUPABASE_URL=… node scripts/player-services-store.mjs setup
   SUPABASE_ACCESS_TOKEN=… PLAYER_SERVICES_SUPABASE_URL=… node scripts/player-services-store.mjs check
   ```
   `setup` prints one `ran …` line per file and ends with `Player-services store ready`. `check` prints the installed version and `acting as a player: ok`. If `check` prints anything else in place of that last line, stop and do not go live: the store cannot post scores. Run `setup` again when a new version of the server changes the kit's SQL or the Player Services file; it is safe to repeat.
4. **The settings.** Put the four values in the server settings (SSM, DEPLOY.md section 1.4), and in `.env.local` for your own computer:

   | Name | Value |
   |---|---|
   | `PLAYER_SERVICES_SUPABASE_URL` | The store's address, `https://<reference>.supabase.co` |
   | `PLAYER_SERVICES_SUPABASE_SECRET_KEY` | The secret key from step 2. It opens the whole store: server only |
   | `PLAYER_SERVICES_DISCORD_CLIENT_ID` | The Client ID from step 1 |
   | `PLAYER_SERVICES_DISCORD_CLIENT_SECRET` | The Client Secret from step 1 |

   All four or none: with any one missing, Player Services show as not set up. A fifth name, `PLAYER_SERVICES_DISCORD_URL`, is only for tests. Leave it unset.
5. **Check.** Restart the server, create a new project and open its **Backend** panel. Under **CODEWRX Player Services**, the Overview shows both rows, `Sign-in with Discord` and `Simple leaderboard`, as `Ready`. To try a sign-in, open a game that has a sign-in button in the preview and sign in with a Discord account: the first time, a CODEWRX page asks whether to share your Discord name with that game.
6. **Removing a player on request.** When a player writes to ask that we remove what we hold about them, run this with their Discord ID (digits only). It needs `PLAYER_SERVICES_SUPABASE_URL` and `PLAYER_SERVICES_SUPABASE_SECRET_KEY`:
   ```
   node --env-file=.env.local scripts/player-services-store.mjs delete-player <Discord id>
   ```
   It removes their agreements, sign-ins, scores and hidden marks for every game, then their account in the store, and prints what it removed. It does not touch a developer's own Game Backend: for a game that has one, the player asks in that game or its developer.
7. **Before going live, read Discord's developer terms.** Confirm that one application may sign players in to games made by other developers, as ours does. If Discord says no, do not set the four values on the live site: games then keep working without sign-in, and a developer with a Game Backend can use their own Discord application, under the advanced heading of the Backend panel's **Sign-in** section.

A developer's plan decides whether Player Services stay on for their games, exactly as for a Game Backend: after a plan ends there are 14 days of notice, then sign-in and simple leaderboards stop for that developer's games until they renew. A developer who never had a plan gets the same 14 days from the first time a player signs in to one of their games.

## 6. Try it

Do this on the test site, because the companies must be able to reach it. Use a test card from the company's own testing page (Stripe: `4242 4242 4242 4242`, any future date, any three digits).

1. Sign in and open **Credits and billing** (`https://<site>/settings/credits`). Choose a plan and pay. Back on the page you should see `Payment received.` and the new balance within a few seconds.
2. Buy an extra pack. Packs only appear once you have a plan.
3. Refund the pack at the company. Its credits leave the balance by themselves, and the balance may go below zero if they were already used.
4. Repeat with a second account at the other company.
5. Open **Settings → Admin** and look at **Payments**:

   | You see | It means |
   |---|---|
   | `Test mode` or `Live` | All keys are there |
   | `Not finished:` and names | Those settings are missing |
   | `Off` | No settings for this company |
   | `Last message` and a time | The company reaches us. It should be your purchase |
   | `No payment needs a check.` | Every payment was credited. Otherwise each one is listed with its reason, and you can apply or dismiss it |
   | A red sentence | Test keys on the live site, or live keys on a test site |

**Look at this page after every change of keys.** When some keys of a company are missing, its messages raise an alert. When *all* of them are missing on a live server, its messages are only logged and refused; the company sends them again later, but nobody is alerted.

## 7. Prices and how long credits last

- Packs cost 20% more per credit than a plan, so for someone who needs more each month the next plan is the better deal.
- Credits expire, so unused ones do not pile up: plan credits after 90 days, packs after 365. If the billing country is Canada or Taiwan, paid credits do not expire; in Japan they last at most 180 days. If we do not learn the country, they do not expire.
- The settings are `MAX_CREDIT_AGE_DAYS`, `MAX_PACK_CREDIT_AGE_DAYS`, `CREDIT_AGE_COUNTRY_LIMITS` and `CREDIT_EXPIRY_WARNING_DAYS`; `.env.example` explains each. A longer age, or `0` for never, also helps the credits people already hold. A shorter one counts only for credits added afterwards. A value the server cannot read stops the whole site, with the reason in its log.

## 8. Decide before going live

1. **Tax, with an accountant.** Xsolla sells in its own name and says it handles sales tax and VAT. With Stripe that is our job unless we arrange something.
2. **Refunds and expiry, with a lawyer.** Our Terms promise a refund within 14 days for credits that were not used. The Terms page says "Draft" until it is approved.
3. **Robot sign-ups.** Every new account gets `SIGNUP_GRANT_CREDITS` free credits (0 = none). Add protection before opening to everyone.
4. **Charging.** Set `BILLING_ENFORCED=true`. Without it, people can keep building with an empty balance.
