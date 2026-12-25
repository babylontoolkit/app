# DEPLOY.md — Deploying codewrx.ai to AWS

Step-by-step runbook for deploying the Babylon Toolkit Game Builder (bolt.diy fork) to AWS per spec/hosting.md: **Lightsail Container Service** for the Remix app, **S3** for the platform's own documents, **SSM Parameter Store** for secrets. Shared games are not here: they live on **codewrx.games**, a hosting service of its own in a separate AWS account (§1.3, `infra/codewrx-games/README.md`). Written for staging first; prod is the same steps with different names. Commands use AWS CLI v2 (`aws configure` with an admin profile for one-time setup; CI uses a scoped IAM user).

> Verify current AWS pricing/limits before committing budgets — numbers here are ballpark. Region examples use `us-west-2`; pick the region closest to your users and keep everything in it.

---

## 0. Prerequisites

> **Local development needs NONE of this.** Per SPEC §1.3 principle 0 (build-first), the app runs with `S3_*`/`STRIPE_*`/`ANTHROPIC_API_KEY` unset — storage falls back to a local-filesystem adapter and unconfigured features show clear "not configured" states. Dev secrets, when you do use them, go in **`.env.local`** (gitignored — verify!) pointing at **separate dev buckets**. This runbook is for staging/prod.


- [ ] AWS account access (existing account), AWS CLI v2 installed and configured
- [ ] Docker installed locally (for first manual build) — CI does it thereafter
- [ ] The fork builds locally: `pnpm install && pnpm run build`
- [ ] Supabase project created per env, called Platform Services: one project for accounts, payments and CODEWRX Player Services (SPEC Appendix A.3) — you'll need URL + keys
- [ ] Payment and email accounts: Stripe and/or Xsolla (test for staging, live for prod) and Resend — step by step in **ACCOUNTS-AND-PAYMENTS-SETUP.md**
- [ ] Domain DNS access for codewrx.ai, and for codewrx.games (Porkbun) if sharing is to be on
- [ ] For sharing: the codewrx.games service in its own AWS account (§1.3). A SECOND registrable domain for shared games (SPEC §5 isolation — a different domain entirely, not a subdomain); staging needs one of its own

---

## 0b. What production stores (changed 2026-12-12)

Projects and chats are **files on the user's computer** (`<their folder>/<project>/`). The server holds no project files, names, chats or uploads, and there is nothing on our side to restore them from. Support must never promise a recovery.

**Postgres (Supabase)**

| What | Tables |
|---|---|
| Accounts, credits, usage per AI request (model, tokens, cost, time; no text) | `auth.users`, `profiles`, `credit_ledger`, `credit_batches`, `generations`, entitlements |
| Orders, plans, payments and refunds at Stripe or Xsolla (no card data), and the queue of credit emails | `payment_orders`, `payment_subscriptions`, `payments`, `payment_reversals`, `outgoing_emails` |
| One small record per project and per chat: ids, platform, origin, first-build step numbers, billing. No names, files, messages or repository | `projects`, `chats` |
| Shared games: title, description, optional public repository address, Gallery state (Private is `none`), size, dates; and the reports about them | `published_games`, `play_reports` |
| GitHub / GitLab access tokens, encrypted with `GIT_TOKEN_ENCRYPTION_KEY` | `git_tokens` |
| Desktop agent: paired computers and the list of jobs. A job's output is emptied once the chat has it | `bridge_devices`, `bridge_pairings`, `bridge_jobs` |

**Object storage (one private bucket, `S3_BUCKET`). It holds no game:** the playable build of each shared game is in the codewrx.games bucket, in its own AWS account, under `builds/<shareId>/` (§1.3).

| Prefix | What | User content? |
|---|---|---|
| `media/tasks/<projectId>/` | One record per image, video or audio render. It holds the prompt until the browser confirms the file is saved | Yes, until delivered |
| `prompt/`, `skills/`, `templates/`, `sandbox/`, `pricing/` | The platform's own documents, starters and price lists | No |

An undelivered prompt or job output older than 30 days is emptied the next time the user works on that project, and when the project is deleted.

**What changed in the settings**

- `S3_SNAPSHOTS_BUCKET` and `S3_PLAY_BUCKET` are not read by the app. Use `S3_BUCKET` and `S3_REGION`. `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` fall back to the `AWS_*` pair.
- `WORKING_COPY_MAX_MB`, `REMIX_SEED_MAX_MB` and `PUBLISH_BODY_MAX_MB` are gone. Remove them. The publish limit comes from `BUILD_MAX_MB` (150) alone; `GIT_CLONE_MAX_MB` (256) also limits a repository that is checked for remixing.
- `GITHUB_API_KEY` is also used to read **public** repositories for remixing, for its higher rate limit. A private repository read with it is refused, so the private starters are never handed out.
- **Sharing (2026-12-14):** `ENABLE_PROJECT_SHARING` is new and on by default (only `false` or `0` turns it off). Games now live in the codewrx.games account, reached only through the five new `GAMES_*` settings (§1.3); `S3_BUCKET` no longer holds `builds/`. Nothing is deployed yet, so there are no games to move.
- `SERVER_LOG_FILE`: leave it unset in production. The container's own output is the log.
- Apply every file in `supabase/migrations/` in order. `0034_published_games.sql` moves the games that are already online to their own table and keeps their links. `0035_projects_hold_no_content.sql` then deletes the old project and chat content for good, and nothing can bring it back. Apply it together with the new build, because neither works without the other. It stops before changing anything if a shared game has no record of its own.
- `0036_credit_batches.sql` (credits that expire) and `0037_payment_records.sql` (orders, plans, payments) must be applied **before** the new server runs: it cannot read a balance without them. Credits that people already hold keep no end date.
- Web searches made by an older build left their words in the notes of `credit_ledger`. That table cannot be edited (by trigger), so those rows stay. New rows hold the amount and the reason only.

**An environment that ran an older build** still has objects nothing reads: `working/`, `messages/`, `seeds/` and `assets/`. Delete them after the new build is live. Nothing is deployed yet, so a first deploy has nothing to clean.

---

## 1. One-time AWS foundation

### 1.1 IAM

Create two identities (Console → IAM):

1. **`btk-ci-deploy` (user, programmatic):** policy allowing Lightsail container push/deploy (`lightsail:PushContainerImage`, `lightsail:CreateContainerServiceDeployment`, `lightsail:GetContainerServices`, `lightsail:GetContainerImages`) — access key goes into GitHub Actions secrets.
2. **`btk-app-runtime` (user or role, programmatic):** least-privilege policy — `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, `s3:ListBucket` on ONLY the bucket below, plus `ssm:GetParameter`/`GetParameters` on the `/btk/*` parameter path if reading SSM at boot. Its keys become the app's env credentials.

Never use account-root keys anywhere.

### 1.2 S3 bucket (one per env)

```bash
aws s3api create-bucket --bucket btk-storage-staging --region us-west-2 \
  --create-bucket-configuration LocationConstraint=us-west-2

# Block ALL public access. Only the app reads this bucket. It holds no game: shared games are on codewrx.games (§1.3).
aws s3api put-public-access-block --bucket btk-storage-staging \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

No lifecycle policy: the bucket holds the platform's documents, starters and media in transit, and nothing in it should expire on a timer. The name is free; nothing in the app depends on it.

### 1.3 Shared games: the codewrx.games service (its own AWS account)

Shared games are served by **codewrx.games**, a hosting service of its own, the way Netlify and Vercel are: a private S3 bucket and a CloudFront distribution for `*.codewrx.games` in **their own AWS account**, with their own bill. The App Builder only sends a finished build there once per Share; no player ever reaches the App Builder, and the App Builder serves no game file (a `*.codewrx.games` request that reaches it gets 404; `codewrx.ai/app/<shareId>` redirects to the game's own address).

1. **Create the service by following `infra/codewrx-games/README.md`.** It makes the account, creates `infra/codewrx-games/template.yaml` in `us-east-1`, adds the certificate's CNAME and the `*` CNAME at Porkbun (the bare domain and `www` stay with the marketing site), uploads `not-found.html`, makes the publisher's key, and chooses the CloudFront price plan. Staging is the same file run again with a domain of its own. **Never use a codewrx.ai subdomain** — cookie isolation is the whole point.
2. **Give the App Builder its settings** (§1.4): `SHARE_DOMAIN` and the five `GAMES_*` settings — `GAMES_S3_BUCKET`, `GAMES_S3_REGION`, `GAMES_S3_ACCESS_KEY_ID`, `GAMES_S3_SECRET_ACCESS_KEY`, `GAMES_CLOUDFRONT_DISTRIBUTION_ID`. They never fall back to `S3_BUCKET` or the `AWS_*` keys.
3. **A live server offers Share once all five `GAMES_*` settings are there.** Sharing is on by default (`ENABLE_PROJECT_SHARING`; only `false` or `0` hides Share). With none of the five, the server goes live with Deploy only and `/healthz` says *codewrx.games is not set up*. With some but not all of them, it does not start, and its log names what is missing.

### 1.4 SSM Parameter Store (secrets, per env)

```bash
aws ssm put-parameter --name /btk/staging/ANTHROPIC_API_KEY --type SecureString --value 'sk-ant-...'
aws ssm put-parameter --name /btk/staging/SUPABASE_URL --type String --value 'https://xxxx.supabase.co'
aws ssm put-parameter --name /btk/staging/SUPABASE_ANON_KEY --type SecureString --value '...'
aws ssm put-parameter --name /btk/staging/SUPABASE_SERVICE_ROLE_KEY --type SecureString --value '...'
aws ssm put-parameter --name /btk/staging/STRIPE_SECRET_KEY --type SecureString --value 'sk_test_...'
aws ssm put-parameter --name /btk/staging/STRIPE_WEBHOOK_SECRET --type SecureString --value 'whsec_...'
# Xsolla is optional. It is off until all four keys are set; Settings → Admin → Payments names the missing ones.
aws ssm put-parameter --name /btk/staging/XSOLLA_MERCHANT_ID --type String --value '...'
aws ssm put-parameter --name /btk/staging/XSOLLA_PROJECT_ID --type String --value '...'
aws ssm put-parameter --name /btk/staging/XSOLLA_API_KEY --type SecureString --value '...'
aws ssm put-parameter --name /btk/staging/XSOLLA_WEBHOOK_SECRET --type SecureString --value '...'
aws ssm put-parameter --name /btk/staging/XSOLLA_SANDBOX --type String --value 'true'   # exactly 'false' takes real money
# The email before credits expire, and how long credits last. All but the key have these values by default.
aws ssm put-parameter --name /btk/staging/RESEND_API_KEY --type SecureString --value '...'
aws ssm put-parameter --name /btk/staging/EMAIL_FROM --type String --value 'codewrx.ai <credits@codewrx.ai>'
aws ssm put-parameter --name /btk/staging/EMAIL_DAILY_LIMIT --type String --value '80'
aws ssm put-parameter --name /btk/staging/MAX_CREDIT_AGE_DAYS --type String --value '90'
aws ssm put-parameter --name /btk/staging/MAX_PACK_CREDIT_AGE_DAYS --type String --value '365'
aws ssm put-parameter --name /btk/staging/CREDIT_AGE_COUNTRY_LIMITS --type String --value 'CA:0,TW:0,JP:180'
aws ssm put-parameter --name /btk/staging/CREDIT_EXPIRY_WARNING_DAYS --type String --value '14'
aws ssm put-parameter --name /btk/staging/LICENSE_SERVICE_URL --type String --value 'https://...'
aws ssm put-parameter --name /btk/staging/LICENSE_SERVICE_SECRET --type SecureString --value '...'
aws ssm put-parameter --name /btk/staging/SESSION_SECRET --type SecureString --value "$(openssl rand -hex 32)"
aws ssm put-parameter --name /btk/staging/GITHUB_WEBHOOK_SECRET --type SecureString --value "$(openssl rand -hex 32)"
# Server-only: read-only "Contents" access to the four private starter repos (codewrxai/*Template), and the
# rate limit for reading public repos that people remix.
# Encrypts every stored GitHub / GitLab token. Losing or changing it disconnects every user's account.
aws ssm put-parameter --name /btk/staging/GIT_TOKEN_ENCRYPTION_KEY --type SecureString --value "$(openssl rand -hex 32)"
aws ssm put-parameter --name /btk/staging/GITHUB_API_KEY --type SecureString --value "<github token>"
aws ssm put-parameter --name /btk/staging/S3_BUCKET --type String --value 'btk-storage-staging'
aws ssm put-parameter --name /btk/staging/S3_REGION --type String --value 'us-west-2'
aws ssm put-parameter --name /btk/staging/APP_URL --type String --value 'https://staging.codewrx.ai'
aws ssm put-parameter --name /btk/staging/SHARE_DOMAIN --type String --value '<sharedomain>'   # a staging-only domain, NOT codewrx.games — its * record points at the staging copy of the codewrx.games service
# Sharing (§1.3): the codewrx.games service's five settings. All five or none; none = Deploy only.
aws ssm put-parameter --name /btk/staging/GAMES_S3_BUCKET --type String --value '<BucketName output>'
aws ssm put-parameter --name /btk/staging/GAMES_S3_REGION --type String --value 'us-east-1'
aws ssm put-parameter --name /btk/staging/GAMES_S3_ACCESS_KEY_ID --type SecureString --value '<publisher key id>'
aws ssm put-parameter --name /btk/staging/GAMES_S3_SECRET_ACCESS_KEY --type SecureString --value '<publisher secret>'
aws ssm put-parameter --name /btk/staging/GAMES_CLOUDFRONT_DISTRIBUTION_ID --type String --value '<DistributionId output>'
# Optional: Share is on by default. 'false' hides it; games already shared stay online.
# aws ssm put-parameter --name /btk/staging/ENABLE_PROJECT_SHARING --type String --value 'false'

# Sandbox provider (CodeSandbox). The KEY is a platform secret — server-only, never VITE_-prefixed.
aws ssm put-parameter --name /btk/staging/CODESANDBOX_API_KEY --type SecureString --value 'csb_...'

# Game Backends. The pass key signs the passes a game's backend checks (generate with
# `node scripts/game-backend-pass-key.mjs generate`). The cookie key encrypts each developer's own Supabase
# access in their browser session; changing it only makes developers connect Supabase again.
aws ssm put-parameter --name /btk/staging/GAME_BACKEND_PASS_PRIVATE_KEY --type SecureString --value '<PEM private key>'
aws ssm put-parameter --name /btk/staging/GAME_BACKEND_ACCESS_COOKIE_KEY --type SecureString --value "$(openssl rand -base64 32)"
# Optional: "Connect with Supabase" (OAuth). Unset = developers paste a Supabase personal access token instead.
aws ssm put-parameter --name /btk/staging/SUPABASE_OAUTH_CLIENT_ID --type SecureString --value '<OAuth app client id>'
aws ssm put-parameter --name /btk/staging/SUPABASE_OAUTH_CLIENT_SECRET --type SecureString --value '<OAuth app client secret>'
# CODEWRX Player Services: sign-in and simple leaderboards for every game. Optional: unset = Player Services show
# as not set up. Both or none. Their data is in Platform Services, so they also use SUPABASE_URL and
# SUPABASE_SERVICE_ROLE_KEY above. Step by step in ACCOUNTS-AND-PAYMENTS-SETUP.md, part 5.
aws ssm put-parameter --name /btk/staging/PLAYER_SERVICES_DISCORD_CLIENT_ID --type SecureString --value '<CODEWRX Discord application client id>'
aws ssm put-parameter --name /btk/staging/PLAYER_SERVICES_DISCORD_CLIENT_SECRET --type SecureString --value '<its client secret>'
# Optional, tests only: PLAYER_SERVICES_DISCORD_URL replaces https://discord.com with a stand-in. Never set it on a deployed server.
```

**A site set up before 2026-12-24** may still hold the address and the key of the old, separate player-services project.
Nothing reads them any more. Take their two lines out of the deployment JSON and delete them:

```bash
aws ssm delete-parameter --name /btk/staging/PLAYER_SERVICES_SUPABASE_URL
aws ssm delete-parameter --name /btk/staging/PLAYER_SERVICES_SUPABASE_SECRET_KEY
```

**The Supabase OAuth app** (only for "Connect with Supabase"; one per env). Register it in the Supabase dashboard
under your organisation's **OAuth Apps** with the callback URL `<APP_URL>/api/game-backend/supabase/callback`
(staging: `https://staging.codewrx.ai/api/game-backend/supabase/callback`) and these scopes, as the dashboard
names them: **Projects** Read · **Organizations** Read · **Database** Write · **Auth** Read and Write ·
**Edge Functions** Read and Write · **Secrets** Read and Write (Supabase files a project's API keys under
Secrets) · **Rest** Read and Write. Supabase asks for the scopes on its approval page itself; the App Builder
sends none.

#### CodeSandbox tunables (`CODESANDBOX_*`)

All optional — each falls back to the default below, and a nonsensical override is IGNORED rather than
obeyed (`app/lib/.server/sandbox/config.ts`). Every one of them costs money in one direction or the
other, which is why they are config and not constants.

| Variable | Default | What it decides |
|---|---|---|
| `CODESANDBOX_API_KEY` | — | **Required to serve the CodeSandbox provider.** Absent = "not configured": the app runs, the workbench reports it, nothing crashes. Mint at https://codesandbox.io/t/api with all five scopes. |
| `CODESANDBOX_TEMPLATE` | `btk@starter` | The alias each new project forks. ⚠️ **A pin promoted in Settings → Admin → Sandbox template OUTRANKS this** (plan T14) — set it while a pin exists and it is silently ignored. |
| `CODESANDBOX_VM_TIER` | `Nano` | VM size per project (raised from Pico 2026-07-28: `vite build` peaked at 1,958MB of Pico's 2,053MB). **It also sets the billing rate** — `vmUsdPerHourForTier` derives $/hr from this, so raising it is a margin decision, not just a capacity one (Nano $0.149/hr clears every pack and plan at 2.41× worst case; **Micro would put the Pro and Studio plans under the floor**). An unknown name is handled deliberately differently by the two subsystems: the sandbox PROVISIONS Pico (cheapest — the failure that matters is "silently ran everyone on XLarge") while billing PRICES it at the dearest measured tier (the failure that matters there is under-stating cost, which is invisible). Both are the conservative direction for their own side. |
| `CODESANDBOX_HIBERNATION_SECONDS` | `300` | Idle seconds before the VM sleeps. **The main cost lever.** Must be 1–86400; anything else falls back, because obeying `0` would bill all night. |
| `CODESANDBOX_HOST_TOKEN_MINUTES` | `60` | Preview-token life. Capped at 24h: the token is a bearer credential riding in an iframe URL, and expiry is its only mitigation — an operator typo (`60000`) would otherwise mint ~41-day tokens silently. |
| `CODESANDBOX_MAX_CREATES_PER_HOUR` | `20` | Forks one account may start per hour. Bounds a platform-wide provider budget against one runaway loop. |
| `CODESANDBOX_MAX_RUNNING_VMS` | `2` | Concurrently RUNNING sandboxes per account. Never refuses a session — it hibernates the least-recently-touched one to make room. |

`SANDBOX_VM_USD_PER_HOUR` and `SANDBOX_EST_VM_HOURS_PER_KCREDIT` are billing inputs, not provider
config — see `spec/billing.md`. They are asserted against the pack/plan margin floor at test time and
are not read at runtime.

(Lightsail deployments take env vars directly; simplest launch path is injecting these values into the deployment config from CI via `aws ssm get-parameters`. Reading SSM at boot from the app is the later refinement.)

> 🔴 **A variable in the container env only reaches the app if it is NAMED in `worker-configuration.d.ts`.**
> The image starts with `pnpm run dockerstart` → `bindings.sh` → `wrangler pages dev`, and the app runs
> under **workerd, where `process.env` is empty**. `bindings.sh` greps that file for names and forwards
> only those it finds set, as `--binding NAME=value`. MEASURED (2026-07-28): before this was fixed the
> file listed only upstream's provider keys, so a production container would have booted with **no
> Supabase, no Stripe, no S3, no KIE key and no CodeSandbox key** — and because every one of those
> degrades to "not configured" rather than crashing, it would have served happily while being unable to
> bill, authenticate, or open a sandbox.
>
> **Adding an `env(context, 'NEW_VAR')` read means adding the name to `worker-configuration.d.ts`.**
> Listing an unset name costs nothing; omitting a set one is a silent outage.

> 🔴 **Billing under workerd needs `enable_request_signal` and `waitUntil` (2026-10-03).** workerd
> cancels a request's work when the client disconnects unless it was registered with `waitUntil` —
> measured: a settlement `finally` and every fire-and-forget tail stopped with the request, so a closed
> tab billed nothing. Every settlement, refund, tail and the billing sweep go through `keepAlive`
> (`context.cloudflare.ctx.waitUntil`, which Remix's Pages handler provides — no entry change needed),
> and `wrangler.toml`'s `compatibility_flags` carries **`enable_request_signal`** (already set): without
> it `request.signal` never fires, so a kept-alive turn would run a closed tab's whole turn to the end.
> Do not remove either. See `spec/billing.md` §"No unbilled usage".

---

## 2. Lightsail Container Service

### 2.1 Create the service (once per env)

```bash
aws lightsail create-container-service \
  --service-name btk-builder-staging \
  --power micro --scale 1 --region us-west-2
# powers: nano($) → micro → small → medium...; start micro (~$10/mo), bump power before adding nodes
aws lightsail get-container-services --service-name btk-builder-staging   # wait for READY
```

### 2.2 Build & push the image (first time manually; CI thereafter)

> 🔴 **NODEPOD IS THE DEFAULT; WEBCONTAINER IS A LICENSED BUILD PROFILE; CODESANDBOX IS DISABLED IN CODE.**
> `ENABLED_SANDBOX_PROVIDERS` in `app/lib/common/sandbox-runtime.ts` lists `['nodepod', 'webcontainer']`
> (WebContainer enabled 2026-12-11, owner decision). `VITE_SANDBOX_PROVIDER=codesandbox` — build arg,
> container env, SSM, anywhere — is **refused and logged**, not honoured: CodeSandbox bills per VM-hour
> and must not be reachable by a config mistake. Enabling it for debugging is a code edit plus the test
> that pins the list, i.e. a reviewed change and a new image — never an operational action.
>
> 🔴 **`VITE_SANDBOX_PROVIDER` is a BUILD ARG, not an environment variable.** Vite inlines
> `import.meta.env.VITE_SANDBOX_PROVIDER` into the client bundle and `WORK_DIR` is derived from it, so
> which sandbox runtime a deploy uses is baked into the JavaScript the browser downloads. **Setting it on
> a running container does nothing** except make the server disagree with its own bundle.
>
> **Rollback is "deploy the previous image", never an env flip.** Unset or misspelled builds Nodepod,
> which is the safe direction — it needs no credential and no VM, so a typo cannot start spending.

```bash
# The default production build (Nodepod). The arg is optional and only documents intent:
docker build -t btk-builder .

# The licensed WebContainer build profile (see "WebContainer build profile" below):
#   docker build --build-arg VITE_SANDBOX_PROVIDER=webcontainer \
#     --build-arg VITE_WEBCONTAINER_CLIENT_ID=<StackBlitz client id> -t btk-builder .

aws lightsail push-container-image \
  --service-name btk-builder-staging \
  --label app --image btk-builder
# Note the returned image ref, e.g. ":btk-builder-staging.app.7"
```

> ⚠️ **Omitting the arg is only reliable INSIDE Docker.** `.dockerignore` excludes `*.local`, so the image
> build sees no `.env.local` and the build arg is the single source of truth. A build on a developer's
> machine does NOT have that guarantee — Vite loads `.env.local`, so `pnpm build` there silently inherits
> whatever `VITE_SANDBOX_PROVIDER` that file sets (MEASURED while writing this: a "control" build with no
> arg produced a CodeSandbox bundle). To force a value locally, pass it explicitly:
> `VITE_SANDBOX_PROVIDER=webcontainer pnpm build` — a process env var wins over `.env.local`.
>
> **How to tell which one you built** (MEASURED): look for the provider CHUNK, not for a path string.
> A WebContainer build emits `build/client/assets/webcontainer-provider-*.js`; a CodeSandbox build does
> not emit it at all (the flag folds to a constant and Rollup drops the branch), which is also what makes
> "no WebContainer WASM is ever fetched" true by absence rather than merely at runtime.
>
> ⚠️ Do NOT grep for `/home/project` to tell them apart — it appears in BOTH bundles (`SANDBOX_ROOTS`
> lists every root a file map may carry, plus two literals in `Chat.client`). The path strings are not
> discriminating; the chunk is.

#### WebContainer build profile

A WebContainer image is the same image with two build args; nothing else in the deploy changes.

| What | Value |
|---|---|
| Build arg | `VITE_SANDBOX_PROVIDER=webcontainer` (Nodepod stays the default when it is unset) |
| Licence | `VITE_WEBCONTAINER_CLIENT_ID=<client id>` and, optionally, `VITE_WEBCONTAINER_SCOPE` — from StackBlitz's API console. Public by design (it rides in the headless iframe URL). With it set the app runs `auth.init` once before `WebContainer.boot`; a refused licence shows the named boot failure `licence-rejected`. Unset = an unauthenticated boot, for local development only. |
| StackBlitz "Allowed sites" | Add every origin that serves the App Builder (e.g. `https://app.<domain>`), or `auth.init` is refused. |
| Isolation headers | `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp` on every document — already sent by `entry.server.tsx` from the runtime trait (`needsCrossOriginIsolation`), nothing to configure. A proxy or CDN that strips them breaks the boot, and the boot screen says so (`not-isolated`). |
| Verify | `GET /api/health` → `"sandbox": { "provider": "webcontainer" }`. |
| Rollback | Deploy the previous image (the runtime is a property of the image, never an env flip). |

> ⚠️ **`@webcontainer/api` stays pinned at bolt.diy's `1.6.1-internal.1`, not the published `1.6.4`**
> (D7 fallback, MEASURED 2026-12-11). 1.6.4 boots, but it has no `container.internal`, and the provider
> uses `internal.watchPaths` (the workbench's file watcher) and `internal.textSearch` (project search):
> on 1.6.4 the files store throws `Cannot read properties of undefined (reading 'watchPaths')` and the
> file tree never fills. Moving to a published version needs those two rebuilt on public APIs first
> (`fs.watch`, a walk-and-grep search).

### 2.3 Deploy

Create `deployment-staging.json` (CI renders this template with SSM values):

```json
{
  "containers": {
    "app": {
      "image": ":btk-builder-staging.app.7",
      "ports": { "5173": "HTTP" },
      "environment": {
        "NODE_ENV": "production",
        "APP_URL": "https://staging.codewrx.ai",
        "SHARE_DOMAIN": "<sharedomain>",
        "GAMES_S3_BUCKET": "<from SSM>",
        "GAMES_S3_REGION": "us-east-1",
        "GAMES_S3_ACCESS_KEY_ID": "<from SSM>",
        "GAMES_S3_SECRET_ACCESS_KEY": "<from SSM>",
        "GAMES_CLOUDFRONT_DISTRIBUTION_ID": "<from SSM>",
        "ANTHROPIC_API_KEY": "<from SSM>",
        "LLM_MODEL": "claude-sonnet-5-6",
        "PREMIUM_MODEL": "claude-opus-5-6",
        "PREMIUM_MINIMUM_CREDITS": "2500",
        "PLATINUM_MODEL": "claude-fable-5-2",
        "PLATINUM_MINIMUM_CREDITS": "2500",
        "ENHANCE_PROMPT_MODEL": "claude-sonnet-5-6",
        "SUPABASE_URL": "<from SSM>",
        "SUPABASE_ANON_KEY": "<from SSM>",
        "SUPABASE_SERVICE_ROLE_KEY": "<from SSM>",
        "STRIPE_SECRET_KEY": "<from SSM>",
        "STRIPE_WEBHOOK_SECRET": "<from SSM>",
        "XSOLLA_MERCHANT_ID": "<from SSM>",
        "XSOLLA_PROJECT_ID": "<from SSM>",
        "XSOLLA_API_KEY": "<from SSM>",
        "XSOLLA_WEBHOOK_SECRET": "<from SSM>",
        "XSOLLA_SANDBOX": "true",
        "RESEND_API_KEY": "<from SSM>",
        "EMAIL_FROM": "<from SSM>",
        "EMAIL_DAILY_LIMIT": "80",
        "MAX_CREDIT_AGE_DAYS": "90",
        "MAX_PACK_CREDIT_AGE_DAYS": "365",
        "CREDIT_AGE_COUNTRY_LIMITS": "CA:0,TW:0,JP:180",
        "CREDIT_EXPIRY_WARNING_DAYS": "14",
        "LICENSE_SERVICE_URL": "<from SSM>",
        "LICENSE_SERVICE_SECRET": "<from SSM>",
        "SESSION_SECRET": "<from SSM>",
        "GITHUB_WEBHOOK_SECRET": "<from SSM>",
        "GITHUB_API_KEY": "<from SSM>",
        "AWS_ACCESS_KEY_ID": "<btk-app-runtime key>",
        "AWS_SECRET_ACCESS_KEY": "<btk-app-runtime secret>",
        "AWS_REGION": "us-west-2",
        "S3_BUCKET": "btk-storage-staging",
        "S3_REGION": "us-west-2",
        "GIT_TOKEN_ENCRYPTION_KEY": "<from SSM>",
        "BILLING_ENFORCED": "false",
        "CODESANDBOX_API_KEY": "<from SSM>",
        "GAME_BACKEND_PASS_PRIVATE_KEY": "<from SSM>",
        "GAME_BACKEND_ACCESS_COOKIE_KEY": "<from SSM>",
        "SUPABASE_OAUTH_CLIENT_ID": "<from SSM>",
        "SUPABASE_OAUTH_CLIENT_SECRET": "<from SSM>",
        "PLAYER_SERVICES_DISCORD_CLIENT_ID": "<from SSM>",
        "PLAYER_SERVICES_DISCORD_CLIENT_SECRET": "<from SSM>"
      }
    }
  },
  "publicEndpoint": {
    "containerName": "app",
    "containerPort": 5173,
    "healthCheck": { "path": "/healthz", "successCodes": "200", "intervalSeconds": 10, "timeoutSeconds": 5 }
  }
}
```

#### Changing models on a live deployment

No code change and no new image. Either:

- **Admin (simplest, no restart):** Settings → Admin → AI models. Pick the model for Standard, Premium, Platinum or
  the prompt enhancer and press Save models. The list comes from Anthropic, so new models appear by themselves. The
  next message uses the new model. A model picked here wins over its variable until it is set back to "Server
  setting".
- **Environment:** change `LLM_MODEL`, `PREMIUM_MODEL`, `PLATINUM_MODEL` or `ENHANCE_PROMPT_MODEL` in the
  deployment JSON and run the deployment command below again with the same `image`. Container variables are read
  at start, so this is required.

A new model is billed at the price of its family's closest version until its own price is entered with "Change
price" in the same section. Only the first model of a new family must be priced before it can be used. Models picked
in Admin are kept in `S3_BUCKET`, so they survive a deployment.

The two `PLAYER_SERVICES_*` values are optional: unset = Player Services show as not set up, and nothing else
changes. Leave the two lines out until Player Services are installed in Platform Services and the Discord application
exists. `PLAYER_SERVICES_DISCORD_URL` is for tests and is never part of a deployment.

```bash
aws lightsail create-container-service-deployment \
  --service-name btk-builder-staging \
  --cli-input-json file://deployment-staging.json
aws lightsail get-container-services --service-name btk-builder-staging   # wait ACTIVE
```

The service gets a URL like `https://btk-builder-staging.xxxx.us-west-2.cs.amazonlightsail.com` — verify `/healthz` there before touching DNS.

> **`/healthz` reports CONFIG PRESENCE ONLY — it never makes a live network call, and that is a
> contract, not an omission** (`app/lib/.server/monitoring/health.ts`). An earlier draft of this line
> asked it to check "DB reachable, S3 credentials valid"; that is exactly the probe the endpoint refuses
> to be, because Lightsail polls it every 10s and a Supabase blip would then cycle containers and start a
> retry storm. Liveness is always `healthy`; each dependency is `ok` (configured) or `degraded` (not),
> and `ready` is true only when every dependency THIS BUILD needs is wired — which is what §9a's
> credential pass keys on. Reachability lives in the rate windows (`sandbox-rates.ts`,
> `failure-rate.ts`), where a sustained failure is an alert instead of a restart.
> `dependencies.payments` is `ok` when at least one of Stripe and Xsolla has all its keys (it replaced `stripe`).

> **Two mistakes stop the server on purpose.** It refuses every request, the health check included, so such a
> deployment never becomes ACTIVE: a credit age setting it cannot read (the message names the setting and what
> it accepts), and `PAYMENTS_STAND_IN_URL` in production, which belongs to the tests. The message is in the
> container's log.

### 2.4 Custom domain + TLS

```bash
aws lightsail create-certificate \
  --certificate-name btk-staging-cert \
  --domain-name staging.codewrx.ai --region us-west-2
aws lightsail get-certificates --certificate-name btk-staging-cert
# → add the returned CNAME validation record at your DNS host; wait for ISSUED
aws lightsail update-container-service \
  --service-name btk-builder-staging \
  --public-domain-names '{"btk-staging-cert":["staging.codewrx.ai"]}'
```

DNS: CNAME `staging.codewrx.ai` → the Lightsail service hostname. (Prod: same certificate steps with `codewrx.ai` / `btk-prod-cert`, but `codewrx.ai` is a bare domain and a bare domain cannot have a CNAME. Use a DNS host with alias records at the bare domain, such as a Lightsail DNS zone or Route 53.)

**Defaults:** a production server with no `APP_URL` uses `https://codewrx.ai`, and with no `SHARE_DOMAIN` uses `codewrx.games`. **Staging must set both**, or its links point at production.

**Verify the sandbox runtime after DNS:** load the app on the real domain and confirm a project boots.

- **WebContainer images** need cross-origin isolation headers (COOP/COEP) — bolt.diy's server config sets
  them; if a proxy/CDN is ever placed in front, confirm it passes them through untouched.
- **CodeSandbox images do NOT** — the VM is remote, so the app drops COEP entirely (`entry.server.tsx`
  branches on the same build-time flag). Confirm the build is the one you think it is: DevTools →
  Network should show **no `.wasm` fetch for the WebContainer runtime**, and `GET /healthz` should list
  `codesandbox` in `dependencies`. That key is present ONLY on a CodeSandbox build, so its absence is the
  fastest way to catch an image built without the build arg (plan T13).

---

## 3. Webhooks & external registrations (per env)

- [ ] **Stripe:** add `https://staging.codewrx.ai/api/stripe-webhook` (test mode for staging; NOT `/api/stripe/webhook`) with the events listed in **ACCOUNTS-AND-PAYMENTS-SETUP.md** → copy signing secret into SSM → redeploy.
- [ ] **Xsolla** (if used): webhook address `https://staging.codewrx.ai/api/xsolla-webhook` → copy its secret key into SSM → redeploy. The secret changes whenever that address changes.
- [ ] After changing payment keys, look at **Settings → Admin → Payments**: with ALL keys of a company missing its messages are only logged and answered 500, with no alert. Partly set keys do alert.
- [ ] **Supabase Auth:** set Site URL + redirect URLs to the env domain (and OAuth providers' consoles: Google/GitHub redirect URIs).
- [ ] **Closed beta (invite list):** keep **"Confirm email" ON** in Platform Services, the platform's Supabase project (Authentication → Providers → Email) — the invite list trusts the email address, and only a confirmed address proves the person owns it. Set `WHITELIST_EMAILS` (SSM) to the owner's email, comma separated, so the first account can be created while the door is closed; those entries are always allowed. `WHITELIST_ENABLED` is only the switch's starting position: unset or `false` = off, any other value = on (`.env.example` ships `true`), and once **Settings → Admin → Closed beta** saves, the panel wins over it. The saved list is one object, `access/whitelist.json`, in the env's object store — no migration. Admins are always allowed. If the list cannot be read, non-admins are refused with a "try again" message; it never opens by accident.
- [ ] **CODEWRX Player Services** (optional; unset = Player Services show as not set up): in the CODEWRX Discord application, under OAuth2, add the redirect `https://staging.codewrx.ai/players/sign-in/callback` (prod: `https://codewrx.ai/players/sign-in/callback`). After `supabase db push --remote`, install them in Platform Services with `node scripts/player-services-store.mjs setup`, then run `check`, which must print `acting as a player: ok` and `players are apart from accounts: ok`. Put `PLAYER_SERVICES_DISCORD_CLIENT_ID` and `PLAYER_SERVICES_DISCORD_CLIENT_SECRET` into SSM → redeploy. `PLAYER_SERVICES_DISCORD_URL` stays unset. A new project's Backend panel then shows both Player Services rows as `Ready`. Step by step in **ACCOUNTS-AND-PAYMENTS-SETUP.md**, part 5.
- [ ] **GitHub doc-sync webhook (Phase 3):** on `codewrxai/agent` and `/skills` repos → `https://.../api/admin/webhooks/github`, secret from SSM, push events only.
- [x] **CodeSandbox commercial terms — CONFIRMED by owner 2026-07-29.** VM credits are pre-purchased
      and the plan covers embedding VM previews and reselling that VM time to users. (Original gate:
      the same `spec/licensing.md` StackBlitz reasoning — the runtime is somebody else's product and
      the builder stops without it.) The measured **3,600 requests/hour** API limit stands as the
      capacity number to watch (`spec/sandbox-codesandbox.md` — it bites before concurrency; live
      creation traffic measured ~1% of it).
- [ ] **Promote the sandbox template** (Settings → Admin → Sandbox template) once per environment. A
      fresh deploy forks whatever `btk@starter` points at today; promoting pins it, and until someone
      does, a `csb build --alias` by anyone reaches every new project with no review step (plan T14).

---

## 4. CI/CD (GitHub Actions)

Repo secrets: `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` (the `btk-ci-deploy` user), `AWS_REGION`.

Pipeline (`.github/workflows/deploy.yml`, sketch):
1. PR → `pnpm typecheck && pnpm test && pnpm build` (+ the brand grep-gate, SPEC §2.5)
2. Merge to `main` → docker build → `aws lightsail push-container-image` (staging) → render deployment JSON (env values via `aws ssm get-parameters --with-decryption`) → `create-container-service-deployment` → poll until ACTIVE → curl `/healthz`
3. Tagged release `v*` → same against `btk-builder` (prod)

Deploy behavior note: Lightsail replaces containers on deploy → in-flight generations abort → client shows retry; ledger auto-refund covers billing (spec/billing.md). Deploy during low traffic.

---

## 4b. Seed the prompt + skills (ONCE per environment — nothing generates until you do)

🔴 **A brand-new environment has no prompt version, and every generation fails until one exists.** There
is no boot-time doc-sync by design (SPEC §4.3: generation must have zero GitHub dependency at request
time), so the first build is something a human triggers. Until then `proxy.ts` throws
`NotConfiguredError('The system prompt')` on every request — a container that is otherwise perfectly
healthy.

Either **Settings → Admin → Refresh**, or headless:

```
curl -X POST https://staging.app.../api/admin/prompt \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"action":"refresh"}'
```

Confirm with `/healthz`: **`dependencies.systemPrompt` must read `ok`.** It is the one non-config entry
in that report, and it exists precisely so this cannot be silently missed (`monitoring/health.ts`).

✅ **Only once per environment, not once per deploy.** The prompt and skills stores persist through
`ObjectStore` → S3, so a redeployed container picks up the existing active version. That was NOT true
before 2026-08-01: both stores wrote to the container filesystem, which does not survive a deployment,
so *every* deploy silently landed a container that could not generate. See `prompt/store.ts`.

⚠️ Re-run it whenever the Agent Reference or skills repos change and you want the new docs live — that
is a deliberate promotion, not an automatic one.

---

## 5. Ops wiring (Phase 2, alongside first staging deploy)

- [ ] CloudWatch alarms: container service `CPUUtilization`, unhealthy deployment states; billing alarm on the AWS account.
- [ ] Error tracking (Sentry-class) DSN in env; verify a test event from staging.
- [ ] Analytics events flowing from first deploy (SPEC §5A — the funnel history starts now).
- [ ] Supabase backup schedule verified + one restore drill before Phase 3.
- [ ] Uptime monitor on `https://staging.app.../healthz` and one shared game.

---

## 6. Go-live checklist (prod, Phase 3 gate — SPEC A.6)

- [ ] StackBlitz paid plan active + written terms on file (SPEC §6)
- [ ] Stripe LIVE keys in SSM `/btk/prod/*`, live webhook registered; for Xsolla `XSOLLA_SANDBOX=false`. Settings → Admin → Payments says `Live` for each
- [ ] ToS/Privacy text approved and `brand.legal` filled in (`/terms` and `/privacy` show "Draft" until `effectiveDate` is set); share-domain isolation verified (cookies from the app domain unreadable on the share domain)
- [ ] `BILLING_ENFORCED=true` decision made; grants configured
- [ ] Closed beta decided: `WHITELIST_ENABLED` / `WHITELIST_EMAILS` set in SSM `/btk/prod/*` (or the switch saved in Settings → Admin → Closed beta), and Supabase "Confirm email" ON
- [ ] Anthropic Console spend caps set for prod key
- [ ] Prompt + skills seeded in PROD (§4b) — `/healthz` reports `systemPrompt: ok`. The "generate" step below cannot pass without it.
- [ ] DNS `codewrx.ai` → prod service; 200 from `/healthz`; full smoke: signup → verify → choose a projects folder (Chrome, Edge, Brave or Opera) → new project → generate → share → play on the share domain → take it offline → purchase (live-mode $1 test) → ledger row

---

## 7. Rollback & domain-migration

- **Bad deploy:** redeploy the previous image label (`aws lightsail create-container-service-deployment` with the prior `:...app.N` ref) — keep the last known-good label in the CI run log.
- **Bad prompt/skills version:** admin rollback endpoint (SPEC §4.3) — no redeploy needed.
- **Domain change (rebrand):** follow the runbook in spec/hosting.md — DNS/cert/env swap + the three tentacles (OAuth redirects, Stripe and Xsolla webhooks, GitHub webhook) + permanent 301.
