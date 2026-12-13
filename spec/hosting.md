# spec/hosting.md — Hosting & Deployment: AWS (resolves SPEC open question #6)

## Decision

- **App (`codewrx.ai`): AWS Lightsail Container Service**, deploying the fork's Docker image (bolt.diy ships a Dockerfile). Rationale: the server agent proxy holds long SSE streams through multi-round tool loops (minutes per generation) — an always-on container has no function-duration limits. Lightsail chosen over ECS Fargate to avoid the mandatory ALB cost/ceremony at this scale; migration path to ECS exists if scale demands it. WebContainers are unaffected by host choice (they run in the user's browser).
- **Files: S3 (existing account)** — one private bucket for published games and the platform's own files. No project of a user is in it: projects are on their own computers (SPEC §4.5.4d). Supabase is **Postgres + Auth + RLS only**; Supabase Storage is not used.
- **Share domain (SPEC §5 isolation requirement): a SEPARATE registrable WILDCARD domain** — `SHARE_DOMAIN`, **`codewrx.games`** (owner, 2026-12-12; the production default). Separate domain, not a subdomain of the app's, so user-authored game HTML can never touch app cookies/sessions. **Each published project gets its own label** (`arcade-racer-k7m2p9qx4nrt.<domain>`), which additionally means one published game cannot read another's `localStorage`/`IndexedDB` — a boundary a single flat play origin could not offer. Needs wildcard DNS `*.<domain>` and a wildcard TLS certificate (ACM is free and auto-renewing; a wildcard covers exactly ONE label, which is why the slug and id share one).
  - The readable half is `published_games.slug`, and it is **decoration with no unique constraint**: identity is the trailing 12-char `share_id`, recovered with `label.slice(-12)`. That is what removes the whole naming problem — fifty "Arcade Racer" games all get working URLs, with no reservation queue, no squatting policy, no reserved-word deny list, and no link that breaks when a game is renamed.
  - Start by pointing the wildcard at the Lightsail app and letting the existing `ObjectStore` path serve the bytes — it reuses everything and needs no edge function. CloudFront-over-S3 is a later optimisation; `storage/index.ts` uses ONE bucket with a `builds/` prefix, so a distribution would need an origin path of `/builds`.
  - `PLAY_URL` is RETIRED and refused loudly if set (`resolveShareDomain`) — it named a single flat origin and cannot be reinterpreted as a wildcard base.
- **DNS:** `codewrx.ai` → ALIAS to the Lightsail container endpoint (a bare domain cannot have a CNAME, so its DNS host must support alias records). `*.codewrx.games` → the same app. `www.codewrx.games` keeps its own record for the marketing site, which must never hold a login: published games share that registrable domain.
- **AVOID for this app:** Amplify Hosting / Lambda SSR and App Runner — Lambda duration limits and App Runner response-buffering behavior are poor fits for multi-minute SSE. Do not migrate the agent proxy onto them.

## Environments

| Env | Lightsail service | Domain | Notes |
|---|---|---|---|
| staging | `btk-builder-staging` (nano/micro) | `staging.codewrx.ai` | Behind auth wall (Phase 2). Stripe test mode. Own Supabase project + own S3 prefixes/buckets. |
| prod | `btk-builder` (micro/small) | `codewrx.ai` | Phase 3+. |

## AWS resources checklist

- Lightsail Container Service per env (power: nano→small as needed; scale = bump POWER; the node count stays **1** — the §4.14 MCP relay and the §4.17 Desktop Client Bridge job registry live in process memory, so a second node would strand parked tool calls and helper polls on the wrong instance).
- S3: one private bucket per env (`S3_BUCKET`, `S3_REGION`), reached only by the app. Never public, never listable.
- CloudFront (optional, later): distribution per env over the bucket, wildcard custom domain (separate registrable domain), origin path `/builds`. Host→path routing lives at the server entry (`functions/[[path]].ts` in production, `vite.config.ts`'s `shareHostPlugin` in dev), never in a route — a Remix route cannot decide it should have been a different route, and putting the check in the loader silently served the app's landing page on every vanity host (measured 2026-08-03).
- IAM: one deploy user/role for CI (ECR-less Lightsail push permissions) and one runtime role/credentials for the app (scoped: get, put, delete and list on that bucket only). Long-term: least-privilege policies; never account-root keys.
- SSM Parameter Store (or Lightsail container env vars) for secrets: `ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `LICENSE_SERVICE_URL`, `LICENSE_SERVICE_SECRET`, `SESSION_SECRET`, `GIT_TOKEN_ENCRYPTION_KEY`, `GITHUB_API_KEY`, `S3_BUCKET`, `S3_REGION`, GitHub webhook secret, admin allowlist.
- CloudWatch alarms: container restarts, 5xx rate; logs shipped to the error-tracking stack (SPEC §5A).

## Deploy steps (Phase 2)

1. Build image in CI (GitHub Actions): `docker build -t btk-builder .`
2. Push to Lightsail: `aws lightsail push-container-image --service-name btk-builder-staging --label app --image btk-builder`
3. Deploy: `aws lightsail create-container-service-deployment` with the container spec (port 5173→80/443 via Lightsail's endpoint, health check on `/healthz`).
4. `/healthz` checks: DB reachable, active prompt version present, S3 credentials valid.
5. Custom domain + TLS: Lightsail-managed certificate for `codewrx.ai`.
6. Stripe webhook endpoints registered per env (staging = test mode).
7. CI flow: PR → typecheck/tests; merge to `main` → deploy staging; tagged release → deploy prod. AWS creds as repo secrets (the CI IAM user).
8. Play origin: the wildcard domain points at the app, which serves `builds/<shareId>/` from the bucket. A published game is live as soon as its record is written.

## What production stores

**The user's projects are not here.** Their files, conversations, names, first requests and repository links are in folders on their own computers (SPEC §4.5.4d, `spec/local-project.md`). There is no route that stores a project and no table that could. `no-project-content.spec.ts` keeps it that way.

**Postgres (Supabase), by what it is for:**

| What | Tables |
|---|---|
| Accounts | `auth.users`, `profiles` |
| Money: credits, purchases, one row of numbers per AI request | `credit_ledger`, `generations`, `credit_packs`, entitlements |
| That a project or a chat exists: ids, owner, platform, the first build's step numbers, the AI session a bill belongs to | `projects`, `chats` |
| Published games and the reports about them | `published_games`, `play_reports` |
| GitHub and GitLab tokens, encrypted | `git_tokens` |
| Paired computers and desktop jobs | `bridge_devices`, `bridge_pairings`, `bridge_jobs` |

**Object storage, one private bucket:**

| Prefix | What |
|---|---|
| `builds/<shareId>/` | The playable build of a published game. Public by design, served by the app |
| `media/tasks/<projectId>/` | One record per render. Its words are cleared once the browser has the file |
| `prompt/`, `skills/`, `templates/`, `assets/library/`, `sandbox/`, `pricing/` | The platform's own documents, starters, asset list and prices |

**At Anthropic:** the conversation of a managed AI session, under Anthropic's own retention terms (SPEC §5A).

**Deleting:** a published game's files and record go when its owner removes it, and the files go when staff remove it. A project's rows go when the project is deleted; its published game stays unless the owner takes it offline too. Deleting an account removes all of it except the ledger and the generation numbers, which no longer point at a person.

**Local development:** with `S3_*` unset the storage layer uses the local filesystem, so no AWS account is needed. Dev AWS keys, when used, live in `.env.local` (gitignored) and point at a separate dev bucket, never staging or prod.

## How a game is published

1. The browser runs `npm run build` in the sandbox and sends the built files and the card to `POST /api/published-games`. No source file is sent.
2. The server checks the account (verified), the size (`BUILD_MAX_MB`, `BUILD_MAX_FILES`; the request's own limit is derived from them), and the checklist. Source maps are dropped. A repository address is checked to be public.
3. The files go to `builds/<shareId>/` with the right `ContentType`, and `ContentEncoding: gzip` for `.gz` assets. Then the record is written, and the game is live. The upload goes on when the tab is closed (`keepAlive`).
4. The browser writes the share id into the project's folder, so the next publish updates the same game.

`@aws-sdk/client-s3` is used **server-side only** (`app/lib/.server/storage`). An AWS key in a client bundle is a critical bug.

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
- Cost ballpark at beta scale: Lightsail ~$7–15/mo per env + S3/CloudFront cents-to-dollars + Supabase free tier. Verify current AWS pricing before committing budgets.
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
