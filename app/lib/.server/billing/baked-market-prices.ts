/**
 * The BAKED KIE marketplace price list (SPEC §4.6, spec/billing.md).
 *
 * This is the platform's fallback copy of "what does KIE charge us" — the honest cost side of every
 * credit charge, for BOTH kinds of spend: LLM tokens (the `llm` table, USD per million tokens) and
 * media generation (the `media` table, USD per image / per second / per video). The ACTIVE list an
 * operator has promoted from the Admin panel ("Marketplace prices") outranks this file; this file is
 * what prices everything until a promotion exists, and what the platform falls back to if the stored
 * list is ever unreadable. It can never be absent and never half-loaded.
 *
 * ## Where these numbers come from, and how to update them
 *
 * Captured from KIE's own public pricing feed (`POST https://api.kie.ai/client/v1/model-pricing/page`,
 * 372 rows) on 2026-07-18 — the same feed the Admin panel's "Fetch kie.ai feed" button reads. The LLM
 * rows independently CONFIRM the rates measured against KIE's `credits_consumed` on 2026-07-17
 * (rates.ts history): Opus 4.8 $2/$10, Opus 4.7 $1.425/$7.15, Fable 5 $4/$20 — feed and measurement
 * agree to the cent, which is the only reason both are trusted.
 *
 * Re-fetched 2026-07-31 (filter `modelDescription: "claude"`, 20 rows = 10 models x input/output).
 * Every one of the seven rows already baked came back IDENTICAL to the cent, which is what makes the
 * three rows added that day trustworthy on the feed's word alone. KIE serves ten Claude models; the
 * list now carries all ten, so an operator can point `LLM_MODEL` at any of them without an admin
 * promotion first.
 *
 * Ordinary price maintenance is NOT an edit to this file: the operator updates the ACTIVE list from
 * the Admin panel (fetch feed → adjust → promote), versioned with rollback, no deploy. Re-bake this
 * file only when the baked fallback itself has drifted far enough to matter (a new default model, a
 * repriced default row).
 *
 * ## Rules that keep this from silently mis-billing
 *
 *  - **Cache prices are NOT quoted here.** KIE's feed carries no cache rows for Claude models; the
 *    0.1x read / 2.0x 1-HOUR write multipliers are MEASURED on KIE (rates.ts, 2026-07-17) and applied
 *    by `ratesFromBase` to each row's own input rate. Quoting cache here would be a second opinion on
 *    a derived number — the `packMargin()` shape of bug.
 *  - **A media model with no row here (or in the active list) CANNOT RUN.** Media debits are taken
 *    up-front at a known price, so there is no "bill at the most expensive row" fallback like
 *    `ratesFor`'s — an unpriced media request is REFUSED, never guessed at (spec/billing.md).
 *  - **Variant options mirror the request we send to KIE's API** (`temp/kie-image-mcp` is the wire
 *    reference), so the price lookup and the createTask payload can never disagree about what was
 *    asked for.
 */
import { withBakedCatalogue } from '~/lib/media/baked-catalogue';
import type { MarketPriceList } from './market-prices';

/** The KIE price rows as captured, before the baked catalogue fields are attached by id. */
const BAKED_KIE_PRICE_ROWS: MarketPriceList = {
  schemaVersion: 1,

  /** When the feed was captured. The ACTIVE list carries its own capturedAt. */
  capturedAt: '2026-07-31',
  source: 'api.kie.ai/client/v1/model-pricing (public feed), cross-checked against measured rates',

  /**
   * USD per million tokens, input/output. Cache derives (0.1x / 2.0x — the 1h tier, measured on KIE).
   *
   * Every Claude model KIE serves that the operator may select as `KIE_DEFAULT_MODEL` or
   * `PREMIUM_MODEL`. A model absent here is REFUSED by `getPlatformModel`/`getPremiumTier` until the
   * operator adds its row via the Admin panel — never billed at a guessed rate.
   */
  llm: {
    /*
     * The PREMIUM rung (`DEFAULT_PREMIUM_MODEL`) since 2026-07-31; the PLATFORM DEFAULT from
     * 2026-07-27 until then (superseding claude-opus-4-8 below), and still the config-only revert
     * target for the Standard rung. KIE serves it at
     * exactly 4-8's rates — owner-confirmed and probe-verified 2026-07-27 against KIE's own usage
     * numbers: the cold request reported a 5,419-token 1h cache WRITE and warm ones a 5,419-token
     * cache READ, so it settles like 4-8, not like the 4-7/fable rows (which report 0 write tokens
     * while being charged the 2x). Same known vendor bug as every KIE Claude model since 2026-07-24:
     * returns no thinking text (see kie-wire.ts; the §4.2a heartbeat carries the UX).
     */
    'claude-opus-5': { inputPerMTok: 2.0, outputPerMTok: 10.0 },

    /*
     * The platform default until 2026-07-27 (see rates.ts for the full history). Won on ACCOUNTING:
     * the first KIE row whose usage numbers settle exactly against its published price (10,004 write
     * tokens = 8.02 credits, exact). Known vendor bug: returns no thinking text on KIE.
     */
    'claude-opus-4-8': { inputPerMTok: 2.0, outputPerMTok: 10.0 },

    /*
     * A release behind, hence cheaper (~0.285x of Anthropic's Opus list — NOT the 0.4x of 4-8; KIE
     * ratios are per-row coincidences, never a rule). The only KIE Opus that returns thinking text,
     * but its cache accounting is broken (reports 0 write tokens while charging 2x), so it lost the
     * default to 4-8.
     */
    'claude-opus-4-7': { inputPerMTok: 1.425, outputPerMTok: 7.15 },

    /* Same price as 4-7 on KIE's feed. Slowest TTFT of the three measured (see agent/config.ts). */
    'claude-opus-4-6': { inputPerMTok: 1.425, outputPerMTok: 7.15 },

    /*
     * The most expensive Claude row KIE serves — 2x Opus 4.8, not cheaper. It was the SuperMax rung's
     * in-code default until that rung was retired (2026-08-08) and the PREMIUM default before that;
     * it earns its place by being the strongest model KIE serves whose thinking text their adapter
     * returns. Which rung (if any) names it is `PREMIUM_MODEL`'s answer, not this file's. MEASURED against
     * KIE's own `credits_consumed` (2026-07-17): a four-point input sweep converges on $4.006 and an
     * output probe on $19.99, with Opus 4.8 as the control reproducing its published $2/$10 exactly.
     */
    'claude-fable-5': { inputPerMTok: 4.0, outputPerMTok: 20.0 },

    /*
     * Opus 5.5 — KIE's public feed, 2026-09-29: $1.60 input / $8.00 output (320 / 1600 credits per
     * million). KIE lists NO Sonnet 5.5 and NO Fable 5.1 as of that date, so those two are absent on
     * purpose. (KIE's LLM rows price nothing since 2026-10-03 — Anthropic is the only LLM provider.)
     */
    'claude-opus-5-5': { inputPerMTok: 1.6, outputPerMTok: 8.0 },

    /*
     * THE PLATFORM DEFAULT (`DEFAULT_MODEL`) — the Standard rung — since 2026-07-31. Row captured from
     * the feed 2026-07-18, ~0.283x of Anthropic's list. Every promoted price list MUST carry a row for
     * whatever `DEFAULT_MODEL` names (`validateMarketPriceList`), because an unpriced default bills at
     * the most-expensive row instead — which is `claude-fable-5`, 4.7x this.
     */
    'claude-sonnet-5': { inputPerMTok: 0.85, outputPerMTok: 4.275 },

    /* A feed row (2026-07-18) — priced and selectable, but no rung uses it. */
    'claude-haiku-4-5': { inputPerMTok: 0.275, outputPerMTok: 1.425 },

    /*
     * The rest of KIE's Claude catalogue, re-fetched 2026-07-31. Added because the operator could set
     * `LLM_MODEL` to a model KIE genuinely serves and have every generation REFUSED at config time
     * (`claude-sonnet-4-6` did exactly that) — the var was honoured, the price row simply did not
     * exist, and the refusal named the Admin panel rather than the real problem. A selector for a
     * model our own provider sells should not require an admin promotion first.
     *
     * With these, the baked list covers all TEN Claude models on KIE's feed. Sonnet 4-6 and 4-5 price
     * identically to Sonnet 5; Opus 4-5 matches 4-6/4-7. ⚠️ Priced but NOT measured against
     * `credits_consumed` the way 4-8/4-7/fable-5 were — the feed is one source, and it is trustworthy
     * here only because the same fetch reproduced all seven pre-existing rows to the cent. Before
     * making any of these a default rung, measure its cache accounting: 4-7 and fable-5 report ZERO
     * cache-write tokens while being charged 2x, which is what disqualified them (rates.ts).
     */
    'claude-sonnet-4-6': { inputPerMTok: 0.85, outputPerMTok: 4.275 },
    'claude-sonnet-4-5': { inputPerMTok: 0.85, outputPerMTok: 4.275 },
    'claude-opus-4-5': { inputPerMTok: 1.425, outputPerMTok: 7.15 },

    /*
     * The gpt-* and gemini-* rows were REMOVED 2026-12-11 (owner: *"remove all NON claude models from
     * marketplace list since we now only use the Manage Agent as our LLM Provider"*). Every turn runs
     * on Anthropic Managed Agents, so nothing can select or bill a non-Claude LLM; their rows only made
     * the Admin panel list models the platform cannot run. The family rules that priced them
     * (`explicit-pair` / `none` cache profiles in `market-prices.ts`) stay, dormant, with the legacy
     * provider path.
     */
  },

  /**
   * Media generation — the models the Game Builder SURFACES (`generate_image` / `generate_video` /
   * `generate_google_video`, SPEC §4.16). Deliberately curated, not the whole 372-row feed: a model
   * gets a row when we actually offer it, because an offered-but-unpriced model cannot run and a
   * priced-but-unoffered row is dead weight the admin panel has to explain.
   *
   * `unit` semantics: `per_image` and `per_video` are flat; `per_second` multiplies by the requested
   * duration. Variant `options` are matched against the generation request — see
   * `lookupMediaPrice` in market-prices.ts.
   */
  media: {
    /* ---- images (jobs endpoint, `/api/v1/jobs/createTask`) ---- */

    /**
     * THE DEFAULT IMAGE MODEL (D1, 2026-12-15). Google, via KIE — and the first KIE image model with a
     * real alpha channel: `background: "transparent"` returns an RGBA PNG in ONE task at no extra cost,
     * so a transparent request on KIE renders here instead of paying a cut-out stage
     * (`image-capabilities.ts`). Cheaper than Nano Banana 2 at every resolution. // captured 2026-12-15
     */
    'nano-banana-3': {
      kind: 'image',
      label: 'Nano Banana 3',
      vendor: 'Google',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.02 },
        { options: { resolution: '2K' }, usd: 0.03 },
        { options: { resolution: '4K' }, usd: 0.045 },
        { options: { resolution: '8K' }, usd: 0.09 },
      ],
    },

    /**
     * The previous default, kept: the image default falls back to it while an operator-promoted list
     * does not price `nano-banana-3` yet (`resolveDefaultImageModel`, D7).
     */
    'nano-banana-2': {
      kind: 'image',
      label: 'Nano Banana 2',
      vendor: 'Google',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.04 },
        { options: { resolution: '2K' }, usd: 0.06 },
        { options: { resolution: '4K' }, usd: 0.09 },
      ],
    },

    'nano-banana-2-lite': {
      kind: 'image',
      label: 'Nano Banana 2 Lite',
      vendor: 'Google',
      unit: 'per_image',
      variants: [{ options: { resolution: '1K' }, usd: 0.02 }],
    },

    /* Feed prices 1K and 2K identically ("1/2K" $0.09). */
    'nano-banana-pro': {
      kind: 'image',
      label: 'Nano Banana Pro',
      vendor: 'Google',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.09 },
        { options: { resolution: '2K' }, usd: 0.09 },
        { options: { resolution: '4K' }, usd: 0.12 },
      ],
    },

    /* Text-to-image and image-to-image price identically on the feed for all rows below. */
    'seedream/5-pro': {
      kind: 'image',
      label: 'Seedream 5 Pro',
      vendor: 'ByteDance',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.035 },
        { options: { resolution: '2K' }, usd: 0.07 },
      ],
    },

    'flux-2/pro': {
      kind: 'image',
      label: 'Flux 2 Pro',
      vendor: 'Black Forest Labs',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.025 },
        { options: { resolution: '2K' }, usd: 0.035 },
      ],
    },

    'flux-2/flex': {
      kind: 'image',
      label: 'Flux 2 Flex',
      vendor: 'Black Forest Labs',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.07 },
        { options: { resolution: '2K' }, usd: 0.12 },
      ],
    },

    /**
     * Seedream 5.5 — native alpha like Nano Banana 3 (`background: "transparent"`). Priced on the same
     * `resolution` key every image row uses; the payload sends it as Seedream's `size` field
     * (`service.ts` image families). 1K and 1.5K price identically on the feed. // captured 2026-12-15
     */
    'seedream/5-5-text-to-image': {
      kind: 'image',
      label: 'Seedream 5.5',
      vendor: 'ByteDance',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.018 },
        { options: { resolution: '1.5K' }, usd: 0.018 },
        { options: { resolution: '2K' }, usd: 0.0315 },
        { options: { resolution: '3K' }, usd: 0.071 },
      ],
    },

    /* Flux 3 Klein — the cheapest image row on the list. // captured 2026-12-15 */
    'flux-3/klein-text-to-image': {
      kind: 'image',
      label: 'Flux 3 Klein',
      vendor: 'Black Forest Labs',
      unit: 'per_image',
      variants: [
        { options: { resolution: '1K' }, usd: 0.008 },
        { options: { resolution: '2K' }, usd: 0.0125 },
        { options: { resolution: '4K' }, usd: 0.0325 },
      ],
    },

    /**
     * THE CUT-OUT PASS (§4.16) — the second stage of a transparent image, never a model a user picks.
     *
     * ⚠️ SINCE 2026-12-15 KIE NO LONGER REACHES IT: Nano Banana 3 and Seedream 5.5 render alpha
     * natively, so a transparent KIE request is re-pointed to one of them (D2). The row stays as the KIE
     * catalogue's `cutout` role (`cutoutModelFor`). The history below is why the stage existed.
     *
     * No image model on KIE emits an alpha channel (measured across every render 2026-07-19 →
     * 2026-07-23: not one transparent pixel, `output_format: "png"` or not — see
     * `lib/media/output-format.ts`). This is the ONE transparency capability in KIE's entire catalog:
     * a search of their pricing feed for background / remove / matting / cutout / sticker / transparent
     * returns exactly this row. So a request for transparent art is priced as generate + cut out, and
     * without this row that request is REFUSED rather than silently delivered opaque.
     *
     * $0.005/image on KIE's feed (2026-07-23), flat — no resolution variants, hence the catch-all
     * `{}` options. ~2 credits at the current margin.
     */
    'recraft/remove-background': {
      kind: 'image',
      label: 'Recraft Remove Background (cut-out pass)',
      vendor: 'Recraft',
      unit: 'per_image',
      variants: [{ options: {}, usd: 0.005 }],
    },

    /* ---- video (jobs endpoint) ---- */

    /**
     * THE DEFAULT VIDEO MODEL. Per second; `mode` is the request field KIE's kling-3.0 input takes
     * (std→720P, pro→1080P, 4k→4K on the feed's resolution rows). 4K prices identically with or
     * without audio, so its variants omit `sound` — subset matching prices both.
     */
    'kling-3.0/video': {
      kind: 'video',
      label: 'Kling 3.0',
      vendor: 'Kling',
      unit: 'per_second',
      variants: [
        { options: { mode: 'std', sound: false }, usd: 0.07 },
        { options: { mode: 'std', sound: true }, usd: 0.1 },
        { options: { mode: 'pro', sound: false }, usd: 0.09 },
        { options: { mode: 'pro', sound: true }, usd: 0.135 },
        { options: { mode: '4K' }, usd: 0.335 },
      ],
    },

    /**
     * Kling 4.0 reference-to-video, per second on `resolution`. These are the feed's SDR rates with no
     * video input — the App Builder sends neither HDR nor a video (`dynamic_range: 'sdr'` is pinned in
     * the payload). // captured 2026-12-15
     */
    'kling-4.0/reference-to-video': {
      kind: 'video',
      label: 'Kling 4.0',
      vendor: 'Kling',
      unit: 'per_second',
      variants: [
        { options: { resolution: '720p' }, usd: 0.1425 },
        { options: { resolution: '1080p' }, usd: 0.2125 },
        { options: { resolution: '4k' }, usd: 0.495 },
      ],
    },

    /* Per video, not per second. Text-to-video and image-to-video slugs price identically. */
    'kling-2.6': {
      kind: 'video',
      label: 'Kling 2.6',
      vendor: 'Kling',
      unit: 'per_video',
      aliases: ['kling-2.6/text-to-video', 'kling-2.6/image-to-video'],
      variants: [
        { options: { durationSeconds: 5, sound: false }, usd: 0.275 },
        { options: { durationSeconds: 5, sound: true }, usd: 0.55 },
        { options: { durationSeconds: 10, sound: false }, usd: 0.55 },
        { options: { durationSeconds: 10, sound: true }, usd: 1.1 },
      ],
    },

    /*
     * `imageInput` distinguishes the feed's "no video input" (text-to-video) and "with video input"
     * (first-frame image supplied) rows — with-input is the CHEAPER of each pair on every row.
     */
    'bytedance/seedance-2': {
      kind: 'video',
      label: 'Seedance 2',
      vendor: 'ByteDance',
      unit: 'per_second',
      variants: [
        { options: { resolution: '480p', imageInput: false }, usd: 0.095 },
        { options: { resolution: '480p', imageInput: true }, usd: 0.057 },
        { options: { resolution: '720p', imageInput: false }, usd: 0.205 },
        { options: { resolution: '720p', imageInput: true }, usd: 0.125 },
        { options: { resolution: '1080p', imageInput: false }, usd: 0.51 },
        { options: { resolution: '1080p', imageInput: true }, usd: 0.31 },
        { options: { resolution: '4K', imageInput: false }, usd: 1.04 },
        { options: { resolution: '4K', imageInput: true }, usd: 0.64 },
      ],
    },

    'bytedance/seedance-2-fast': {
      kind: 'video',
      label: 'Seedance 2 Fast',
      vendor: 'ByteDance',
      unit: 'per_second',
      variants: [
        { options: { resolution: '480p', imageInput: false }, usd: 0.0775 },
        { options: { resolution: '480p', imageInput: true }, usd: 0.045 },
        { options: { resolution: '720p', imageInput: false }, usd: 0.165 },
        { options: { resolution: '720p', imageInput: true }, usd: 0.1 },
      ],
    },

    /**
     * Seedance 2.5 and 2.5 Flash, per second on `resolution`. The feed's "no video input" rates — the
     * App Builder never sends a video input, the convention the Seedance 2 rows above follow for
     * text/image-to-video. Flash renders 480p and 720p only. // captured 2026-12-15
     */
    'bytedance/seedance-2-5': {
      kind: 'video',
      label: 'Seedance 2.5',
      vendor: 'ByteDance',
      unit: 'per_second',
      variants: [
        { options: { resolution: '480p' }, usd: 0.14 },
        { options: { resolution: '720p' }, usd: 0.315 },
        { options: { resolution: '1080p' }, usd: 0.79 },
        { options: { resolution: '4K' }, usd: 1.255 },
      ],
    },

    'bytedance/seedance-2-5-flash': {
      kind: 'video',
      label: 'Seedance 2.5 Flash',
      vendor: 'ByteDance',
      unit: 'per_second',
      variants: [
        { options: { resolution: '480p' }, usd: 0.0925 },
        { options: { resolution: '720p' }, usd: 0.205 },
      ],
    },

    'bytedance/seedance-1.5-pro': {
      kind: 'video',
      label: 'Seedance 1.5 Pro',
      vendor: 'ByteDance',
      unit: 'per_second',
      variants: [
        { options: { resolution: '480p', sound: false }, usd: 0.00875 },
        { options: { resolution: '480p', sound: true }, usd: 0.0175 },
        { options: { resolution: '720p', sound: false }, usd: 0.0175 },
        { options: { resolution: '720p', sound: true }, usd: 0.035 },
        { options: { resolution: '1080p', sound: false }, usd: 0.0375 },
        { options: { resolution: '1080p', sound: true }, usd: 0.075 },
      ],
    },

    'grok-imagine-video-1-5-preview': {
      kind: 'video',
      label: 'Grok Imagine Video 1.5',
      vendor: 'Grok',
      unit: 'per_second',
      variants: [
        { options: { resolution: '480p' }, usd: 0.008 },
        { options: { resolution: '720p' }, usd: 0.015 },
      ],
    },

    /* ---- Google Veo 3.1 (dedicated `/api/v1/veo/generate` endpoint; per video, 4/6/8s) ---- */

    /*
     * kie retired `veo3` (Quality) and `veo3_fast` on 2026-12-09; Lite is the only Veo left
     * (the catalogue's `BAKED_RETIRED_MEDIA_MODELS` refuses the old ids before any debit). Text/image/reference generation
     * price identically per resolution, which is why the variants carry no generationType.
     */
    veo3_lite: {
      kind: 'video',
      label: 'Veo 3.1 Lite',
      vendor: 'Google',
      unit: 'per_video',
      variants: [
        { options: { resolution: '720p' }, usd: 0.15 },
        { options: { resolution: '1080p' }, usd: 0.175 },
        { options: { resolution: '4k' }, usd: 0.75 },
      ],
    },

    /* ---- audio (§4.16 `generate_sound`) ---- */

    /*
     * Suno prices sound effects and music per REQUEST, not per second — the feed rows are
     * "Suno / Generate sounds" $0.0125 and "Suno / Generate Music" $0.06 (captured 2026-09-30). The
     * Suno VERSION (V5, V5_5, …) is a request option and does not move the price, so there is one
     * variant per row rather than one per version.
     */
    'suno/generate-sounds': {
      kind: 'audio',
      label: 'Suno Sound Effects',
      vendor: 'Suno',
      unit: 'per_request',
      variants: [{ options: {}, usd: 0.0125 }],
    },

    'suno/generate-music': {
      kind: 'audio',
      label: 'Suno Music',
      vendor: 'Suno',
      unit: 'per_request',
      variants: [{ options: {}, usd: 0.06 }],
    },

    /* ElevenLabs is billed per 1,000 characters of the spoken text (feed, captured 2026-09-30). */
    'elevenlabs/text-to-speech-multilingual-v2': {
      kind: 'audio',
      label: 'ElevenLabs Multilingual v2',
      vendor: 'ElevenLabs',
      unit: 'per_1k_chars',
      variants: [{ options: {}, usd: 0.06 }],
    },

    'elevenlabs/text-to-speech-turbo-2-5': {
      kind: 'audio',
      label: 'ElevenLabs Turbo 2.5',
      vendor: 'ElevenLabs',
      unit: 'per_1k_chars',
      variants: [{ options: {}, usd: 0.03 }],
    },

    /* ElevenLabs v4 and v4 Turbo (new 2026-12-01; no `speed` / `style` inputs). // captured 2026-12-15 */
    'elevenlabs/text-to-speech-v4': {
      kind: 'audio',
      label: 'ElevenLabs v4',
      vendor: 'ElevenLabs',
      unit: 'per_1k_chars',
      variants: [{ options: {}, usd: 0.056 }],
    },

    'elevenlabs/text-to-speech-v4-turbo': {
      kind: 'audio',
      label: 'ElevenLabs v4 Turbo',
      vendor: 'ElevenLabs',
      unit: 'per_1k_chars',
      variants: [{ options: {}, usd: 0.028 }],
    },
  },

  /*
   * Web search (§4.2): a FLAT 10 credits per billable `web_search` call. A paid search runs ~$0.01–0.015
   * on SerpApi/Brave; at CREDIT_UNIT_COST_USD $0.01 / CREDIT_MARGIN 4.0 the cost-recovery figure is ~6
   * credits, so 10 is a round, margin-positive flat toll. Admin-adjustable in Settings → Admin →
   * Marketplace prices. Free providers (DuckDuckGo/SearXNG) never bill regardless of this number.
   */
  search: { creditsPerSearch: 10 },
};

/**
 * THE BAKED KIE LIST: the rows above with the baked catalogue fields attached by id
 * (`lib/media/baked-catalogue.ts`, `data-driven-media-model-catalogue` T3), in catalogue (panel) order.
 * Prices are untouched; only `catalogue` is added and the media rows are ordered as the panel lists them.
 */
export const BAKED_MARKET_PRICES: MarketPriceList = {
  ...BAKED_KIE_PRICE_ROWS,
  media: withBakedCatalogue('KIE', BAKED_KIE_PRICE_ROWS.media),
};
