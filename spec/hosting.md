# spec/hosting.md — Hosting & Deployment: AWS (resolves SPEC open question #6)

## Decision

- **App (`codewrx.ai`): AWS Lightsail Container Service**, deploying the fork's Docker image (bolt.diy ships a Dockerfile). Rationale: the server agent proxy holds long SSE streams through multi-round tool loops (minutes per generation) — an always-on container has no function-duration limits. Lightsail chosen over ECS Fargate to avoid the mandatory ALB cost/ceremony at this scale; migration path to ECS exists if scale demands it. WebContainers are unaffected by host choice (they run in the user's browser).
- **Two AWS accounts (2026-12-14, SPEC §8o).**
  - **The App Builder's account (existing):** Lightsail, SSM, and one private S3 bucket (`S3_BUCKET`) for the platform's own files — prompt, skills, starters, prices, media in transit. **It holds no game.** No project of a user is in it either: projects are on their own computers (SPEC §4.5.4d).
  - **The codewrx.games account (its own, own bill):** a hosting service for shared games, the way Netlify and Vercel are services — one private S3 bucket (`builds/<shareId>/…`, `errors/not-found.html`), one CloudFront distribution for `*.codewrx.games`, a CloudFront Function that maps a game's address to its files, the user `<stack>-publisher`, and a monthly budget alert. All of it is one CloudFormation file, `infra/codewrx-games/template.yaml`, which the owner creates by following `infra/codewrx-games/README.md`. The App Builder is a customer of it: it sends a finished build there once, and no player ever reaches the App Builder.
- Supabase is **Postgres + Auth + RLS only**; Supabase Storage is not used.
- **Share domain (SPEC §5 isolation requirement): a SEPARATE registrable WILDCARD domain** — `SHARE_DOMAIN`, **`codewrx.games`** (owner, 2026-12-12; the production default). Separate domain, not a subdomain of the app's, so user-authored game HTML can never touch app cookies/sessions. **Each shared game gets its own label** (`arcade-racer-k7m2p9qx4nrt.<domain>`), which additionally means one shared game cannot read another's `localStorage`/`IndexedDB` — a boundary a single flat play origin could not offer. Needs wildcard DNS `*.<domain>` and a wildcard TLS certificate (ACM is free and auto-renewing; a wildcard covers exactly ONE label, which is why the slug and id share one).
  - The readable half is `published_games.slug`, and it is **decoration with no unique constraint**: identity is the trailing 12-char `share_id`, recovered with `label.slice(-12)`. That is what removes the whole naming problem — fifty "Arcade Racer" games all get working URLs, with no reservation queue, no squatting policy, no reserved-word deny list, and no link that breaks when a game is renamed.
  - **CloudFront is how games are served, not a later improvement (2026-12-14).** The wildcard points at the codewrx.games distribution, never at the App Builder. Its viewer-request function takes the share id from the address (the last 12 characters of the first label, the same rule as `shareIdFromHost`) and sends a path with a file ending to that file and every other path to `index.html` (the same rule as `resolvePlayRequest`), under `/builds/<shareId>`; an address that holds no share id, or a path with `..`, gets 404. A missing file is answered with 404 and `errors/not-found.html` (*This game is no longer available.*). Only AWS's ready-made policies are used (`CachingOptimized`, `SecurityHeadersPolicy`), so the distribution fits the flat-rate Pro plan as well as pay as you go.
  - `PLAY_URL` is RETIRED and refused loudly if set (`resolveShareDomain`) — it named a single flat origin and cannot be reinterpreted as a wildcard base.
- **DNS:** `codewrx.ai` → ALIAS to the Lightsail container endpoint (a bare domain cannot have a CNAME, so its DNS host must support alias records). `*.codewrx.games` → CNAME to the codewrx.games CloudFront distribution (at Porkbun, with the certificate's validation record), **never to the App Builder**. The bare `codewrx.games` and `www.codewrx.games` keep their own records for the marketing site at Vercel, which must never hold a login: shared games share that registrable domain.
- **AVOID for this app:** Amplify Hosting / Lambda SSR and App Runner — Lambda duration limits and App Runner response-buffering behavior are poor fits for multi-minute SSE. Do not migrate the agent proxy onto them.

## Environments

| Env | Lightsail service | Domain | Notes |
|---|---|---|---|
| staging | `btk-builder-staging` (nano/micro) | `staging.codewrx.ai` | Behind auth wall (Phase 2). Stripe test mode. Own Supabase project + own S3 prefixes/buckets. |
| prod | `btk-builder` (micro/small) | `codewrx.ai` | Phase 3+. |

## AWS resources checklist

- Lightsail Container Service per env (power: nano→small as needed; scale = bump POWER; the node count stays **1** — the §4.14 MCP relay and the §4.17 Desktop Client Bridge job registry live in process memory, so a second node would strand parked tool calls and helper polls on the wrong instance).
- S3: one private bucket per env (`S3_BUCKET`, `S3_REGION`), reached only by the app. Never public, never listable. It holds no game.
- **The codewrx.games service, in its own AWS account** (`infra/codewrx-games/`, `us-east-1`): a private bucket kept when the stack is deleted, a DNS-validated certificate for `*.<GamesDomain>`, a distribution for that wildcard only (origin access control, HTTPS only, `GET`/`HEAD`, HTTP/2 and HTTP/3, compression on), the address function, the publisher user and a monthly budget (`MonthlyBudgetDollars`, default 50, emails at 50, 80 and 100 percent). Staging is the same file run again with another domain. The App Builder reaches it only through its five `GAMES_*` settings (below). In production the App Builder's entry (`functions/[[path]].ts`) answers any host under the share domain with a plain 404, so a DNS mistake can never serve a game or the App Builder there; in development `vite.config.ts`'s `shareHostPlugin` still rewrites a game's host to `/app/<shareId>/` so sharing can be tried locally.
- IAM: one deploy user/role for CI (ECR-less Lightsail push permissions) and one runtime role/credentials for the app (scoped: get, put, delete and list on that bucket only). In the codewrx.games account, the publisher user may read, write and delete under `builds/` in its bucket and clear its own distribution's cache, nothing else; its key is the App Builder's `GAMES_S3_*` pair. Long-term: least-privilege policies; never account-root keys.
- SSM Parameter Store (or Lightsail container env vars) for secrets: `ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `LICENSE_SERVICE_URL`, `LICENSE_SERVICE_SECRET`, `SESSION_SECRET`, `GIT_TOKEN_ENCRYPTION_KEY`, `GITHUB_API_KEY`, `S3_BUCKET`, `S3_REGION`, GitHub webhook secret, admin allowlist; and for sharing, `SHARE_DOMAIN`, `ENABLE_PROJECT_SHARING` (optional, on by default), `GAMES_S3_BUCKET`, `GAMES_S3_REGION`, `GAMES_S3_ACCESS_KEY_ID`, `GAMES_S3_SECRET_ACCESS_KEY`, `GAMES_CLOUDFRONT_DISTRIBUTION_ID` (all five or none; never falling back to `S3_BUCKET` or the `AWS_*` keys).
- CloudWatch alarms: container restarts, 5xx rate; logs shipped to the error-tracking stack (SPEC §5A).

## Deploy steps (Phase 2)

1. Build image in CI (GitHub Actions): `docker build -t btk-builder .`
2. Push to Lightsail: `aws lightsail push-container-image --service-name btk-builder-staging --label app --image btk-builder`
3. Deploy: `aws lightsail create-container-service-deployment` with the container spec (port 5173→80/443 via Lightsail's endpoint, health check on `/healthz`).
4. `/healthz` checks: DB reachable, active prompt version present, S3 credentials valid.
5. Custom domain + TLS: Lightsail-managed certificate for `codewrx.ai`.
6. Stripe webhook endpoints registered per env (staging = test mode).
7. CI flow: PR → typecheck/tests; merge to `main` → deploy staging; tagged release → deploy prod. AWS creds as repo secrets (the CI IAM user).
8. Shared games: create the codewrx.games service (`infra/codewrx-games/README.md`), give the App Builder its five `GAMES_*` settings and `SHARE_DOMAIN`, and deploy again. Share appears by itself. Without them the App Builder goes live with Deploy only and `/healthz` says *codewrx.games is not set up*; with some but not all of them it does not start, and its log names what is missing.

## What production stores

**The user's projects are not here.** Their files, conversations, names, first requests and repository links are in folders on their own computers (SPEC §4.5.4d, `spec/local-project.md`). There is no route that stores a project and no table that could. `no-project-content.spec.ts` keeps it that way.

**Postgres (Supabase), by what it is for:**

| What | Tables |
|---|---|
| Accounts | `auth.users`, `profiles` |
| Money: credits, purchases, one row of numbers per AI request | `credit_ledger`, `generations`, `credit_packs`, entitlements |
| That a project or a chat exists: ids, owner, platform, the first build's step numbers, the AI session a bill belongs to | `projects`, `chats` |
| Shared games (their cards and Gallery state) and the reports about them | `published_games`, `play_reports` |
| GitHub and GitLab tokens, encrypted | `git_tokens` |
| Paired computers and desktop jobs | `bridge_devices`, `bridge_pairings`, `bridge_jobs` |

**Object storage, the App Builder's private bucket (`S3_BUCKET`):**

| Prefix | What |
|---|---|
| `media/tasks/<projectId>/` | One record per render. Its words are cleared once the browser has the file |
| `prompt/`, `skills/`, `templates/`, `assets/library/`, `sandbox/`, `pricing/` | The platform's own documents, starters, asset list and prices |

**The codewrx.games bucket (its own account):** `builds/<shareId>/` holds the playable build of each shared game, public by design and served only by CloudFront; `errors/not-found.html` is the page of a game that is gone.

**At Anthropic:** the conversation of a managed AI session, under Anthropic's own retention terms (SPEC §5A).

**Deleting:** a shared game's files and record go when its owner takes it offline, and the files go when staff remove it or its owner's account is deleted; then CloudFront's copies of that game are cleared. A project's rows go when the project is deleted; its published game stays unless the owner takes it offline too. Deleting an account removes all of it except the ledger and the generation numbers, which no longer point at a person.

**Local development:** with `S3_*` unset the storage layer uses the local filesystem, and with the five `GAMES_*` settings unset shared games go to that local folder too, so no AWS account is needed. Dev AWS keys, when used, live in `.env.local` (gitignored) and point at a separate dev bucket, never staging or prod.

## How a game is shared

1. The browser writes the Share window's repository address into the game's `src/config/codewrx.ts`, runs `npm run build` in the sandbox, and sends the built files and the card to `POST /api/published-games`. No source file is sent. With `ENABLE_PROJECT_SHARING` off, or on a live server without the codewrx.games service, the server refuses the build (403) and stores nothing.
2. The server checks the account (verified), the size (`BUILD_MAX_MB`, `BUILD_MAX_FILES`; the request's own limit is derived from them), and the checklist. Source maps are dropped. A repository address is checked to be public. The card's title and description are written into the stored `index.html` for link previews.
3. The files go **once** to the codewrx.games bucket, under `builds/<shareId>/`, through `share/game-host.ts` — the only module that knows where games live. Each file is stored ready to serve: its `ContentType`, its `CacheControl` (`cacheControlFor`: hashed files a year, every other file checked again after one second), and for `html`, `js`, `mjs`, `css`, `json`, `webmanifest`, `svg`, `gltf`, `txt` and `wasm` gzip-compressed bytes with `ContentEncoding: gzip`, because CloudFront compresses nothing over 10 MB; a `.gz.` file gets the header and no second compression. A write that fails puts the old files back. Then the record is written, and the game is live at its own address. The upload goes on when the tab is closed (`keepAlive`).
4. The browser writes the share id into the project's folder, so the next share updates the same game. An update clears no cache; taking a game down deletes its files and clears `/builds/<shareId>/*` from CloudFront (a failure there is reported to monitoring and never fails the takedown).

`@aws-sdk/client-s3` and `@aws-sdk/client-cloudfront` (the cache clearing, same version) are used **server-side only** (`app/lib/.server/storage`, `app/lib/.server/share/game-host.ts`). An AWS key in a client bundle is a critical bug.

**Byte integrity:** a build travels as base64 in JSON, made from the real bytes and never from a UTF-8 string. A step that turns content into text corrupts PNG, GLB and WASM files silently.

## How a game is remixed

1. The visitor presses *Create my copy* on `/remix/<shareId>` and opens a projects folder.
2. The server asks GitHub or GitLab whether the card's repository is public. `GITHUB_API_KEY` may be used for that question only, because it has a higher rate limit. The zip file itself is fetched without any credential, so a private repository can never be handed out.
3. The files pass through the server to the browser, bounded by `GIT_CLONE_MAX_MB`. Nothing is stored. The `.env` family is left out.
4. The browser registers a project and writes the folder.

A remix costs the platform bandwidth and no storage.

## Scaling & ops notes

- SSE concurrency is the sizing driver, not CPU (LLM work happens at Anthropic). Start nano/micro; bump power before adding nodes (sticky sessions not required — app is stateless; anything stateful in the container is a bug).
  - 🔴 **That rule was violated for the whole build and nothing was checking it (fixed 2026-08-01, SPEC §8d).** The prompt and skills stores wrote to `.data/` on the container's own disk, so **every deploy would have landed a container that could not generate at all** — there is no boot-time doc-sync, so a version is built only when an admin presses Refresh. Both now persist through `ObjectStore` → S3, and `/healthz` reports `systemPrompt` so the state is visible instead of silent. **A rule that cannot fail is a rule nobody is keeping** — the same lesson as the sandbox seam, which held "in spirit" while 13 modules imported the vendor directly.
  - Local dev is unaffected: `ObjectStore` falls back to the filesystem, so the data simply moved from `.data/prompt` + `.data/skills` to `.data/storage/prompt` + `.data/storage/skills`. The old directories are dead and can be deleted.
- Deploys restart containers: in-flight generations abort → client retry affordance. Billing survives it: every turn wrote a `running` generations row before spend and the billing sweep settles it from its last checkpoint after the restart (spec/billing.md §"No unbilled usage"). Deploy during low traffic.
- 🔴 **The app runs under workerd (`wrangler pages dev`), which cancels a request's un-registered work when the client disconnects** (measured 2026-10-02: a settlement `finally` and every fire-and-forget tail stopped with the request — a closed tab billed nothing). Settlement is therefore registered with `waitUntil` (`keepAlive`), and `wrangler.toml` must keep the `enable_request_signal` compatibility flag — without it `request.signal` never fires, so a kept-alive turn runs a closed tab's whole turn to completion.
- Cost ballpark at beta scale: Lightsail ~$7–15/mo per env + S3 cents-to-dollars + Supabase free tier, plus the codewrx.games account: S3 storage (about $0.023 per GB a month) and CloudFront traffic, either pay as you go (1 TB and 10 million requests free each month, then about $0.085 per GB in the US) or the flat-rate Pro plan ($15 a month; ask AWS whether it accepts a wildcard address). Its budget alert emails before the bill surprises anyone. Verify current AWS pricing before committing budgets.
- Migration path if outgrown: same image to ECS Fargate + ALB; storage/DB unchanged.

## Domain migration runbook (rebrand support — SPEC §2.5)

If the app domain ever changes (e.g., away from codewrx.ai):
1. DNS: new record → Lightsail endpoint; issue Lightsail-managed TLS cert for the new domain.
2. Env: update `APP_URL` (and `SHARE_DOMAIN` if the share domain changes); redeploy. All share links, emails, and meta URLs follow automatically (brand-module rule).
3. **The three tentacles (15 min each; forgetting one silently breaks a flow):**
   a. OAuth redirect URLs — Google console, GitHub OAuth app, AND Supabase Auth URL configuration.
   b. Stripe webhook endpoint URLs (per env) — re-register + new signing secrets into SSM.
   c. GitHub doc-sync webhook URL on the agent/skills repos.
4. Permanent 301 from the old domain → new (tiny CloudFront/redirect rule; keep indefinitely).
5. Update `brand.ts` marketing/domain fields; swap `app/assets/brand/` if the visual identity changes too.
