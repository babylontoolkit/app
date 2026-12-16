# Where the Money Goes

**Babylon Toolkit Game Builder: unit economics, gross margin and the cost of free credits**

Prepared 2026-11-22. All prices in US dollars. The model is **Claude Opus 5.5**, billed at Anthropic's published list price. Build costs are **measured** from real generations on the platform. Section 12 marks every number that is an estimate.

The free signup grant is planned in a range: **1,000 credits at the low end, 1,500 at the high end.** Every grant figure below is shown for both.

---

## Summary

### The numbers that matter

| | |
|---|---|
| What a customer pays per credit | **$0.0090 – $0.0100** in a monthly plan, **$0.0108 – $0.0120** in an extra pack (volume discount on larger sizes) |
| What we mark up | **4.0×** over provider cost, as priced |
| What we actually earn over Anthropic cost | **3.11×** after the cache-write subsidy (Section 5) |
| Gross margin on paid credits, after Stripe fees | **61% – 64%** on plans, **67% – 70%** on packs, depending on size |
| Cost of one free signup grant, fully used | **~$2.81** (1,000 credits) to **~$4.42** (1,500 credits) |
| Cost of a signup grant that is never used | **$0** |
| Per-user compute (the user's game runs in their own browser) | **$0** |
| Fixed platform costs at beta scale | **Tens of dollars per month** |

### What a signup grant costs us

If a new user uses their whole grant, it typically goes like this:

| Where the credits go | Low end (1,000) | Our cost | High end (1,500) | Our cost | Paid to |
|---|---:|---:|---:|---:|---|
| Creating their first project (flat fee, no AI call) | 100 | $0.00 | 100 | $0.00 | — |
| Images and sound effects for the game | ~112 | $0.28 | ~112 | $0.28 | Image and audio providers |
| AI build and edit turns on Claude Opus 5.5 | ~788 | $2.53 | ~1,288 | $4.14 | Anthropic |
| **Total** | **1,000** | **~$2.81** | **1,500** | **~$4.42** | |

**Total cost of the grant program**, by how much of their grant users actually spend:

| Grant | Signups | 25% used | 50% used | 75% used | 100% used |
|---|---:|---:|---:|---:|---:|
| 1,000 credits | 1,000 | $703 | $1,405 | $2,108 | $2,810 |
| 1,000 credits | 10,000 | $7,025 | $14,050 | $21,075 | $28,100 |
| 1,500 credits | 1,000 | $1,105 | $2,210 | $3,315 | $4,420 |
| 1,500 credits | 10,000 | $11,050 | $22,100 | $33,150 | $44,200 |

Moving from the low end to the high end costs about **$1.61 more per fully active user**.

### Gross margin by plan and pack

| Product | Price | Credits | Margin as priced | Margin after cache subsidy | **Margin after subsidy and Stripe** |
|---|---:|---:|---:|---:|---:|
| Starter plan, a month | $30 | 3,000 | 75.0% | 67.9% | **64.0%** |
| Pro plan, a month | $90 | 9,500 | 73.6% | 66.1% | **62.8%** |
| Studio plan, a month | $225 | 25,000 | 72.2% | 64.3% | **61.2%** |
| Starter pack | $36 | 3,000 | 79.2% | 73.2% | **69.5%** |
| Pro pack | $108 | 9,500 | 78.0% | 71.7% | **68.5%** |
| Studio pack | $270 | 25,000 | 76.9% | 70.2% | **67.2%** |

Plans are the product. A pack holds the credits of the plan of the same size for 20% more, so for a heavy user the next plan up is the better deal. The grant size does not affect paid margins.

### Three things to know

1. **No paid credit is ever sold below cost.** A credit is priced from real provider cost at the moment it is spent. Customers buy credits up front, before any AI spend happens.
2. **The free grant is the only money we spend without revenue behind it.** It costs about **$2.81 – $4.42 per fully active signup**, and most of it is Anthropic spend. The trade-off is how much game a new user can build before paying: about one typical first build at the low end, one to two at the high end (Section 7).
3. **We have no per-user server compute.** Each game runs in the user's own browser on Nodepod, an open-source in-browser runtime. Competing builders rent a server per user by the hour. We don't, and we turned down a commercial in-browser runtime priced at about $10,000 per 8,000 API calls.

---

## The Money Section

### 1. How customers pay

Everything a customer does is paid for in **credits**: AI build turns, AI edits, generated images, video and sound. Credits are bought up front as monthly plans, with one-time extra packs for subscribers, and **they expire**: plan credits 90 days after they are added, pack credits 365 days after purchase, with exceptions for some countries. Unused credits therefore carry over for a while but do not pile up.

| Product | Credits | Price | Price per credit |
|---|---:|---:|---:|
| Starter plan, a month | 3,000 | $30 | $0.0100 |
| Pro plan, a month | 9,500 | $90 | $0.0095 |
| Studio plan, a month | 25,000 | $225 | $0.0090 |
| Starter pack, subscribers only | 3,000 | $36 | $0.0120 |
| Pro pack, subscribers only | 9,500 | $108 | $0.0114 |
| Studio pack, subscribers only | 25,000 | $270 | $0.0108 |
| Signup grant (free, once per verified account) | 1,000 – 1,500 | $0 | — |
| Creating a project | flat 100 credits | — | — |

Credits are drawn from one balance. The ledger is append-only: every charge, refund, purchase and expiry is a permanent row, and the balance is calculated from those rows. A signup grant can be claimed only **once per verified account**, enforced by the database, not by application code.

### 2. How a credit is priced

Every AI turn and every media render is priced from what it actually cost us:

```
credits charged = round_up( provider cost ÷ $0.01 × 4.0 )
```

So **one credit pays for $0.0025 of provider cost**. At the $0.01 of the Starter plan that is a **4.0× markup**, or a 75% gross margin as priced.

Three consequences:

- **The margin does not depend on which AI model is used.** A more expensive model burns credits faster; it doesn't change the markup. Switching models changes how much game a credit buys, not what we earn on it.
- **If Anthropic changes its prices, paid margins adjust automatically.** Credits are re-priced from the provider's rate at the moment of spend.
- **The dollar cost of the signup grant is set by its credit count, not by the model.** A 1,000- or 1,500-credit grant costs about the same whichever model the user is on. The model only decides how much game that buys.

### 3. What we pay Anthropic

The platform's AI agent runs on Anthropic's hosted agent service (Managed Agents), which bills tokens plus session runtime.

| Item | Anthropic list price |
|---|---:|
| Input tokens | $4.00 per million |
| Output tokens | $20.00 per million |
| Cached input, read | $0.20 per million |
| Cache write, 5-minute | $5.00 per million |
| Cache write, 1-hour | $8.00 per million |
| Agent session runtime | $0.08 per active hour |

Session runtime is small. A measured build ran 4 – 19 minutes, so $0.006 – $0.026 of runtime, about 1% of the build's cost. It is billed to the customer inside the credit price.

### 4. Measured cost of building a game

These are real Claude Opus 5.5 turns from one platform session on 2026-10-05, at medium effort. A **first build** is the turn that writes a playable game from the user's description. An **edit** is a follow-up change.

| Turn | Length | Output tokens | Anthropic cost | Credits charged | Customer pays (at $0.01) |
|---|---:|---:|---:|---:|---:|
| First build | 4.8 min | 14,069 | $0.91 | 222 | $2.22 |
| First build | 4.3 min | 26,971 | $1.51 | 350 | $3.50 |
| First build | 10.4 min | 52,124 | $2.33 | 689 | $6.89 |
| First build (large) | 19.4 min | 101,296 | $5.25 | 1,847 | $18.47 |
| Edit | 8 sec | 303 | $0.06 | 20 | $0.20 |
| **Total** | | | **$10.06** | **3,128** | **$31.28** |

Media for one game in the same session:

| Item | Credits | Customer pays | Our cost |
|---|---:|---:|---:|
| 2K image | 24 | $0.24 | $0.06 |
| 1K image | 16 | $0.16 | $0.04 |
| Sound effect | 5 | $0.05 | $0.0125 |

These images were measured on Nano Banana 2. Since 2026-12-15 the default image model is **Nano Banana 3**, which costs half as much: a 1K image is **8 credits** ($0.08 to the customer, $0.02 to us) and a 2K image **12 credits** ($0.12, $0.03). Transparent images cost the same, because Nano Banana 3 renders the transparency itself. The only Veo model kie still offers is Veo 3.1 Lite, from 60 credits a clip.

Media is billed at the full 4.0× markup with no subsidy, and is charged **before** the render starts.

### 5. The cache-write subsidy: what we absorb on every AI turn

This is the main reason realized margin is lower than the 75% priced margin, and it is a deliberate policy.

**What it is.** To keep cost down, the AI agent stores (caches) the large, repeated part of each request and re-reads it cheaply on later steps. Storing it the first time costs **25× more** than reading it later ($5.00 vs $0.20 per million tokens). How often that first write happens depends on timing and server state the customer can't see or control.

**The policy.** Customers are billed as if every cache write were a cheap cache read. The rule is that the customer is never charged for the state of our cache. The platform absorbs the difference, so the same request always costs the customer the same.

**What it costs us, measured:**

| | Anthropic cost | Billed basis | Real cost ÷ billed basis |
|---|---:|---:|---:|
| All 5 measured turns | $10.06 | $7.82 | **1.29×** |
| Best turn (long build, cache well reused) | $5.25 | $4.62 | 1.14× |
| Worst turn (short build, heavy cache writing) | $1.51 | $0.87 | 1.73× |

So every credit spent on an AI turn costs us about **$0.0032**, not the $0.0025 it is priced at. Our effective markup over Anthropic cost is **3.11×**, not 4.0×.

**Why it's acceptable.** Prices are predictable for customers, and the subsidy shrinks on longer sessions where the cache is reused (1.14× on the longest build). It is also a single policy switch: charging customers the real cache-write cost would restore the full 4.0× markup (75% as priced) right away, at the price of less predictable per-turn costs.

**Built-in protection.** Each AI turn has a hard spending cap at Anthropic, measured on **real** cost and sized to the user's remaining balance. A turn can't spend more real money than the balance covers at the priced rate.

### 6. Gross margin per plan and pack, step by step

Assuming every credit is spent on Opus 5.5 AI turns, the worst case. Media credits carry the full 75% margin, so a mixed workload does slightly better.

| Monthly plan | Starter $30 | Pro $90 | Studio $225 |
|---|---:|---:|---:|
| Credits | 3,000 | 9,500 | 25,000 |
| Anthropic cost **as priced** ($0.0025 per credit) | $7.50 | $23.75 | $62.50 |
| Anthropic cost **actual** ($0.0032 per credit) | $9.65 | $30.54 | $80.38 |
| Stripe fee (2.9% + $0.30, assumed) | $1.17 | $2.91 | $6.83 |
| **Gross profit** | **$19.18** | **$56.55** | **$137.80** |
| **Gross margin** | **64.0%** | **62.8%** | **61.2%** |

| Extra pack | Starter $36 | Pro $108 | Studio $270 |
|---|---:|---:|---:|
| Credits | 3,000 | 9,500 | 25,000 |
| Anthropic cost **actual** ($0.0032 per credit) | $9.65 | $30.54 | $80.38 |
| Stripe fee (2.9% + $0.30, assumed) | $1.34 | $3.43 | $8.13 |
| **Gross profit** | **$25.01** | **$74.03** | **$181.50** |
| **Gross margin** | **69.5%** | **68.5%** | **67.2%** |

Two upsides not included above:

- **Credit breakage.** Purchased credits that expire unspent cost us nothing.
- **Session reuse.** Longer sessions reuse the cache more, so the subsidy shrinks toward 1.14×.

### 7. The signup grant in full: 1,000 vs 1,500 credits

**Per user, fully used.** After the 100-credit project fee and ~112 credits of media, the rest of the grant goes to AI turns. What those turns cost depends on how much cache writing they do:

| Case | Real cost vs billed | **1,000-credit grant** | **1,500-credit grant** |
|---|---:|---:|---:|
| Best measured | 1.14× | $2.52 | $3.94 |
| Typical (all turns combined) | 1.29× | **$2.81** | **$4.42** |
| Worst measured | 1.73× | $3.68 | $5.84 |

Each total includes $0.28 of media cost. Without the cache subsidy, the most a fully used grant could cost is **$2.50** (1,000 credits) or **$3.75** (1,500 credits), at $0.0025 per credit.

**What the user gets for it:**

| | Low end (1,000) | High end (1,500) |
|---|---|---|
| Credits left for AI work | ~788 | ~1,288 |
| Typical first builds (measured 222 – 689 credits, about 520 on average) | **about one**, plus a few edits | **one to two**, plus edits |
| A large first build (measured 1,847 credits) | **Doesn't finish.** The turn stops when the balance runs out, and the user must buy credits to continue | **Gets most of the way.** Still stops short without a purchase |
| Edits (measured ~20 credits each) | dozens after one typical build | dozens after one or two typical builds |

This is the core trade-off. At **1,000** credits most users can build one game and must pay to go further, which pushes conversion earlier at the risk of leaving an ambitious first game unfinished. At **1,500** credits a typical user can build a game and keep iterating, for about $1.61 more per fully active user.

**Ways the actual cost goes slightly higher:**

- **Refunds on failed turns.** If an AI turn fails outright, or ends having produced nothing, the user's credits are refunded. Anthropic has still billed us for it (Section 8).
- **Rounding on the final turn.** The turn's spending cap is set in whole cents, so the last turn can run a cent or so past the balance.

**Ways the actual cost goes lower:**

- Many signups use only part of the grant. Unused credits cost nothing.
- Users who create more than one project spend 100 credits per project on the flat fee, which costs us nothing.

**What the grant has to earn back.** The share of all signups who must buy at least once to cover the whole grant program's cost:

| Average grant usage | 1,000 grant: one month of Starter | 1,000 grant: one month of Pro | 1,500 grant: one month of Starter | 1,500 grant: one month of Pro |
|---|---:|---:|---:|---:|
| 100% | 14.7% | 5.0% | 23.0% | 7.8% |
| 50% | 7.3% | 2.5% | 11.5% | 3.9% |
| 25% | 3.7% | 1.2% | 5.8% | 2.0% |

Based on the gross profit per first purchase in Section 6: $19.18 for one month of Starter, $56.55 for one month of Pro. A first purchase is always a plan, because packs are for subscribers only.

**Abuse controls.** The grant requires a verified email, is limited to one per account by a database constraint, and every AI turn is capped by the user's remaining balance. Paid model tiers are locked until a user holds a minimum balance (1,500 or more) that the grant alone can't reach: even a 1,500-credit grant leaves 1,400 after the user's first project.

### 8. Other costs we absorb

The platform refunds the customer, and absorbs the provider cost, only in these cases:

1. An AI turn that fails, or ends with no answer and no files written.
2. A failed prompt-enhancement request.
3. An image, video or sound render the provider refused or confirmed failed (refunded exactly once).
4. A background-removal step that can't start (only that step's share is refunded).
5. A web search the provider definitely failed.
6. The project-creation fee for a project deleted before it was ever built. This one costs us nothing, since no AI was called.

Every other unit of provider spend is billed, including when the user closes their browser tab mid-turn, the server restarts, or the user never comes back. Unfinished turns are settled in the background from Anthropic's own usage records. **A Stop by the user is not a refund**: they pay for what was used up to that point.

The rate of failed-turn refunds is recorded per turn and shown on the platform's admin usage report. It is **not** included in this report's numbers (Section 12).

### 9. Costs we don't have

| Cost other builders carry | Ours | Why |
|---|---:|---|
| A server or VM per user while they build | **$0** | Games run in the user's own browser (Nodepod) |
| Commercial in-browser runtime licence | **$0** | We turned down a quote of about $10,000 per 8,000 API calls and use Nodepod (our own fork) instead |
| Storing every user's source code | **$0** | Every project, with its conversations, is a folder on the user's own computer. We store only the finished games they publish |
| Background cache-warming traffic | **$0** | Not needed on Anthropic's hosted agent service |

### 10. Fixed costs

| Item | Monthly |
|---|---:|
| App hosting (AWS Lightsail, per environment) | ~$7 – $15 |
| Storage and delivery for published games (S3 / CloudFront) | cents to a few dollars |
| Database and auth (Supabase) | plan-dependent |
| Domains | a few dollars |
| Payment processing | per transaction (Section 6) |
| **Total at beta scale** | **tens of dollars per month** |

### 11. Sensitivities and risks

| Factor | Effect | How it's handled |
|---|---|---|
| **Cache-write subsidy** | Moves margin from 75% (as priced) to 64 – 68% before Stripe fees | A single policy switch; can be priced in at any time |
| **Anthropic price changes** | None on paid credits (re-priced at spend). The grant's dollar cost is fixed per credit | Prices are a configurable list, updated without a code change |
| **Model choice** | Changes how much game a credit buys, not the margin. Claude Sonnet 5.5 ($2 / $10) would do roughly twice the work per credit | Configurable per tier, without a code change |
| **Grant size** | Every extra 1,000 credits granted costs about **$3.22** per fully active user | Configurable without a deploy; planned range 1,000 – 1,500 |
| **Grant too small** | At 1,000 credits a large first build can't finish without a purchase, which may lose users who haven't seen a working game yet | Worth measuring: watch how many first builds stop on balance |
| **Billing enforcement in production** | If billing is not enforced, users are never blocked at zero balance, so grant exposure becomes unlimited | Must be switched on in production. **Verify before launch** |
| **Managed Agents is a beta service** | Anthropic's runtime pricing ($0.08 per hour) or terms could change | Runtime is about 1% of build cost |
| **Credits expire** | Unspent purchased credits are deferred revenue, and unspent grant credits a latent cost, until they expire. The part nobody spends ends as income | Policy choice; worth an accounting treatment decision |
| **Session data retention** | Anthropic stores agent sessions; they are not covered by zero data retention | Disclosed in the product's help pages |

### 12. Assumptions and data quality

- **Measured:** Anthropic cost, credits charged, tokens and duration for 5 Opus 5.5 turns (4 first builds, 1 edit) in one session on 2026-10-05. Media credits come from the same session's ledger. **This is a small sample from one user.** Treat the 1.29× cache ratio and the build sizes as indicative. The platform records true cost for every turn, so it can be re-measured on live traffic at any time.
- **Published:** Anthropic list prices (current as of November 2026). Pack and plan prices and credit amounts are from the platform's configuration.
- **Assumed:** Stripe fee of 2.9% + $0.30 per transaction (standard US card rate; international cards, currency conversion and disputes cost more). Payments through Xsolla carry Xsolla's own fee, which is not modeled here. Grant spending of 100 project / 112 media credits, with the rest on AI, is modeled on the measured session. Grant usage rates of 25 – 100% are illustrative, not measured.
- **Not included:** the failed-turn refund rate, payment disputes and chargebacks, taxes, people costs, and customer acquisition beyond the signup grant.

---

## Appendix: platform configuration behind these numbers

| Setting | Value used |
|---|---|
| `CREDIT_UNIT_COST_USD` | 0.01 |
| `CREDIT_MARGIN` | 4.0 |
| `SIGNUP_GRANT_CREDITS` | 1000 (low end, the code default) – 1500 (high end) |
| `PROJECT_CREATE_CREDITS` | 100 |
| `LLM_MODEL` / `PREMIUM_MODEL` / `PLATINUM_MODEL` | `claude-opus-5-5` (all three tiers) |
| `PREMIUM_MINIMUM_CREDITS` / `PLATINUM_MINIMUM_CREDITS` | must stay above the grant minus the project fee |
| `MANAGED_SESSION_HOUR_USD` | 0.08 |
| `AGENT_TURN_MAX_CREDITS` | 25000 |
| `BILLING_ENFORCED` | must be `true` in production (the `DEPLOY.md` example shows `false`) |
| Sandbox | Nodepod (`VITE_SANDBOX_PROVIDER=nodepod`) |
| Pack and plan definitions | `app/lib/.server/billing/catalog.ts` |
| Credit formula | `app/lib/.server/billing/rates.ts` (`creditsForRawCost`) |
| Cache-write subsidy (warm basis) | `app/lib/.server/agent-managed/session-cost.ts` |
| Per-turn spending cap | `app/lib/.server/agent-managed/usage.ts` (`ceilingUsdForCredits`) |
