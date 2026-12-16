/**
 * The media generation service (SPEC §4.16) — the money path for built-in image/video generation.
 *
 * The billing shape is the INVERSE of an LLM generation, and every rule here follows from that one
 * fact. An LLM generation's cost is unknowable up front, so the gate is a cheap balance check and
 * settlement records whatever reality cost, negative balance allowed (§4.6). A media render's cost
 * is EXACT before it runs (the Marketplace price list), so:
 *
 *   price → refuse-if-unpriced → anchor → DEBIT (refused on insufficient balance) → create KIE task
 *
 * The debit happens BEFORE any spend at KIE, may never overdraw (ledger reason 'media', migration
 * 0009), and a task that later fails auto-refunds exactly once. If we cannot price it, it does not
 * run — `lookupMediaPrice` has no most-expensive fallback on purpose (spec/billing.md).
 *
 * This module does no HTTP and no filesystem beyond its stores: routes own auth/ownership, the
 * `MediaProvider` seam owns the wire, which is what lets `media.spec.ts` drive every money rule
 * against fakes.
 */
import { createScopedLogger } from '~/utils/logger';
import { env } from '~/lib/.server/env';
import { configuredAppUrl } from '~/lib/.server/platform-urls';
import {
  KLING_3_DEFAULT_MODE,
  KLING_4_DEFAULT_RESOLUTION,
  soundEffectSeconds,
  soundKindForRole,
  soundModelsFor,
  type SoundKind,
} from '~/lib/media/provider-defaults';
import {
  bakedMediaCatalogue,
  checkMediaRequest,
  cutoutModelFor as catalogueCutoutModelFor,
  findCatalogueModel,
  type CatalogueModel,
  type MediaCatalogue,
} from '~/lib/media/media-catalogue';
import type { MediaOptionValue } from '~/lib/media/media-catalogue-types';
import type { WireFamilyId } from '~/lib/media/wire-families';
import { activeMediaCatalogue, loadActiveMediaCatalogue } from './active-catalogue';
import { dispatchMediaCreate } from './dispatch';
import { classifyCreateFailure, MediaCreateError } from './create-failure';
import { MEDIA_UNCONFIRMED_REASON } from './unconfirmed';
import { getMonitor } from '~/lib/.server/monitoring';
import { recordRefundOutcome } from '~/lib/.server/monitoring/paid-path-rates';
import { ALERT_SIGNALS } from '~/lib/.server/monitoring/events';
import { getLedger } from '~/lib/.server/billing/ledger';
import { getGenerationStore } from '~/lib/.server/billing/generations';
import { getBillingConfig, creditsForRawCost } from '~/lib/.server/billing/rates';
import { activeMarketPrices } from '~/lib/.server/billing/market-price-store';
import { lookupMediaPrice, findMediaModel, type MarketPriceList } from '~/lib/.server/billing/market-prices';
import type { ObjectStore } from '~/lib/.server/storage';
import {
  mediaProviderOf,
  retiredMediaGatewayError,
  type MediaEndpoint,
  type MediaProvider,
  type MediaProviderName,
  type MediaProviderResolver,
  type MediaTaskState,
} from './provider';
import {
  putMediaTask,
  getMediaTask,
  mediaTaskPrefix,
  mediaTaskTime,
  type MediaTaskRecord,
  type MediaTaskStatus,
} from './store';
import { clearUserWords, holdsUserWords, pricedOptions, slugOf, withoutUserWords } from './user-words';
import { cutoutRenderPrompt, resolveImageIntent, type ImageOutputFormat } from '~/lib/media/output-format';
import { cutoutModelFor, isRefusal, realizeImageDelivery, type ImageDelivery } from '~/lib/media/image-capabilities';
import { falDurationRefusal, falVideoFamilyFor, falWireDuration, SEEDREAM_IMAGE_SIZES } from '~/lib/media/fal-routes';

const logger = createScopedLogger('media-service');

/**
 * The cut-out model for a gateway — stage 2 of a transparent image (§4.16). Not a model anyone selects:
 * it takes an image URL, not a prompt, so naming ANY gateway's cut-out as a primary model is always a
 * mistake and is refused below BEFORE the debit rather than after a wasted render.
 *
 * Per gateway since fal joined (T4): KIE's `recraft/remove-background`, fal's
 * `fal-ai/bria/background/remove` — the catalogue's `cutout` role (`image-capabilities.ts`), which the
 * panel reads too.
 */
export { cutoutModelFor };

/**
 * The stage-2 create input for a gateway, or `null` when it has no cut-out pass.
 *
 * The cut-out model is the active catalogue's, else the baked one's — a task already PAID for as
 * transparent must still get its second stage when an operator later promotes a list without it (an
 * in-flight task settles exactly as before). Its body comes from its wire family (`BODY_BUILDERS`):
 * KIE's Recraft takes `{ image }` on `jobs` (byte-identical to the pre-T4 poll path), fal's Bria takes
 * `image_url` on its queue route.
 * @param provider - The gateway the task runs on.
 * @param renderUrl - Stage 1's result URL.
 * @param catalogue - The catalogue to take the cut-out model from (default: the gateway's active one).
 * @returns The endpoint, model and body of stage 2, or `null` when the gateway has no cut-out.
 */
export function cutoutTaskFor(
  provider: MediaProviderName,
  renderUrl: string,
  catalogue: MediaCatalogue = activeMediaCatalogue(provider),
): { endpoint: MediaEndpoint; model: string; payload: Record<string, unknown> } | null {
  const cutout = gatewayCutoutModel(provider, catalogue);

  if (!cutout) {
    return null;
  }

  const payload = CUTOUT_BODY_BUILDERS[cutout.family]?.(renderUrl);

  return payload ? { model: cutout.id, endpoint: cutout.endpoint, payload } : null;
}

/**
 * The cut-out model stage 2 of a transparent task runs on: the catalogue's, else the gateway's baked one.
 * @param provider - The gateway the task runs on.
 * @param catalogue - The catalogue to ask first (default: the gateway's active one).
 * @returns The cut-out entry, or `null` when the gateway has none at all.
 */
function gatewayCutoutModel(
  provider: MediaProviderName,
  catalogue: MediaCatalogue = activeMediaCatalogue(provider),
): CatalogueModel | null {
  return catalogueCutoutModelFor(catalogue) ?? catalogueCutoutModelFor(bakedMediaCatalogue(provider));
}

/**
 * Stage 2's body per cut-out wire family. Only the cut-out families answer; a cut-out row naming any
 * other family is a catalogue the validator already refuses, and it gets no stage 2.
 */
const CUTOUT_BODY_BUILDERS: Readonly<Partial<Record<WireFamilyId, (renderUrl: string) => Record<string, unknown>>>> = {
  'kie-cutout-recraft': (renderUrl) => ({ image: renderUrl }),
  'fal-cutout': (renderUrl) => ({ image_url: renderUrl }),
};

/**
 * Recraft's input limits (their docs): ≤5MB, ≤16MP, ≤4096px on a side, ≥256px.
 *
 * Only the dimension cap can be violated by a request we would otherwise accept — a 4K nano-banana
 * render is 5504×3072. Refused UP FRONT in the quote so the panel says so before spending, instead of
 * paying for a render whose cut-out then fails and refunds.
 */
const CUTOUT_MAX_RESOLUTION_NOTE = '4K is too large for the cut-out pass (it caps at 4096px a side) — use 2K or 1K.';

/**
 * What a finished task IS — images, video clips and now sound (§4.16 `generate_sound`).
 *
 * One alias rather than the literal union repeated across the quote, the started task and the stored
 * record: those three must agree, and three hand-written copies is how they stop agreeing.
 */
export type MediaTaskKind = 'image' | 'video' | 'audio';

/**
 * Where KIE posts a finished Suno MUSIC job.
 *
 * 🔴 **Music, and only music, requires a callback URL KIE can reach** — their Suno music API rejects a
 * request without one even though we poll for the result and never read the callback (D7: the route is
 * a 200 no-op; polling stays the only source of truth). So this is a precondition of the REQUEST, not
 * a delivery mechanism, which is why a music request with no resolvable URL is refused in the QUOTE —
 * before any debit — rather than failing at KIE after the user has been charged.
 *
 * Effects and speech never send one: a callback configured for music must not be attached to jobs that
 * did not ask for it.
 *
 * ⚠️ A LOOPBACK OR PRIVATE ADDRESS IS REFUSED, not accepted. `http://localhost:5173/...` parses as a
 * perfectly valid http URL, so a parse-only check would let a dev machine's `APP_URL` through — and
 * the request would then be DEBITED and handed to KIE with a callback nobody outside this machine can
 * reach. Refusing costs nothing; accepting spends the user's credits on a request that cannot be
 * delivered. "Can KIE reach it" is the actual question, and an unroutable host is the one case we can
 * answer without asking.
 */
function resolveMediaCallbackUrl(context: unknown): string | null {
  const explicit = env(context, 'MEDIA_CALLBACK_URL')?.trim();
  const appUrl = configuredAppUrl(context);
  const candidate = explicit || (appUrl ? `${appUrl}/api/media/kie-callback` : '');

  if (!candidate) {
    return null;
  }

  try {
    const url = new URL(candidate);

    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null;
    }

    return isPubliclyRoutableHost(url.hostname) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Loopback, link-local, CGNAT and the RFC1918 ranges — hosts no external service can call back to. */
function isPubliclyRoutableHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') {
    return false;
  }

  // `::ffff:127.0.0.1` is the same unroutable host wearing a v6 spelling.
  const mapped = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  const ipv4 = (mapped?.[1] ?? host).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);

  if (!ipv4) {
    // A name we cannot classify is assumed routable — DNS is not ours to resolve here.
    return !host.startsWith('fc') && !host.startsWith('fd') && !host.startsWith('fe80:');
  }

  const [a, b] = ipv4.slice(1).map(Number);

  return !(
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export class MediaRefusedError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = 'MediaRefusedError';
    this.statusCode = statusCode;
  }
}

export interface MediaRequest {
  model: string;
  prompt: string;

  /** Request options — the SAME record prices the task and shapes the provider payload. */
  options: Record<string, string | number | boolean>;
  durationSeconds?: number;
}

export interface MediaQuote {
  /**
   * Canonical priced model id (aliases resolved) — and, for a transparent request, the model that
   * will ACTUALLY be called.
   *
   * 🔴 On a gateway whose alpha lives in a different model than the one asked for, this reports the
   * substitute. It drives the generations anchor and the ledger note, so
   * the swap is billed against the model that ran and is visible on the button — never silent.
   */
  model: string;
  kind: MediaTaskKind;

  /** The TOTAL raw cost — render plus the cut-out pass when there is one. What credits derive from. */
  usd: number;
  credits: number;

  /** How this image is delivered (which model, alpha strategy, formats). Images only. */
  delivery?: ImageDelivery;

  /**
   * The options the price was looked up with and the payload must be built from.
   *
   * The two must be the SAME record or a render is billed for one configuration and asked for
   * another — the invariant that already binds the delivery decision, extended to the options,
   * because a gateway with its own vocabulary (e.g. one pricing on `quality` where KIE prices on `resolution`) needs
   * them normalised once rather than at each call site.
   *
   * ⚠️ IMAGES ONLY, strictly. A video quote returns the caller's record unchanged: `durationSeconds`
   * is merged in for variant MATCHING (`lookupOptions`) but is its own field on the request and the
   * record, so duplicating it here would be a second copy of one fact rather than a normalisation.
   */
  options: Record<string, string | number | boolean>;

  /** The cut-out pass's own raw cost, for the admin/step log. Present only when `delivery.cutout`. */
  cutoutUsd?: number;

  /**
   * The length the price was looked up with, when the QUOTE resolved one the caller did not state — a
   * fal sound effect with no duration, priced per second at the gateway's default length.
   *
   * 🔴 The payload and the stored record take THIS value, never re-resolve it: a per-second price
   * quoted for 5 seconds and a body sent with fal's own choice of length is a clip billed for a length
   * nobody asked for. Absent means "the request's own `durationSeconds`".
   */
  durationSeconds?: number;
}

/**
 * Price a request against the ACTIVE list, or refuse. The one pricing door — start uses exactly this,
 * so the number the UI showed on the button is the number the ledger debits.
 *
 * A transparent image is priced as ONE task with TWO stages: the render plus the cut-out. Both are
 * quoted here and debited together, because the user asked for one asset and a half-delivered
 * transparent image (an opaque render, cut-out skipped) is the silent failure this whole pipeline
 * exists to remove.
 *
 * 🔴 EVERY REFUSAL HERE IS BEFORE THE DEBIT. `startMediaTask` calls this before it writes the generations
 * row or touches the ledger, so a throw from anywhere in this function costs the user nothing.
 * @param request - The request to price.
 * @param mediaProvider - The gateway whose list prices it (required, see below).
 * @param context - The request's load context (billing config, callback URL).
 * @param catalogue - The gateway's resolved catalogue. Defaults to the active one as last loaded
 *   (`activeMediaCatalogue`); a doorway that can await should pass `loadActiveMediaCatalogue`'s result so
 *   a model whose test render passed in the last minute is seen.
 * @param list - The price list to quote from. Defaults to the gateway's ACTIVE list; only the admin test
 *   render (`test-render.ts`) passes a DRAFT, so an unpromoted row is priced through this same door.
 * @returns The quote.
 * @throws {MediaRefusedError} When the model or its options cannot run, or cannot be priced.
 */
export function quoteMediaRequest(
  request: MediaRequest,
  mediaProvider: MediaProviderName,
  context?: unknown,
  catalogue: MediaCatalogue = activeMediaCatalogue(mediaProvider),

  /*
   * 🔴 THE MEDIA PROVIDER'S OWN LIST, AND THE PROVIDER PARAMETER IS REQUIRED AND SECOND ON PURPOSE.
   *
   * Prices are per gateway. A default here — 'KIE', or worse "whichever list was loaded last" —
   * would price a fal render off KIE's rows the day a caller forgot to pass it: the wrong number
   * on the Generate button, the wrong debit in the ledger, and nothing to throw. Putting it before
   * the optional `context` makes every call site state it, so the compiler enumerates the work
   * instead of a reviewer having to.
   */
  list: MarketPriceList = activeMarketPrices(mediaProvider),
): MediaQuote {
  /*
   * 🔴 THE CATALOGUE DECIDES FIRST (FR7, FR11) — before the price list is even consulted. A retired id
   * is refused with the catalogue's message (an operator-promoted list written before kie retired Veo 3
   * still PRICES it); a hidden model (untested, no catalogue fields, unknown family) is refused rather
   * than sent a guessed body (§8f.2); and an option outside what the model offers is refused on BOTH
   * gateways. Only new work comes through here: a record already in flight polls, delivers or refunds.
   */
  const entry = requireCatalogueEntry(catalogue, request);

  if (entry.role === 'cutout') {
    throw new MediaRefusedError(
      `"${request.model.trim()}" is the automatic cut-out pass, not a model you generate with — it takes an ` +
        'image, not a prompt. Ask for transparency instead (transparent: true) and it runs by itself.',
    );
  }

  /*
   * 🔴 KIND FIRST, and from the REQUESTED model.
   *
   * Everything below the image branch is image machinery — the alpha intent, the model substitution,
   * the cut-out chain — and running any of it against a video request would let a prompt that happens
   * to say "logo" resolve a video to an image model. `findMediaModel` is a pure lookup and takes no
   * position on options, so it can answer "what kind of thing is this" before anything is priced.
   */
  const requested = findMediaModel(list, request.model);

  if (!requested) {
    throw new MediaRefusedError(unpricedMessage(list, request));
  }

  const pricing: QuotePricing = { list, catalogue, entry, mediaProvider, config: getBillingConfig(context) };

  /*
   * 🔴 AUDIO BEFORE THE VIDEO FALLTHROUGH. That branch is `kind !== 'image'`, so a sound row reaching
   * it would be priced correctly and then labelled `kind: 'video'` — an `.mp4` destination path for
   * MP3 bytes, the panel counting it as a clip, and the file proxy defaulting its content type to
   * `video/mp4`. Billed right, delivered wrong, nothing thrown.
   */
  if (requested.pricing.kind === 'audio') {
    return quoteSound(request, pricing, context);
  }

  if (requested.pricing.kind !== 'image') {
    return quoteVideo(request, pricing);
  }

  return quoteImage(request, pricing);
}

/** What every branch of the quote prices against. */
interface QuotePricing {
  /** The gateway's active price list. */
  list: MarketPriceList;

  /** The gateway's resolved catalogue. */
  catalogue: MediaCatalogue;

  /** The catalogue entry of the requested model. */
  entry: CatalogueModel;

  /** The gateway. */
  mediaProvider: MediaProviderName;

  /** The billing configuration credits are derived with. */
  config: ReturnType<typeof getBillingConfig>;
}

/**
 * The catalogue entry a request names, or a refusal before any debit: unknown, hidden, retired, or an
 * option the model does not offer (`checkMediaRequest`, whose message names the offered values).
 * @param catalogue - The gateway's resolved catalogue.
 * @param request - The request.
 * @returns The visible entry.
 * @throws {MediaRefusedError} When the catalogue refuses the request.
 */
function requireCatalogueEntry(catalogue: MediaCatalogue, request: MediaRequest): CatalogueModel {
  const refusal = checkMediaRequest(catalogue, request.model, request.options, request.durationSeconds);

  if (refusal) {
    throw new MediaRefusedError(refusal);
  }

  const entry = findCatalogueModel(catalogue, request.model);

  if (!entry) {
    // `checkMediaRequest` refuses every id it cannot find, so this is a programming error.
    throw new MediaRefusedError(`"${request.model.trim()}" is not in the ${catalogue.provider} media catalogue.`);
  }

  return entry;
}

/** A sound request's quote — effects, music and speech. */
function quoteSound(request: MediaRequest, pricing: QuotePricing, context: unknown): MediaQuote {
  const { list, entry, mediaProvider, config } = pricing;
  const soundKind = soundKindForRole(entry.role) ?? 'sound_effect';
  const options = { ...request.options };

  if (soundKind === 'music' && MUSIC_NEEDS_CALLBACK[mediaProvider]) {
    const callbackUrl = resolveMediaCallbackUrl(context);

    if (!callbackUrl) {
      throw new MediaRefusedError(
        "Music generation needs a PUBLICLY REACHABLE callback URL — KIE's Suno music API rejects a " +
          'request without one, even though we poll for the result. Set MEDIA_CALLBACK_URL (or ' +
          'APP_URL) to an address KIE can reach from the internet; localhost and private addresses ' +
          'are refused here rather than charged for. Sound effects and speech need no callback.',
      );
    }

    options.callbackUrl = callbackUrl;
  }

  /*
   * 🔴 ONE RESOLVER FOR THE LENGTH: the request's, else the catalogue default. fal prices effects PER
   * SECOND, and a request with no length cannot be priced — so the default is applied HERE, and the
   * payload and the record take it from the quote. KIE's effects have no length control (no default)
   * and pass through unchanged.
   */
  const durationSeconds =
    soundKind === 'sound_effect'
      ? (request.durationSeconds ?? numberDefault(entry, 'durationSeconds'))
      : request.durationSeconds;
  const soundRequest = { ...request, durationSeconds };

  const price = lookupMediaPrice(list, {
    model: request.model,
    options: lookupOptions(soundRequest),
    durationSeconds,

    // Speech is billed per 1,000 characters of what it will SPEAK, which is the prompt verbatim.
    textChars: request.prompt?.length ?? 0,
  });

  if (!price) {
    throw new MediaRefusedError(unpricedMessage(list, soundRequest));
  }

  return {
    model: price.model,
    kind: 'audio',
    usd: price.usd,
    credits: creditsForRawCost(price.usd, config),
    options,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
  };
}

/** A video request's quote — general and Google video alike. */
function quoteVideo(request: MediaRequest, pricing: QuotePricing): MediaQuote {
  const { list, entry, config } = pricing;

  /*
   * Normalised per wire family like the image options — fal prices Kling and Veo on `generate_audio`
   * where KIE prices on `sound`. KIE passes through UNCHANGED.
   */
  const options = videoPriceOptions(entry, request.options);
  const videoRequest = { ...request, options };
  const videoPrice = lookupMediaPrice(list, {
    model: request.model,
    options: lookupOptions(videoRequest),
    durationSeconds: request.durationSeconds,
  });

  if (!videoPrice) {
    throw new MediaRefusedError(unpricedMessage(list, videoRequest));
  }

  refuseUnsendableLength(entry, request.durationSeconds);

  return {
    model: videoPrice.model,
    kind: 'video',
    usd: videoPrice.usd,
    credits: creditsForRawCost(videoPrice.usd, config),
    options,
  };
}

/** An image request's quote — opaque, natively transparent, or rendered and cut out (two stages). */
function quoteImage(request: MediaRequest, pricing: QuotePricing): MediaQuote {
  const { list, catalogue, mediaProvider, config } = pricing;

  /*
   * 🔴 THE REALIZATION IS DECIDED BEFORE THE PRICE, because it can CHANGE the model (FR9): a
   * transparent request renders on the first native-alpha model the active catalogue shows, in list
   * order; else on the requested model plus the gateway's priced cut-out pass; else it is refused.
   * Whichever model runs is the model priced — pricing the requested model and then calling a
   * different one is the priced-but-not-listed mis-bill wearing media clothes.
   */
  const intent = resolveImageIntent(imageHints(request));
  const cutout = catalogueCutoutModelFor(catalogue);
  const cutoutPrice = cutout ? lookupMediaPrice(list, { model: cutout.id, options: {} }) : null;
  const realized = realizeImageDelivery({
    provider: mediaProvider,
    model: request.model,
    wantsAlpha: intent.wantsAlpha,
    explicitFormat: intent.format,
    cutoutAvailable: cutoutPrice !== null,
    isPriced: (model) => findMediaModel(list, model) !== null,
    catalogue,
  });

  /*
   * Refuse BEFORE the debit and never downgrade. A transparent request served opaque delivers exactly
   * what the user paid extra not to get, and reports success while doing it — the §4.16 failure that
   * shipped a logo with a grey box behind it.
   */
  if (isRefusal(realized)) {
    throw new MediaRefusedError(realized.refused);
  }

  const options = providerImageOptions(request, mediaProvider);
  const price = lookupMediaPrice(list, { model: realized.model, options });

  if (!price) {
    throw new MediaRefusedError(unpricedMessage(list, { ...request, model: realized.model, options }));
  }

  const kind = 'image' as const;
  const delivery = withFixedRenderFormat(catalogue, { ...realized, model: price.model });

  if (!delivery.cutout) {
    return {
      model: price.model,
      kind,
      usd: price.usd,
      credits: creditsForRawCost(price.usd, config),
      delivery,
      options,
    };
  }

  if (String(request.options.resolution ?? '').toUpperCase() === '4K') {
    throw new MediaRefusedError(CUTOUT_MAX_RESOLUTION_NOTE);
  }

  /*
   * Refuse, never silently degrade. Unreachable while `cutoutAvailable` is derived from this same
   * price, and kept because dropping the cut-out would deliver an OPAQUE image against a request for a
   * transparent one — the failure that shipped a logo with a checkerboard baked into it.
   */
  if (!cutout || !cutoutPrice) {
    throw new MediaRefusedError(
      'Transparent images need the cut-out pass, which is not in the active Marketplace price list, so it ' +
        'cannot be billed. Add that row in Settings → Admin → Marketplace prices, or generate this image ' +
        'opaque (transparent: false).',
    );
  }

  const usd = price.usd + cutoutPrice.usd;

  return {
    model: price.model,
    kind,
    usd,
    credits: creditsForRawCost(usd, config),
    delivery,
    cutoutUsd: cutoutPrice.usd,
    options,
  };
}

/**
 * 🔴 DURATION PARTICIPATES IN VARIANT MATCHING — it is an OPTION, not just a multiplier.
 *
 * `kling-2.6` prices per (durationSeconds, sound): all four of its variants are keyed on the duration,
 * so a lookup that passes `options` raw matches none of them and the quote REFUSES a model the panel
 * and the `generate_video` tool both offer. That is exactly what happened when T8's rewrite dropped
 * this helper — every `kling-2.6` render became unquotable on KIE with the whole suite green, because
 * `market-prices.spec.ts` tests `lookupMediaPrice` directly with the duration already merged in and
 * `media.spec.ts` only ever drove `kling-3.0`, which is keyed on `mode`.
 *
 * The separate `durationSeconds` argument is what MULTIPLIES a `per_second` price. Both are needed and
 * they are not the same thing.
 */
function lookupOptions(request: MediaRequest): Record<string, string | number | boolean> {
  return request.durationSeconds !== undefined
    ? { ...request.options, durationSeconds: request.durationSeconds }
    : request.options;
}

/** What the intent decision is read from — one place, so no call site invents a different question. */
function imageHints(request: MediaRequest) {
  return {
    explicitFormat: request.options.outputFormat as string | undefined,
    transparent: request.options.transparent as boolean | string | undefined,
    fileName: (request as { fileName?: string }).fileName,
    prompt: request.prompt,
  };
}

/**
 * The gateways price images on DIFFERENT option vocabularies, and this is the one translation.
 *
 * KIE and fal both price images on `resolution` (1K/2K/4K) today, so this passes through; it stays a
 * per-gateway switch because a gateway with its own vocabulary must normalise here — once, into the
 * record the quote carries — so the price lookup and the provider payload never ask for different
 * things.
 */
function providerImageOptions(
  request: MediaRequest,
  mediaProvider: MediaProviderName,
): Record<string, string | number | boolean> {
  switch (mediaProvider) {
    case 'KIE':
    case 'FAL':
      // Both price images on `resolution` (fal's Nano Banana rows are keyed 1K/2K/4K, like KIE's).
      return request.options;

    default: {
      const unreachable: never = mediaProvider;
      throw new MediaRefusedError(`Unknown media provider: ${String(unreachable)}`, 503);
    }
  }
}

/** The request options a video row is priced on, folded into the record that also builds its body. */
type VideoOptions = Record<string, string | number | boolean>;

/**
 * The video twin of `providerImageOptions` — the one translation into the vocabulary a wire family's
 * VIDEO rows are priced on, keyed by FAMILY so a new model of a known family gets it with no code.
 * A family absent here (every KIE video family) passes its options through unchanged.
 *
 *  - fal Kling and Veo price on `generate_audio` (the tools and the panel say `sound`) — and fal
 *    DEFAULTS it to TRUE on the wire, so it is always stated, from the catalogue default when unset:
 *    an unstated value would render audio the user was not charged for;
 *  - fal Grok prices on `resolution` and has no audio switch; an unstated resolution takes the
 *    catalogue default (`720p`, fal's own), so the row priced is the clip rendered.
 */
const VIDEO_PRICE_OPTIONS: Readonly<
  Partial<Record<WireFamilyId, (entry: CatalogueModel, options: VideoOptions) => VideoOptions>>
> = {
  'fal-video-kling': withStatedAudio,
  'fal-video-veo': withStatedAudio,
  'fal-video-grok': (entry, options) => ({
    ...options,
    resolution: str(options.resolution, stringDefault(entry, 'resolution', FAL_GROK_DEFAULT_RESOLUTION)),
  }),
};

/** fal Grok's own resolution when neither the request nor the catalogue names one. */
const FAL_GROK_DEFAULT_RESOLUTION = '720p';

/** fal's audio switch, always stated (see `VIDEO_PRICE_OPTIONS`). */
function withStatedAudio(entry: CatalogueModel, options: VideoOptions): VideoOptions {
  const audio = options.generate_audio ?? options.sound ?? entry.defaults.sound ?? false;

  return { ...options, generate_audio: Boolean(audio) };
}

/** A video request's priced options for its wire family. */
function videoPriceOptions(entry: CatalogueModel, options: VideoOptions): VideoOptions {
  return VIDEO_PRICE_OPTIONS[entry.family]?.(entry, options) ?? options;
}

/** A catalogue default as a string, or the fallback when the model sets none. */
function stringDefault(entry: CatalogueModel, key: string, fallback: string): string {
  const value: MediaOptionValue | undefined = entry.defaults[key];

  return typeof value === 'string' && value ? value : fallback;
}

/** A catalogue default as a number, or `undefined` when the model sets none. */
function numberDefault(entry: CatalogueModel, key: string): number | undefined {
  const value: MediaOptionValue | undefined = entry.defaults[key];

  return typeof value === 'number' ? value : undefined;
}

/**
 * Does this gateway's MUSIC route need a publicly reachable callback URL (`resolveMediaCallbackUrl`)?
 *
 * KIE's Suno music API rejects a request without one even though we poll; fal's queue is polled and
 * needs none. A table, never a provider-name check: a gateway added to `MediaProviderName` must answer
 * here or fail to compile, rather than silently inheriting a refusal that names KIE.
 */
const MUSIC_NEEDS_CALLBACK: Record<MediaProviderName, boolean> = {
  KIE: true,
  FAL: false,
};

/**
 * Refuse, BEFORE the debit, a clip length the model's wire cannot express exactly. The catalogue's
 * offers are checked first; this guards a promoted row whose offered length its family's wire still
 * cannot send (fal's Veo takes `"4s"`/`"6s"`/`"8s"` only) — it would otherwise be debited and then
 * refused at the gateway, or rounded to a length that was not billed.
 * @param entry - The model's catalogue entry.
 * @param durationSeconds - The requested length, or `undefined` for the catalogue default.
 * @throws {MediaRefusedError} When the length cannot be sent.
 */
function refuseUnsendableLength(entry: CatalogueModel, durationSeconds?: number): void {
  const videoFamily = falVideoFamilyFor(entry.family);

  if (!videoFamily) {
    return;
  }

  const seconds = durationSeconds ?? numberDefault(entry, 'durationSeconds');
  const refusal = seconds === undefined ? null : falDurationRefusal(entry.id, videoFamily, seconds);

  if (refusal) {
    throw new MediaRefusedError(refusal);
  }
}

/**
 * A model that renders in ONE format (no `output_format` input — Seedream 4.5 on fal returns PNG) has
 * that format applied to the delivery decision, so the file is named for the bytes it will contain.
 * A cut-out still ends as PNG; only what stage 1 renders changes. Keyed by wire family: the format is
 * a property of the body, not of the id.
 */
const FIXED_RENDER_FORMAT: Readonly<Partial<Record<WireFamilyId, 'png'>>> = {
  'fal-image-seedream': 'png',
};

function withFixedRenderFormat(catalogue: MediaCatalogue, delivery: ImageDelivery): ImageDelivery {
  const family = findCatalogueModel(catalogue, delivery.model)?.family;
  const fixed = family ? FIXED_RENDER_FORMAT[family] : undefined;

  return fixed ? { ...delivery, renderFormat: fixed, finalFormat: delivery.cutout ? 'png' : fixed } : delivery;
}

function unpricedMessage(list: MarketPriceList, request: MediaRequest): string {
  const found = findMediaModel(list, request.model);

  if (!found) {
    return (
      `"${request.model}" is not in the Marketplace price list, so it cannot run — an unpriced render ` +
      `cannot be billed. Available media models: ${Object.keys(list.media).join(', ') || '(none)'}.`
    );
  }

  const needsDuration = found.pricing.unit === 'per_second' && !request.durationSeconds;

  if (needsDuration) {
    return `"${found.id}" is priced per second, so durationSeconds is required to price the render.`;
  }

  if (found.pricing.unit === 'per_1k_chars' && !request.prompt?.trim()) {
    return `"${found.id}" is priced per 1,000 characters, so the text to speak is required to price it.`;
  }

  return (
    `No priced variant of "${found.id}" matches ${JSON.stringify(request.options)}. ` +
    `Priced variants: ${found.pricing.variants.map((v) => JSON.stringify(v.options)).join(', ')}.`
  );
}

export interface StartMediaInput extends MediaRequest {
  userId: string;
  projectId: string;

  /** Optional caller-preferred file name (sanitised); the service derives the rest of the path. */
  fileName?: string;

  provider: MediaProvider;
  objectStore: ObjectStore;
  context?: unknown;
}

export interface StartedMediaTask {
  taskId: string;
  destPath: string;
  credits: number;
  usd: number;
  model: string;
  kind: MediaTaskKind;
}

export async function startMediaTask(input: StartMediaInput): Promise<StartedMediaTask> {
  /*
   * The provider comes off the INSTANCE, not off config: `startMediaTask` is handed the client the
   * caller resolved, and stamping the record from anything else would let the two disagree — a task
   * created on one gateway and labelled as another is a task nothing can poll.
   */
  const mediaProvider = input.provider.name;

  /*
   * The catalogue is LOADED here (the price list and the admin test records, each behind its 60 s cache),
   * so a model whose test render just passed is seen, and the quote and the body read one catalogue.
   */
  const catalogue = await loadActiveMediaCatalogue(mediaProvider, input.context);

  if (!input.prompt?.trim()) {
    throw new MediaRefusedError('A prompt is required to generate media.');
  }

  /*
   * 🔴 THE QUOTE IS THE LAST THING BEFORE THE MONEY MOVES. Every catalogue refusal (unknown, hidden,
   * retired, an option not offered) and every price refusal is raised inside it — before the generations
   * row below and before the ledger debit — so a refused request never costs a credit.
   */
  const quote = quoteMediaRequest(input, mediaProvider, input.context, catalogue);
  const entry = findCatalogueModel(catalogue, quote.model);

  if (!entry) {
    // The quote resolved `quote.model` from this catalogue, so this is a programming error — still pre-debit.
    throw new MediaRefusedError(`internal: "${quote.model}" was quoted but is not in the ${mediaProvider} catalogue.`);
  }

  const config = getBillingConfig(input.context);
  const ledger = getLedger(input.context);
  const id = `med_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const destPath = deriveDestPath(quote.kind, input, id, quote.delivery);

  /*
   * The FK anchor, before the debit — `credit_ledger.generation_id` references `generations(id)`
   * (the same rule `settleGeneration` documents: without the row, Postgres rejects the debit and the
   * catch would read as "insufficient credits" to the user while actually being a bug of ours).
   */
  await getGenerationStore(input.context).upsert({
    id,
    userId: input.userId,
    projectId: input.projectId,
    model: quote.model,

    // The gateway that will actually be billed — what the §4.10 margin report attributes spend by.
    provider: mediaProvider,
    creditsCharged: quote.credits,
    rawCostUsd: quote.usd,
    status: 'running',
  });

  /*
   * DEBIT BEFORE SPEND — the defining difference from LLM settlement. reason 'media' may never
   * overdraw (migration 0009): with billing enforced, an insufficient balance throws here and the
   * KIE task is never created. Unmetered mode (beta/local) records the debit when the balance
   * covers it and otherwise charges nothing — it must not block, and it must not overdraw either.
   */
  let debited = 0;

  try {
    await ledger.append({
      userId: input.userId,
      delta: -quote.credits,
      reason: 'media',
      generationId: id,

      /* The ledger is append-only, so the user's words (song lyrics) never go into it. */
      note: `${quote.model}: ${quote.kind} (${JSON.stringify(pricedOptions(input.options)).slice(0, 120)})`,
    });
    debited = quote.credits;
  } catch (error) {
    if (config.enforced) {
      throw new MediaRefusedError(
        `Not enough credits: this ${quote.kind} costs ${quote.credits} credits. Add credits to generate it.`,
        402,
      );
    }

    logger.warn(`Unmetered media task ${id} not debited (${(error as Error).message}) — proceeding.`);
  }

  let kieTaskId: string;

  /* The row every later status write carries, so a status change never zeroes the money columns. */
  const row: MediaRowFacts = {
    id,
    userId: input.userId,
    projectId: input.projectId,
    model: quote.model,
    provider: mediaProvider,
    credits: debited,
    usd: quote.usd,
  };

  try {
    /*
     * The payload is built BEFORE the dispatch, so a throw here is certainly pre-send (`not-sent` → refund)
     * and never read as a create the provider might have accepted.
     */
    let payload: Record<string, unknown>;

    try {
      payload = buildProviderPayload(
        quote.model,
        { ...input, options: quote.options, durationSeconds: quote.durationSeconds ?? input.durationSeconds },
        quote.delivery,
        mediaProvider,
        catalogue,
      );
    } catch (error) {
      throw new MediaCreateError(`the request could not be built: ${(error as Error).message}`, 'not-sent');
    }

    /*
     * 🔴 THROUGH THE QUEUE (`dispatch.ts`): one render dispatched at a time, spaced. The debit above has
     * already happened, so a retry here NEVER re-debits — and since D9 the queue retries only a create that
     * certainly did not start, so a retry can never be an un-debited duplicate either.
     */
    kieTaskId = await dispatchMediaCreate(id, () =>
      input.provider.create({
        endpoint: entry.endpoint,
        model: quote.model,
        payload,
      }),
    );
  } catch (error) {
    const failure = classifyCreateFailure(error);

    /* What is STORED about the failure. The answer to the person who sent the prompt stays verbatim. */
    const storedReason = withoutUserWords((error as Error)?.message ?? String(error), input);

    /*
     * 🔴 AMBIGUOUS — NEVER REFUNDED (no-unbilled-usage D9). A timeout, a reset after send or a 5xx says
     * nothing about whether the provider accepted the render; if it did, it is rendering and billed to US.
     * Refunding it gave the user a free render; the old dispatch then RETRIED it, starting a second one
     * nobody paid for. The debit stands, the task is `unknown`, and an admin reconciles it (no gateway we use
     * can be asked about a create it never named — there is no idempotency key on either).
     */
    if (failure.outcome === 'ambiguous') {
      await holdUnconfirmedMedia(input, row, { quote, endpoint: entry.endpoint, destPath }, storedReason);

      throw new MediaRefusedError(
        `${mediaProvider} did not confirm the render (${(error as Error)?.message ?? 'no answer'}). It may still ` +
          `be rendering, so its ${debited} credits are held until it is reconciled — do not retry this request.`,
        502,
      );
    }

    // The task never started, so the money comes straight back and the anchor says failed.
    await refundMediaTask(
      input.userId,
      id,
      debited,

      // Named by GATEWAY, never hardcoded: this string is the ledger note on a real refund.
      `${mediaProvider} refused the task: ${storedReason}`,
      input.context,
    );
    await writeMediaRow(input.context, row, 'failed', { error: storedReason });

    recordRefundOutcome(getMonitor(input.context), 'media', true);

    throw new MediaRefusedError(`The provider refused the render: ${(error as Error).message}`, 502);
  }

  const now = new Date().toISOString();
  const record: MediaTaskRecord = {
    id,
    projectId: input.projectId,
    userId: input.userId,
    kind: quote.kind,
    provider: mediaProvider,

    // Persisted: the poll path reads THIS, so a later catalogue change never re-routes a task in flight.
    endpoint: entry.endpoint,
    model: quote.model,
    prompt: input.prompt,

    /*
     * The NORMALISED options — the exact record the price was looked up with and the payload was
     * built from, not the caller's raw one. A record that stores what was asked for while having been
     * billed for something else is how a task becomes unauditable.
     */
    options: quote.options,

    // The length that was BILLED — the quote's resolution of it, when the caller stated none.
    durationSeconds: quote.durationSeconds ?? input.durationSeconds,
    destPath,
    usd: quote.usd,
    credits: debited,
    status: 'pending',
    kieTaskId,

    /*
     * A cut-out task is born in stage 'render'. The poll path chains stage 2 when this is set — and
     * it is stored rather than re-derived, so a price-list change mid-render can never make a task
     * that was PAID for as transparent finish as an opaque one.
     */
    ...(quote.delivery?.cutout
      ? { cutout: true as const, stage: 'render' as const, cutoutCredits: cutoutShare(quote, debited, config) }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  /*
   * 🔴 THE TASK RECORD IS THE ONLY THING THAT CAN EVER FINISH THIS RENDER.
   *
   * By this line the user has been DEBITED and the provider is rendering — on OUR account. The record is
   * what the poll route reads to deliver the bytes and what the failure path reads to refund.
   *
   * no-unbilled-usage D9: a failed save used to REFUND — but the render it could no longer track was still
   * running and still billed to us, so every object-store hiccup handed out a free render. Now the save is
   * retried (bounded); if it still cannot land, the debit STANDS and the generations row is marked
   * unconfirmed with the provider's task id, so an admin can find the render and reconcile it. Said out loud
   * either way — never the silent fifth terminal state (`spec/fail-loud.md`).
   */
  const saveError = await saveTaskRecordWithRetry(input.objectStore, record);

  if (saveError) {
    const message = `the render started (provider task ${kieTaskId}) but its task record could not be stored: ${saveError}`;
    logger.error(`Media task ${id} untracked — ${message}`);

    await markMediaUnconfirmed(input.context, row, message);
    recordRefundOutcome(getMonitor(input.context), 'media', false);

    throw new MediaRefusedError(
      `The render started but could not be tracked, so it cannot be delivered automatically. Its ${debited} ` +
        'credits are held until it is reconciled — do not retry this request.',
      500,
    );
  }

  logger.info(
    `Media task ${id} started: ${quote.model}${quote.delivery?.cutout ? ' + cut-out' : ''} ` +
      `(${debited} credits, $${quote.usd})`,
  );

  return { taskId: id, destPath, credits: debited, usd: quote.usd, model: quote.model, kind: quote.kind };
}

/*
 * Poll serialisation: two concurrent polls of the same task must not both observe 'pending → failed'
 * and refund twice. Chained per-task promises make the read-check-write sections run one at a time.
 */
const pollChains = new Map<string, Promise<unknown>>();

async function serialised<T>(taskId: string, work: () => Promise<T>): Promise<T> {
  const previous = pollChains.get(taskId) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.catch(() => undefined);
  pollChains.set(taskId, tail);

  try {
    return await run;
  } finally {
    if (pollChains.get(taskId) === tail) {
      pollChains.delete(taskId);
    }
  }
}

export interface PollMediaInput {
  projectId: string;
  taskId: string;

  /**
   * 🔴 A RESOLVER, NOT A PROVIDER. The gateway is read off the RECORD — see `store.ts`'s `provider`
   * field. A caller that handed in an instance would be handing in "whoever is configured right
   * now", which is a different fact from "whoever is rendering this", and the two diverge for
   * exactly as long as a render takes.
   */
  resolveProvider: MediaProviderResolver;

  objectStore: ObjectStore;
  context?: unknown;
}

/**
 * Advance a task by asking its provider once. Terminal states are sticky; the failure path refunds
 * EXACTLY once (the `refunded` latch on the record, inside the per-task serialisation).
 */
export async function pollMediaTask(input: PollMediaInput): Promise<MediaTaskRecord | null> {
  return serialised(input.taskId, async () => {
    const record = await getMediaTask(input.objectStore, input.projectId, input.taskId);

    if (!record || record.status !== 'pending') {
      return record;
    }

    /*
     * 🔴 A task on a RETIRED gateway is never sent anywhere: no client is resolved, so neither the
     * retired gateway nor KIE (the unknown-name fallback) is asked about it. It takes the ordinary
     * failure path below, so the `refunded` latch refunds it exactly once.
     */
    const retired = retiredMediaGatewayError(record);
    const provider = retired ? null : input.resolveProvider(mediaProviderOf(record));

    let state: MediaTaskState;

    if (retired || !provider) {
      state = { state: 'failed', error: retired ?? 'internal: no media provider for this task' };
    } else {
      try {
        state = await provider.query(record.endpoint, record.kieTaskId);
      } catch (error) {
        // A flaky poll is NOT a failed render — stay pending; the next poll asks again.
        logger.warn(`Poll for ${record.id} failed transiently: ${(error as Error).message}`);
        return record;
      }
    }

    if (state.state === 'pending') {
      return record;
    }

    const updated: MediaTaskRecord = { ...record, updatedAt: new Date().toISOString() };

    if (state.state === 'succeeded') {
      /*
       * STAGE 1 DONE, CUT-OUT STILL OWED. The render is opaque — handing it over now would deliver
       * exactly the thing the user paid extra NOT to get, and would report success while doing it.
       * So chain stage 2 and stay `pending`: the client is already polling, the credits are already
       * debited, and nothing else in the pipeline needs to know there were two calls.
       */
      if (record.cutout && record.stage === 'render') {
        try {
          /*
           * The cut-out for THE TASK'S gateway (the same provider this poll resolved from the record),
           * never the configured one. A gateway with no cut-out cannot have stamped `cutout: true` —
           * but if a record ever claims it, that is a refusal to start stage 2, refunded below, never a
           * quiet delivery of the opaque render.
           */
          const cutoutTask = cutoutTaskFor(mediaProviderOf(record), state.resultUrl);

          if (!cutoutTask || !provider) {
            throw new Error(`${mediaProviderOf(record)} has no cut-out pass`);
          }

          const cutoutTaskId = await provider.create(cutoutTask);

          updated.stage = 'cutout';
          updated.renderUrl = state.resultUrl;
          updated.kieTaskId = cutoutTaskId;
          await putMediaTask(input.objectStore, updated);

          logger.info(`Media task ${record.id}: render done, cut-out task ${cutoutTaskId} started`);

          return updated;
        } catch (error) {
          /*
           * The cut-out could not start. The USER asked for a transparent asset and is not getting one, so
           * the task FAILS — the opaque render is never delivered in its place (§4.16: refuse, never
           * downgrade).
           *
           * 🔴 But stage 1 RENDERED, and the provider billed US for it (no-unbilled-usage D9). Refunding the
           * whole task — what this did — absorbed that render. DECISION (D9, owner rule "we never eat the
           * cost"): refund ONLY the cut-out stage's share; stage 1's charge stands, and the message says so.
           */
          const message = withoutUserWords(`the cut-out pass could not start: ${(error as Error).message}`, record);
          const share = cutoutShareForRecord(record, input.context);

          logger.error(
            `Media task ${record.id} ${message} — DECISION: refunding the cut-out share (${share} of ` +
              `${record.credits} credits); the rendered stage's charge stands`,
          );

          updated.status = 'failed';
          updated.error =
            share > 0
              ? `${message} (the cut-out's ${share} credits were refunded; the completed render's ` +
                `${record.credits - share} credits stand)`
              : message;

          if (!record.refunded && share > 0) {
            await refundMediaTask(record.userId, record.id, share, message, input.context);
            updated.refunded = true;
            updated.refundedCredits = share;
          }

          await writeMediaRow(input.context, rowOf(record), 'failed', {
            error: message,
            creditsCharged: Math.max(0, record.credits - share),
          });
          await putMediaTask(input.objectStore, updated);
          recordRefundOutcome(getMonitor(input.context), 'media', share > 0);

          return updated;
        }
      }

      updated.status = 'succeeded';
      updated.resultUrl = state.resultUrl;
      await writeMediaRow(input.context, rowOf(record), 'completed');
    } else {
      const reason = withoutUserWords(state.error, record);

      updated.status = 'failed';
      updated.error = reason;

      if (!record.refunded && record.credits > 0) {
        await refundMediaTask(record.userId, record.id, record.credits, reason, input.context);
        updated.refunded = true;
      }

      await writeMediaRow(input.context, rowOf(record), 'failed', { error: reason });
    }

    await putMediaTask(input.objectStore, updated);

    /*
     * One media task reaching a TERMINAL state is one unit of paid work, so this is where the refund
     * rate gets both its numerator and its denominator (`spec/fail-loud.md` Stage C). Recorded here
     * rather than inside `refundMediaTask`, which only ever sees the failures — a window fed only its
     * numerator sits at 100% and alerts on the first refund.
     *
     * Reaching this line IS the terminal check — the two non-terminal outcomes (a still-pending render
     * and the mid-flight cut-out chain) both return earlier, and the compiler agrees: `updated.status`
     * narrows to `'succeeded' | 'failed'` here. Counting a cut-out's stage 1 would double-count the
     * same asset when stage 2 lands.
     */
    recordRefundOutcome(getMonitor(input.context), 'media', updated.status === 'failed');

    return updated;
  });
}

/*
 * ---------------------------------------------------------------------------------------------
 * Letting go of the user's words (local-project-creator T7)
 * ---------------------------------------------------------------------------------------------
 */

export interface ConfirmMediaDeliveryInput {
  projectId: string;
  taskId: string;
  objectStore: ObjectStore;
}

/** `delivered` — the words are gone (now or earlier). `not-ready` — there is no finished render to have saved. */
export type MediaDeliveryOutcome = { state: 'delivered' } | { state: 'not-ready'; status: MediaTaskStatus };

/**
 * The browser has CHECKED that this render's file is saved on the user's side, so the server forgets what the
 * user wrote. Nothing else may call this: a download is not a save, and a render that never reached the user
 * keeps its record whole so it can still be collected or refunded.
 *
 * Repeating it changes nothing. It shares the poll's per-task queue, so it can never overwrite a state or a
 * refund latch a poll is writing.
 * @returns The outcome, or null when the project has no such task.
 */
export async function confirmMediaDelivery(input: ConfirmMediaDeliveryInput): Promise<MediaDeliveryOutcome | null> {
  return serialised(input.taskId, async () => {
    const record = await getMediaTask(input.objectStore, input.projectId, input.taskId);

    if (!record) {
      return null;
    }

    if (record.status !== 'succeeded') {
      return { state: 'not-ready', status: record.status };
    }

    if (!record.deliveredAt || holdsUserWords(record)) {
      const now = new Date().toISOString();

      await putMediaTask(input.objectStore, {
        ...clearUserWords(record),
        deliveredAt: record.deliveredAt ?? now,
        updatedAt: now,
      });
    }

    return { state: 'delivered' };
  });
}

/**
 * How long the server may hold the words of a render nobody confirmed. Well past the life of a gateway's own
 * copy (about 3 days for an image, 14 for a video), after which there is nothing left to collect.
 */
export const MEDIA_WORDS_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Records one visit may read, so opening a project with a long history stays quick. */
const OLD_RECORDS_PER_VISIT = 25;

/** Old records already known to hold no words, so later visits move on to the next ones. */
const emptiedRecords = new WeakMap<ObjectStore, Set<string>>();

/**
 * Clears the words of this project's renders older than `MEDIA_WORDS_KEEP_MS`: failed ones, and ones whose
 * file the user removed or never collected, which no browser will ever confirm. Runs when the project's renders
 * are listed. Only the words go — a record's state, price, provider task and refund latch stay as they were, so
 * a render still pending after all that time can still be polled and refunded.
 * @returns How many records were cleared.
 */
export async function clearOldMediaWords(input: {
  projectId: string;
  objectStore: ObjectStore;
  now?: number;
}): Promise<number> {
  const { projectId, objectStore } = input;
  const oldest = (input.now ?? Date.now()) - MEDIA_WORDS_KEEP_MS;
  const emptied = emptiedRecords.get(objectStore) ?? new Set<string>();

  emptiedRecords.set(objectStore, emptied);

  const prefix = mediaTaskPrefix(projectId);
  const candidates = (await objectStore.list(prefix))
    .filter((object) => !emptied.has(object.key) && mediaTaskTime(object) < oldest)
    .slice(0, OLD_RECORDS_PER_VISIT);
  let cleared = 0;

  for (const { key } of candidates) {
    const taskId = key.slice(prefix.length).replace(/\.json$/, '');

    await serialised(taskId, async () => {
      const record = await getMediaTask(objectStore, projectId, taskId);

      if (record && holdsUserWords(record)) {
        await putMediaTask(objectStore, { ...clearUserWords(record), updatedAt: new Date().toISOString() });
        cleared++;
      }

      emptied.add(key);
    });
  }

  return cleared;
}

/*
 * ---------------------------------------------------------------------------------------------
 * no-unbilled-usage D9 — the media row, unconfirmed creates, record-save retry, the cut-out share
 * ---------------------------------------------------------------------------------------------
 */

/** What every status write of a media task's `generations` row carries. */
interface MediaRowFacts {
  id: string;
  userId: string;
  projectId: string;
  model: string;
  provider: string;
  credits: number;
  usd: number;
}

function rowOf(record: MediaTaskRecord): MediaRowFacts {
  return {
    id: record.id,
    userId: record.userId,
    projectId: record.projectId,
    model: record.model,

    /* The stamped name, never `mediaProviderOf` — that throws for a retired gateway, whose rows still close. */
    provider: record.provider ?? 'KIE',
    credits: record.credits,
    usd: record.usd,
  };
}

export { MEDIA_UNCONFIRMED_REASON };

/**
 * Write a media row's status WITH its money columns. 🔴 A bare `{ id, userId, model, status }` upsert is a
 * full-row write on Postgres (`input_tokens: row.promptTokens ?? 0`, `credits_charged: … ?? 0`), so every
 * media status change used to ZERO the row's credits and raw cost — which is why the Admin media spend read
 * low on production. Never throws: a status write must not undo the money that already moved.
 */
async function writeMediaRow(
  context: unknown,
  row: MediaRowFacts,
  status: 'completed' | 'failed' | 'interrupted',
  extra: { error?: string; finishReason?: string; creditsCharged?: number } = {},
): Promise<void> {
  await getGenerationStore(context)
    .upsert({
      id: row.id,
      userId: row.userId,
      projectId: row.projectId,
      model: row.model,
      provider: row.provider,
      creditsCharged: extra.creditsCharged ?? row.credits,
      rawCostUsd: row.usd,
      status,
      ...(extra.error ? { error: extra.error.slice(0, 500) } : {}),
      ...(extra.finishReason ? { finishReason: extra.finishReason } : {}),
    })
    .catch((error) => logger.error(`Media row ${row.id} → ${status} not recorded: ${(error as Error)?.message}`));
}

/**
 * The row of a render we may be paying for but cannot track: `interrupted` (billed, never refunded — the
 * sweep's word for it) with `finishReason: media-unconfirmed`, which is what the Admin report lists. Alerted,
 * because only an operator can reconcile it.
 */
async function markMediaUnconfirmed(context: unknown, row: MediaRowFacts, message: string): Promise<void> {
  await writeMediaRow(context, row, 'interrupted', { error: message, finishReason: MEDIA_UNCONFIRMED_REASON });

  getMonitor(context).alert(
    ALERT_SIGNALS.LEDGER_INTEGRITY,
    `Media task ${row.id} is unconfirmed — ${message}. Its ${row.credits} credits are held (not refunded); ` +
      'reconcile it against the provider (Admin → Usage → unconfirmed media).',
    {
      severity: 'warning',
      scope: 'media-unconfirmed',
      userId: row.userId,
      tags: { mediaId: row.id, credits: row.credits },
    },
  );
}

/** An ambiguous create: the debit stands, the task is stored `unknown` (best-effort), the row is unconfirmed. */
async function holdUnconfirmedMedia(
  input: StartMediaInput,
  row: MediaRowFacts,
  task: { quote: MediaQuote; endpoint: MediaEndpoint; destPath: string },
  reason: string,
): Promise<void> {
  const { quote, endpoint, destPath } = task;
  const message = `the create was not confirmed — the render may have started: ${reason}`;

  logger.error(`Media task ${row.id}: ${message} — DECISION: no refund, no retry; held as unknown`);

  const now = new Date().toISOString();

  await putMediaTask(input.objectStore, {
    id: row.id,
    projectId: input.projectId,
    userId: input.userId,
    kind: quote.kind,
    provider: input.provider.name,
    endpoint,
    model: quote.model,
    prompt: input.prompt,
    options: quote.options,
    durationSeconds: quote.durationSeconds ?? input.durationSeconds,
    destPath,
    usd: quote.usd,
    credits: row.credits,
    status: 'unknown',
    kieTaskId: '',
    error: message.slice(0, 500),
    createdAt: now,
    updatedAt: now,
  }).catch((error) =>
    logger.error(`Media task ${row.id}: the unknown record was not stored: ${(error as Error)?.message}`),
  );

  await markMediaUnconfirmed(input.context, row, message);
  recordRefundOutcome(getMonitor(input.context), 'media', false);
}

/** Backoff before the 2nd and 3rd record-save attempts. */
export const MEDIA_RECORD_SAVE_DELAYS_MS = [250, 1_000];

let recordSaveDelays: readonly number[] = MEDIA_RECORD_SAVE_DELAYS_MS;

/** Tests only: no real sleeps between record-save attempts. */
export function setMediaRecordSaveDelaysForTests(delays?: readonly number[]): void {
  recordSaveDelays = delays ?? MEDIA_RECORD_SAVE_DELAYS_MS;
}

/** Store the task record, retrying a transient store failure. Returns the last error message, or null. */
async function saveTaskRecordWithRetry(store: ObjectStore, record: MediaTaskRecord): Promise<string | null> {
  let last = '';

  for (let attempt = 0; attempt <= recordSaveDelays.length; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, recordSaveDelays[attempt - 1]));
    }

    try {
      await putMediaTask(store, record);
      return null;
    } catch (error) {
      last = (error as Error)?.message ?? String(error);
      logger.warn(`Media task ${record.id}: record save attempt ${attempt + 1} failed: ${last}`);
    }
  }

  return last;
}

/**
 * The cut-out stage's share of a transparent render's debit: the total less what the render alone would
 * have cost. Zero when nothing was debited (unmetered). Fixed at creation (`cutoutCredits`).
 */
function cutoutShare(quote: MediaQuote, debited: number, config: ReturnType<typeof getBillingConfig>): number {
  if (debited <= 0 || !quote.cutoutUsd) {
    return 0;
  }

  const renderCredits = creditsForRawCost(Math.max(0, quote.usd - quote.cutoutUsd), config);

  return Math.min(debited, Math.max(0, quote.credits - renderCredits));
}

/**
 * The share for a record — its stored `cutoutCredits`, or for a record written before that field, the
 * cut-out row's price in the active list (capped at the debit). Never more than was debited.
 */
function cutoutShareForRecord(record: MediaTaskRecord, context: unknown): number {
  if (record.credits <= 0) {
    return 0;
  }

  if (typeof record.cutoutCredits === 'number' && Number.isFinite(record.cutoutCredits)) {
    return Math.min(record.credits, Math.max(0, record.cutoutCredits));
  }

  try {
    const provider = mediaProviderOf(record);
    const model = gatewayCutoutModel(provider)?.id;
    const price = model ? lookupMediaPrice(activeMarketPrices(provider), { model, options: {} }) : null;

    if (price) {
      return Math.min(record.credits, creditsForRawCost(price.usd, getBillingConfig(context)));
    }
  } catch (error) {
    logger.warn(`Media task ${record.id}: cut-out share not derivable: ${(error as Error)?.message}`);
  }

  /* Unknowable share on a legacy record: refund the whole task (the pre-D9 rule) rather than nothing. */
  return record.credits;
}

/** The compensating row (§4.6 "failed generations auto-refund" — same rule, media flavour). */
async function refundMediaTask(
  userId: string,
  mediaId: string,
  credits: number,
  reason: string,
  context?: unknown,
): Promise<void> {
  if (credits <= 0) {
    return;
  }

  try {
    await getLedger(context).append({
      userId,
      delta: credits,
      reason: 'refund',
      generationId: mediaId,
      note: `media refund: ${reason.slice(0, 200)}`,
    });
    logger.info(`Refunded ${credits} credits to ${userId} for failed media task ${mediaId}`);
  } catch (error) {
    // The user paid for a render they never got. Nothing downstream can see this — so alert (rule 4).
    logger.error(`FAILED TO REFUND media task ${mediaId}: ${(error as Error).message}`);
    getMonitor(context).alert(
      ALERT_SIGNALS.LEDGER_INTEGRITY,
      `Refund of ${credits} credits for failed media task ${mediaId} did NOT land — the user is still ` +
        `charged for a render they did not get: ${(error as Error).message}`,
      { severity: 'critical', scope: 'media-refund', userId, tags: { mediaId, credits } },
    );
  }
}

/**
 * A finished render's bytes, fetched by THE TASK'S provider (never the configured one).
 *
 * The file route used to import KIE's `downloadResult` directly, which was invisible as a coupling
 * until a second gateway existed — polling would have become provider-aware while downloading
 * silently stayed on KIE, so a fal task's URL would be fetched with KIE's handling.
 */
export async function downloadMediaResult(
  record: Pick<MediaTaskRecord, 'id' | 'provider' | 'resultUrl'>,
  resolveProvider: MediaProviderResolver,
): Promise<Response> {
  if (!record.resultUrl) {
    throw new MediaRefusedError('That render has no result URL yet.', 409);
  }

  // Never fetched from a retired gateway's storage — nor through KIE's downloader in its place.
  const retired = retiredMediaGatewayError(record);

  if (retired) {
    throw new MediaRefusedError(
      `${record.provider} is no longer a media gateway; its renders cannot be downloaded.`,
      410,
    );
  }

  return resolveProvider(mediaProviderOf(record)).download(record.resultUrl);
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * Provider payloads — ported from the MCP wire reference (`temp/kie-image-mcp`)
 * ------------------------------------------------------------------------------------------------
 */

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback;
}

/**
 * 🔴 THE REALIZATION IS PASSED IN, NEVER RE-DERIVED.
 *
 * The payload builder and the destination path used to fall back to computing the delivery decision
 * themselves when none was handed to them. That was survivable while the decision depended only on
 * the request — three call sites, one pure function, same answer. It stopped being survivable when
 * the decision started depending on the GATEWAY: a re-derivation here has no provider to consult, so
 * it would silently answer the KIE question on a fal task, and the file would be billed as one
 * thing, written as another and referenced as a third.
 *
 * So there is no fallback. An image with no delivery decision is a programming error and says so.
 */
function requireDelivery(delivery: ImageDelivery | undefined, model: string): ImageDelivery {
  if (!delivery) {
    throw new Error(`internal: image request for "${model}" reached the wire with no delivery decision`);
  }

  return delivery;
}

/**
 * Shape the createTask body for a priced request. The SAME `options` record that priced the task
 * feeds this, so the price lookup and the payload can never disagree about what was asked for.
 *
 * 🔴 THE WIRE FAMILY CHOOSES THE BODY, NEVER THE ID (FR5). The model's catalogue entry names its family
 * and `BODY_BUILDERS` maps every family to exactly one builder, so a new id declared in a known family
 * (`kling-4.1/video` as `kie-video-kling-4`) gets exactly that family's body, and an id the catalogue
 * does not show gets NO body — it never falls through to an older family's shape by prefix.
 *
 * v1 is prompt-only (no reference-image uploads); the fields are additive when that lands.
 * @param model - The priced model id the body is sent for (the quote's `model`).
 * @param request - The request, with the quote's normalised options.
 * @param delivery - The image delivery decision (images only, from the quote).
 * @param mediaProvider - The gateway the task is created on.
 * @param catalogue - The catalogue the model's family is read from (default: the gateway's active one).
 * @returns The gateway's create body.
 * @throws {Error} When the model is not in the catalogue, or its family cannot build this request —
 *   a programming error raised before anything is sent, so the debit is refunded.
 */
export function buildProviderPayload(
  model: string,
  request: MediaRequest,
  delivery?: ImageDelivery,
  mediaProvider: MediaProviderName = 'KIE',
  catalogue: MediaCatalogue = activeMediaCatalogue(mediaProvider),
): Record<string, unknown> {
  const entry = findCatalogueModel(catalogue, model);

  if (!entry) {
    // The quote refuses a model the catalogue does not show before the debit, so reaching here is a bug.
    throw new Error(`internal: "${model}" reached the wire but is not in the ${mediaProvider} media catalogue`);
  }

  return BODY_BUILDERS[entry.family]({ entry, model, request, delivery });
}

/** Everything a body builder may read. */
interface BodyInput {
  /** The model's catalogue entry: its family chose the builder, its defaults fill options left unset. */
  entry: CatalogueModel;

  /** The priced model id the body is sent for. */
  model: string;

  /** The request, with the quote's normalised options. */
  request: MediaRequest;

  /** The image delivery decision, for image families. */
  delivery?: ImageDelivery;
}

/** Builds one wire family's create body. */
type BodyBuilder = (input: BodyInput) => Record<string, unknown>;

/** The clip length a KIE or fal non-Veo video takes when neither the request nor the catalogue names one. */
const DEFAULT_CLIP_SECONDS = 5;

/** Veo's clip length when neither the request nor the catalogue names one. */
const DEFAULT_VEO_SECONDS = 8;

/** The aspect ratio every body falls back to. */
const DEFAULT_ASPECT_RATIO = '16:9';

/** The video resolution Veo, Seedance and Grok fall back to. */
const DEFAULT_VIDEO_RESOLUTION = '720p';

/** The image resolution every image body falls back to. */
const DEFAULT_IMAGE_RESOLUTION = '2K';

/** A request's clip length, else the catalogue default, else the family's fallback. */
function clipSeconds({ entry, request }: BodyInput, fallback: number): number {
  return request.durationSeconds ?? numberDefault(entry, 'durationSeconds') ?? fallback;
}

/**
 * Every wire family's body builder. A `Record` over `WireFamilyId`, so a family added to the registry
 * without a builder does not compile — the one place a new body is a code change (D3).
 */
const BODY_BUILDERS: Readonly<Record<WireFamilyId, BodyBuilder>> = {
  'kie-image-nano-legacy': (input) => buildKieImagePayload(input, LEGACY_IMAGE_FAMILY),
  'kie-image-nano-3': (input) => buildKieImagePayload(input, NANO_3_IMAGE_FAMILY),
  'kie-image-seedream-5-5': (input) => buildKieImagePayload(input, SEEDREAM_5_5_IMAGE_FAMILY),
  'kie-image-flux-3': (input) => buildKieImagePayload(input, FLUX_3_IMAGE_FAMILY),
  'kie-video-kling-2': buildKling2Payload,
  'kie-video-kling-3': buildKling3Payload,
  'kie-video-kling-4': buildKling4Payload,
  'kie-video-seedance': buildSeedancePayload,
  'kie-video-grok': buildKieGrokPayload,
  'kie-video-veo': buildKieVeoPayload,
  'kie-speech-elevenlabs': ({ model, request }) => buildSoundPayload('speech', model, request),
  'kie-sound-suno-effects': ({ model, request }) => buildSoundPayload('sound_effect', model, request),
  'kie-music-suno': ({ model, request }) => buildSoundPayload('music', model, request),
  'kie-cutout-recraft': refuseCutoutPayload,
  'fal-image-nano': buildFalNanoPayload,
  'fal-image-seedream': buildFalSeedreamPayload,
  'fal-video-kling': buildFalVideoPayload,
  'fal-video-veo': buildFalVideoPayload,
  'fal-video-grok': buildFalVideoPayload,
  'fal-sound-effect': buildFalEffectPayload,
  'fal-speech': buildFalSpeechPayload,
  'fal-music-minimax': buildFalMusicPayload,
  'fal-cutout': refuseCutoutPayload,
};

/** A cut-out model is stage 2 of a transparent image (`cutoutTaskFor`), never a primary request. */
function refuseCutoutPayload({ model }: BodyInput): never {
  throw new Error(`internal: the cut-out "${model}" is not a model a request is built for`);
}

/** KIE Veo (`kie-video-veo`, the `veo` route): the model id travels in the body. */
function buildKieVeoPayload(input: BodyInput): Record<string, unknown> {
  const { entry, model, request } = input;
  const options = request.options;

  return {
    prompt: request.prompt,
    model,
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    resolution: str(options.resolution, stringDefault(entry, 'resolution', DEFAULT_VIDEO_RESOLUTION)),
    duration: clipSeconds(input, DEFAULT_VEO_SECONDS),
    enableTranslation: true,
  };
}

/** Kling 3.0 (`kie-video-kling-3`): a STRING duration and a quality `mode`. */
function buildKling3Payload(input: BodyInput): Record<string, unknown> {
  const { entry, request } = input;
  const options = request.options;

  return {
    prompt: request.prompt,
    sound: Boolean(options.sound ?? false),
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    duration: String(clipSeconds(input, DEFAULT_CLIP_SECONDS)),

    // The catalogue default — the one the tool and the panel state (the builder once said 'pro' while they said 'std').
    mode: str(options.mode, stringDefault(entry, 'mode', KLING_3_DEFAULT_MODE)),
    multi_shots: false,
  };
}

/**
 * Kling 4.0 reference-to-video (`kie-video-kling-4`): an INTEGER `duration` (3-30), and `dynamic_range`
 * pinned to `sdr` because the SDR rate is the only one the price list carries — an HDR clip would be
 * billed as SDR.
 */
function buildKling4Payload(input: BodyInput): Record<string, unknown> {
  const { entry, request } = input;
  const options = request.options;

  return {
    prompt: request.prompt,
    duration: Math.round(clipSeconds(input, DEFAULT_CLIP_SECONDS)),
    resolution: str(options.resolution, stringDefault(entry, 'resolution', KLING_4_DEFAULT_RESOLUTION)),
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    dynamic_range: 'sdr',
  };
}

/** Kling 2.x (`kie-video-kling-2`): a STRING duration and the audio switch. */
function buildKling2Payload(input: BodyInput): Record<string, unknown> {
  const options = input.request.options;

  return {
    prompt: input.request.prompt,
    sound: Boolean(options.sound ?? false),
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    duration: String(clipSeconds(input, DEFAULT_CLIP_SECONDS)),
  };
}

/** Seedance (`kie-video-seedance`): an integer duration, `generate_audio`, and a resolution only when named. */
function buildSeedancePayload(input: BodyInput): Record<string, unknown> {
  const options = input.request.options;

  return {
    prompt: input.request.prompt,
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    duration: clipSeconds(input, DEFAULT_CLIP_SECONDS),
    generate_audio: Boolean(options.sound ?? false),
    ...(options.resolution ? { resolution: str(options.resolution, DEFAULT_VIDEO_RESOLUTION) } : {}),
  };
}

/** Grok Imagine on KIE (`kie-video-grok`): an integer duration and a resolution only when named. */
function buildKieGrokPayload(input: BodyInput): Record<string, unknown> {
  const options = input.request.options;

  return {
    prompt: input.request.prompt,
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    duration: clipSeconds(input, DEFAULT_CLIP_SECONDS),
    ...(options.resolution ? { resolution: str(options.resolution, DEFAULT_VIDEO_RESOLUTION) } : {}),
  };
}

/**
 * How one KIE image family's createTask `input` is spoken (D8). The family on the model's catalogue
 * row picks one of these, so the row that priced the render is the row that shapes its body.
 */
interface KieImageFamily {
  /** The wire field the priced `resolution` option is sent as (Seedream 5.5 calls it `size`). */
  resolutionField: 'resolution' | 'size';

  /** Sends Nano Banana's `image_input: []` (reference images; v1 is prompt-only). */
  sendsImageInput: boolean;

  /** Accepts `background: "transparent"` — must agree with the catalogue's `nativeAlpha` capability. */
  acceptsBackground: boolean;

  /** How each render format is spelled on the wire (Seedream 5.5 and Flux 3 say `jpeg`, never `jpg`). */
  formatSpelling: Readonly<Record<ImageOutputFormat, string>>;
}

/** `kie-image-nano-legacy`: Nano Banana 2 / Pro / 2 Lite, Seedream 5 Pro, Flux 2 — the body KIE has always been sent. */
const LEGACY_IMAGE_FAMILY: KieImageFamily = {
  resolutionField: 'resolution',
  sendsImageInput: true,
  acceptsBackground: false,
  formatSpelling: { png: 'png', jpg: 'jpg' },
};

/** `kie-image-nano-3`: Nano Banana's body plus native `background`. */
const NANO_3_IMAGE_FAMILY: KieImageFamily = {
  resolutionField: 'resolution',
  sendsImageInput: true,
  acceptsBackground: true,
  formatSpelling: { png: 'png', jpg: 'jpg' },
};

/** `kie-image-seedream-5-5`: `size` for the resolution, `jpeg`, native `background`, no reference images. */
const SEEDREAM_5_5_IMAGE_FAMILY: KieImageFamily = {
  resolutionField: 'size',
  sendsImageInput: false,
  acceptsBackground: true,
  formatSpelling: { png: 'png', jpg: 'jpeg' },
};

/** `kie-image-flux-3`: `jpeg`, no reference images, no `background`. */
const FLUX_3_IMAGE_FAMILY: KieImageFamily = {
  resolutionField: 'resolution',
  sendsImageInput: false,
  acceptsBackground: false,
  formatSpelling: { png: 'png', jpg: 'jpeg' },
};

/**
 * A KIE image createTask `input`. The family decides the field names; the delivery decides the prompt,
 * the format and whether `background` is sent.
 *
 * 🔴 A native-transparent delivery on a family that takes no `background` is a programming error and
 * THROWS (pre-send, so the debit is refunded) — sending the render without it would deliver an opaque
 * image against a paid-for transparent one, the §4.16 failure this pipeline exists to prevent.
 */
function buildKieImagePayload(
  { model, request, delivery }: BodyInput,
  family: KieImageFamily,
): Record<string, unknown> {
  const options = request.options;
  const image = requireDelivery(delivery, model);

  if (image.background && !family.acceptsBackground) {
    throw new Error(`internal: "${model}" takes no background field but was asked for native transparency`);
  }

  return {
    /*
     * A cut-out render gets a flat-backdrop directive appended. Without it the model paints its own
     * idea of transparency — a checkerboard — into the artwork, which a background remover then has
     * to guess about (this logo genuinely contains a checkered-flag ribbon).
     */
    prompt: image.cutout ? cutoutRenderPrompt(request.prompt) : request.prompt,
    ...(family.sendsImageInput ? { image_input: [] } : {}),
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    [family.resolutionField]: str(options.resolution, DEFAULT_IMAGE_RESOLUTION),

    /*
     * `renderFormat`, NOT the final format: a cut-out renders as jpg (Recraft caps its input at 5MB,
     * which a 2K PNG blows) and becomes a PNG in stage 2. A native render is png with real alpha.
     */
    output_format: family.formatSpelling[image.renderFormat],
    ...(image.background ? { background: image.background } : {}),
  };
}

/**
 * KIE's three sound bodies (§4.16), ported from the owner's `kie-sound` MCP.
 *
 * The options are already validated — `validateSoundRequest` (agent/media-tools) and the Media panel
 * are the two doors, and both run it — so this only SHAPES them. Fields are omitted when unset rather
 * than sent as defaults, because Suno and ElevenLabs both treat an explicit null as a value.
 *
 * ⚠️ `model` here is the Suno VERSION (`V5`), not the priced model id (`suno/generate-sounds`). The
 * two are different facts and the wire wants the version; the ledger wants the id.
 */
function buildSoundPayload(kind: SoundKind, model: string, request: MediaRequest): Record<string, unknown> {
  const o = request.options;
  const optional = (key: string, as: 'string' | 'number' | 'boolean') =>
    o[key] !== undefined && typeof o[key] === as ? o[key] : undefined;

  if (kind === 'speech') {
    // The jobs envelope adds `{ model, input }` around this — see `KieMediaProvider.create`.
    const input: Record<string, unknown> = {
      text: request.prompt,
      voice: str(o.voice, DEFAULT_SPEECH_VOICE),
    };

    /* ElevenLabs v4 has no `speed` / `style` input; the validator refuses them, and they are never sent. */
    const withoutSpeedOrStyle = soundModelsFor('KIE')?.speechWithoutSpeedOrStyle.includes(model) ?? false;

    for (const [option, apiField] of [
      ['stability', 'stability'],
      ['similarityBoost', 'similarity_boost'],
      ['speechStyle', 'style'],
      ['speed', 'speed'],
      ['languageCode', 'language_code'],
    ] as const) {
      const value = o[option];
      const unsupported = withoutSpeedOrStyle && (option === 'speed' || option === 'speechStyle');

      if (value !== undefined && !unsupported) {
        input[apiField] = value;
      }
    }

    return input;
  }

  if (kind === 'sound_effect') {
    return {
      prompt: request.prompt,
      model: str(o.sunoModel, 'V5'),
      soundLoop: Boolean(o.loop ?? false),
      ...(optional('tempo', 'number') !== undefined ? { soundTempo: o.tempo } : {}),
      ...(optional('key', 'string') !== undefined ? { soundKey: o.key } : {}),
    };
  }

  const customMode = Boolean(o.customMode ?? false);

  return {
    prompt: request.prompt,
    model: str(o.sunoModel, 'V5'),
    customMode,
    instrumental: Boolean(o.instrumental ?? true),
    ...(customMode && o.style !== undefined ? { style: o.style } : {}),
    ...(customMode && o.title !== undefined ? { title: o.title } : {}),
    ...(customMode && o.negativeTags !== undefined ? { negativeTags: o.negativeTags } : {}),
    ...(customMode && o.vocalGender !== undefined ? { vocalGender: o.vocalGender } : {}),
    ...(customMode && o.duration !== undefined ? { duration: o.duration } : {}),

    // Resolved in the quote, BEFORE the debit — a music request without one never gets this far.
    callBackUrl: o.callbackUrl,
  };
}

/** KIE's documented default ElevenLabs voice ("James") — the MCP's default, kept. */
const DEFAULT_SPEECH_VOICE = 'EkK5I93UQWFDigLMpZcX';

/*
 * fal's request bodies (`_specs/media-gateways_plan.md` T3), one builder per fal wire family — built
 * from each model's documented input (`https://fal.ai/models/<id>/llms.txt`).
 *
 * ⚠️ `sync_mode` is never set (the client strips it too): it returns the file inline as a data URI,
 * which the queue/poll/download path cannot deliver.
 *
 * Video options arrive NORMALISED by `VIDEO_PRICE_OPTIONS` — the same record that priced the render —
 * so `generate_audio` and Grok's `resolution` here are exactly what was billed.
 */

/** The prompt of a fal image: a cut-out render gets the flat-backdrop directive, exactly as on KIE. */
function falImagePrompt(request: MediaRequest, image: ImageDelivery): string {
  return image.cutoutPrompt ? cutoutRenderPrompt(request.prompt) : request.prompt;
}

/** fal Nano Banana (`fal-image-nano`): aspect, resolution and the render format. */
function buildFalNanoPayload({ model, request, delivery }: BodyInput): Record<string, unknown> {
  const image = requireDelivery(delivery, model);
  const options = request.options;

  return {
    prompt: falImagePrompt(request, image),
    num_images: 1,
    aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO),
    resolution: str(options.resolution, DEFAULT_IMAGE_RESOLUTION),

    // `renderFormat`, NOT the final format — a cut-out renders as jpeg and becomes a PNG in stage 2.
    output_format: image.renderFormat === 'jpg' ? 'jpeg' : 'png',
  };
}

/** fal Seedream (`fal-image-seedream`): an explicit `image_size`, and no `output_format` (it renders PNG). */
function buildFalSeedreamPayload({ model, request, delivery }: BodyInput): Record<string, unknown> {
  const image = requireDelivery(delivery, model);
  const aspectRatio = str(request.options.aspectRatio, DEFAULT_ASPECT_RATIO);

  return {
    prompt: falImagePrompt(request, image),
    num_images: 1,
    image_size: SEEDREAM_IMAGE_SIZES[aspectRatio] ?? SEEDREAM_IMAGE_SIZES[DEFAULT_ASPECT_RATIO],
  };
}

/** fal Kling, Veo and Grok: the family decides how the duration is spelled and which switches ride along. */
function buildFalVideoPayload(input: BodyInput): Record<string, unknown> {
  const { entry, model, request } = input;
  const options = request.options;
  const videoFamily = falVideoFamilyFor(entry.family);

  if (!videoFamily) {
    throw new Error(`internal: "${model}" is not a fal video family (${entry.family})`);
  }

  const seconds = clipSeconds(input, videoFamily === 'video-veo' ? DEFAULT_VEO_SECONDS : DEFAULT_CLIP_SECONDS);
  const duration = falWireDuration(videoFamily, seconds);

  if (duration === null) {
    // Refused in the quote (`refuseUnsendableLength`) — never rounded to a length that was not billed.
    throw new Error(`internal: ${seconds}s reached the wire for "${model}", which cannot render it`);
  }

  const base = { prompt: request.prompt, aspect_ratio: str(options.aspectRatio, DEFAULT_ASPECT_RATIO), duration };

  if (videoFamily === 'video-grok') {
    return {
      ...base,
      resolution: str(options.resolution, stringDefault(entry, 'resolution', DEFAULT_VIDEO_RESOLUTION)),
    };
  }

  const veoResolution = videoFamily === 'video-veo' && /^(720p|1080p)$/i.test(str(options.resolution, ''));

  return {
    ...base,

    // Stated always: fal defaults it to TRUE, and the price row was matched on this exact value.
    generate_audio: Boolean(options.generate_audio ?? false),

    // Veo takes 720p/1080p (and prices them alike); Kling has no resolution input.
    ...(veoResolution ? { resolution: str(options.resolution, DEFAULT_VIDEO_RESOLUTION).toLowerCase() } : {}),
  };
}

/**
 * fal ElevenLabs effects (`fal-sound-effect`).
 *
 * 🔴 THE LENGTH IS ALWAYS SENT, and it is the quoted one: the row is priced per second, so leaving it to
 * fal ("the model picks a length") bills one length and renders another.
 */
function buildFalEffectPayload(input: BodyInput): Record<string, unknown> {
  const { entry, request } = input;
  const seconds =
    request.durationSeconds ?? numberDefault(entry, 'durationSeconds') ?? soundEffectSeconds('FAL', undefined);

  return { text: request.prompt, duration_seconds: seconds, loop: Boolean(request.options.loop ?? false) };
}

/** fal ElevenLabs speech (`fal-speech`): the voice NAME, validated before the debit; the catalogue default otherwise. */
function buildFalSpeechPayload({ entry, request }: BodyInput): Record<string, unknown> {
  const fallbackVoice = soundModelsFor('FAL')?.voices?.[0] ?? FAL_FALLBACK_VOICE;

  return { text: request.prompt, voice: str(request.options.voice, stringDefault(entry, 'voice', fallbackVoice)) };
}

/** fal's first documented ElevenLabs voice, should neither the request nor the catalogue name one. */
const FAL_FALLBACK_VOICE = 'Rachel';

/** fal MiniMax music (`fal-music-minimax`): instrumental unless lyrics are asked for. */
function buildFalMusicPayload({ request }: BodyInput): Record<string, unknown> {
  const options = request.options;
  const instrumental = Boolean(options.instrumental ?? true);

  return {
    prompt: request.prompt,
    is_instrumental: instrumental,

    // Required unless instrumental — `validateSoundRequest` refuses vocals without lyrics up front.
    ...(!instrumental && typeof options.lyrics === 'string' ? { lyrics: options.lyrics } : {}),
  };
}

/**
 * Where the bytes land in the project. Always under `public/assets/generated/` — user-visible,
 * referenced by path from game code, pushed to their repo like any other asset (§4.5.4b).
 */
export function deriveDestPath(
  kind: MediaTaskKind,
  request: MediaRequest & { fileName?: string },
  taskId: string,
  delivery?: ImageDelivery,
): string {
  /*
   * `finalFormat` — what actually lands on disk after any cut-out pass, never what was rendered.
   * Audio is always MP3: both KIE sound APIs return MP3 and neither transcodes, and fal documents MP3
   * for all three of its sound models (ElevenLabs effects and speech, MiniMax music).
   */
  const ext =
    kind === 'video' ? 'mp4' : kind === 'audio' ? 'mp3' : requireDelivery(delivery, request.model).finalFormat;
  const preferred = request.fileName?.replace(/\.[a-zA-Z0-9]+$/, '');
  const slug = slugOf(preferred || request.prompt);

  // The task-id suffix keeps two renders of the same prompt from silently overwriting each other.
  return `public/assets/generated/${slug || kind}-${taskId.slice(4, 10)}.${ext}`;
}
