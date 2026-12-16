/**
 * WHICH IMAGE MODEL CAN ACTUALLY DO WHAT (SPEC §4.16, FR7) — and how a transparency request is
 * REALIZED on each gateway.
 *
 * ## Why this is a table and not a flag
 *
 * Transparency used to be one boolean, `ImageDelivery.cutout`, which meant two different things at
 * once: *the user wants alpha* and *run a second priced stage*. On fal those are the same fact — no
 * fal model it uses emits alpha, so alpha costs a `fal-ai/bria/background/remove` pass. On KIE they
 * came apart on 2026-12-15: Nano Banana 3 and Seedream 5.5 produce real alpha in ONE call, so a
 * transparent KIE request renders natively and never reaches `recraft/remove-background`.
 *
 * So the capability is per MODEL, not per provider and certainly not per file format — and it has to
 * be data, because the one thing that must never happen is a transparent request quietly rendering
 * OPAQUE. That is the failure §4.16 already shipped once (a logo with a grey box baked in, over a
 * navy hero, where a dark box does not announce itself) and it is the one failure mode that looks
 * exactly like success.
 *
 * ## The two halves, deliberately separated
 *
 *  1. **Intent** — `resolveImageIntent` in `output-format.ts`: does this art need to sit over other
 *     content? Provider-independent, decided from what the CALLER said.
 *  2. **Realization** — here: given the intent, the gateway and the model, what do we actually send,
 *     what lands on disk, and does a second stage get billed?
 *
 * Keeping them apart is what lets the same user request cost two stages on one provider and one on
 * another without the intent decision knowing anything about gateways.
 *
 * ## Client-safe on purpose
 *
 * The Media panel needs this to decide whether to offer the Background dropdown at all — offering a
 * control that the active provider's model will refuse is how a user is invited to pay for something
 * that cannot happen. So it lives under `app/lib/media/`, beside `output-format.ts`, importing
 * nothing from `~/lib/.server/**`.
 */
import {
  bakedMediaCatalogue,
  catalogueModels,
  cutoutModelFor as catalogueCutout,
  findCatalogueModel,
  type MediaCatalogue,
} from './media-catalogue';
import type { ImageOutputFormat } from './output-format';

/** The gateways that serve renders. Mirrors `MEDIA_PROVIDERS`; asserted equal in the specs. */
export type ImageProviderName = 'KIE' | 'FAL';

export interface ImageModelCapability {
  /**
   * The model produces a real alpha channel in ONE call (`background: "transparent"`).
   *
   * ⚠️ NEVER infer this from the output format. `output_format: "png"` buys an RGBA CONTAINER, not
   * transparency — measured across every render this platform produced between 2026-07-19 and
   * 2026-07-23, alpha was pinned at 255 for all 4,227,072 pixels of a "png" render. A fully opaque
   * image in an RGBA container passes a naive `colortype === 6` check, which is how that shipped.
   */
  nativeAlpha: boolean;
}

/*
 * ⚠️ NO `minPixels`. The plan called for a per-model pixel floor here (seedream refuses 1024x1024 with
 * "must be at least 3686400 pixels") and it is deliberately ABSENT rather than declared-and-unread:
 * no model shipped today needs it, and a field written by nobody and read by nobody is the `PENDING_RENDER_TTL_MS` class —
 * a promise in a type that no code keeps. What actually protects an unserveable size today is the
 * PRICE LIST: only probed (quality, aspectRatio) cells have rows, so anything else is refused in the
 * quote, before the debit. Add the floor back with the model that needs it, and a test.
 */

/**
 * ⚠️ ABSENT MEANS "NO NATIVE ALPHA", WHICH IS THE SAFE DIRECTION. An unknown model resolves to the
 * cut-out realization (or a refusal when the gateway has no cut-out), never to a bare
 * `background: 'transparent'` the model will ignore or reject. Getting this wrong optimistically
 * ships an opaque image against a paid-for transparent request; getting it wrong pessimistically
 * costs a second stage. The asymmetry decides the default.
 *
 * The capability lives in the CATALOGUE (`capabilities.nativeAlpha` on each media row, FR9), and the
 * catalogue's ORDER is the preference: KIE's baked list puts Nano Banana 3 before Seedream 5.5, so a
 * transparent request on any other KIE model is re-pointed to Nano Banana 3 and priced from its row.
 * Every other KIE model (Nano Banana 2 / Pro / 2 Lite, Flux, Seedream 5 Pro) is flat RGB — alpha pinned
 * at 255, see `output-format.ts`. fal's baked list declares none: fal does sell a native-alpha model
 * (`ideogram/v3/generate-transparent`), left out on purpose, so transparency there keeps the user's
 * model and runs the two-stage cut-out through `fal-ai/bria/background/remove`.
 *
 * Every function below takes the gateway's resolved catalogue and defaults to its BAKED one, so the
 * browser (which has no price list) and the server (which passes the active one) ask one question.
 */
function catalogueOrBaked(provider: ImageProviderName, catalogue?: MediaCatalogue): MediaCatalogue {
  return catalogue ?? bakedMediaCatalogue(provider);
}

/**
 * The model this gateway uses when a request needs real alpha in one call — or `null` when it has
 * none and transparency must be realized some other way (a cut-out pass).
 *
 * Deterministic: the FIRST visible native-alpha model in catalogue (list) order, so the substitution a
 * user sees is stable — and a model the catalogue hides (unpriced, untested, retired) is never chosen.
 *
 * `isPriced`, when given, also skips a capable model a price list cannot bill — so a list promoted
 * before that model existed falls through to the cut-out instead of re-pointing to an unpriceable id.
 * @param provider - The gateway.
 * @param preferred - The requested model; it wins when it is itself native-alpha and priced.
 * @param isPriced - Whether a price list bills a model (default: every model is billable).
 * @param catalogue - The gateway's resolved catalogue (default: its baked one).
 * @returns The native-alpha model id, or `null`.
 */
export function nativeAlphaModelFor(
  provider: ImageProviderName,
  preferred?: string,
  isPriced: (model: string) => boolean = () => true,
  catalogue?: MediaCatalogue,
): string | null {
  const capable = catalogueModels(catalogueOrBaked(provider, catalogue), 'image')
    .filter((model) => model.capabilities.nativeAlpha === true && isPriced(model.id))
    .map((model) => model.id);

  if (preferred && capable.includes(preferred)) {
    return preferred;
  }

  return capable[0] ?? null;
}

/**
 * What one image model can do, from the catalogue — `undefined` for a model the catalogue does not show
 * as an image model (the safe direction: no native alpha).
 * @param provider - The gateway.
 * @param model - The model id.
 * @param catalogue - The gateway's resolved catalogue (default: its baked one).
 * @returns The capability, or `undefined`.
 */
export function imageModelCapability(
  provider: ImageProviderName,
  model: string,
  catalogue?: MediaCatalogue,
): ImageModelCapability | undefined {
  const entry = findCatalogueModel(catalogueOrBaked(provider, catalogue), model);

  return entry?.role === 'image' && entry.capabilities.nativeAlpha === true ? { nativeAlpha: true } : undefined;
}

/**
 * Does this gateway have ANY way to deliver alpha? Drives whether the panel offers the control.
 * @param provider - The gateway.
 * @param catalogue - The gateway's resolved catalogue (default: its baked one).
 * @returns True when a native-alpha model or a cut-out pass is available.
 */
export function supportsTransparency(provider: ImageProviderName, catalogue?: MediaCatalogue): boolean {
  return hasCutoutPass(provider, catalogue) || nativeAlphaModelFor(provider, undefined, undefined, catalogue) !== null;
}

/**
 * The cut-out model for a gateway — the catalogue's `cutout` role — or `null` when it has none.
 *
 * 🔴 ONE SOURCE, READ BY EVERY QUESTION ABOUT THE CUT-OUT: whether the gateway has one
 * (`hasCutoutPass`), whether the panel offers transparency (`supportsTransparency`), what the quote
 * prices and what the poll path creates (`service.ts`). It replaced a `provider === 'KIE'` check and a
 * single `CUTOUT_MODEL` constant, which on fal would have priced Recraft (a model fal does not sell).
 * @param provider - The gateway.
 * @param catalogue - The gateway's resolved catalogue (default: its baked one).
 * @returns The cut-out model id, or `null`.
 */
export function cutoutModelFor(provider: ImageProviderName, catalogue?: MediaCatalogue): string | null {
  return catalogueCutout(catalogueOrBaked(provider, catalogue))?.id ?? null;
}

/**
 * Does this gateway have a priced cut-out pass — i.e. can it add alpha to a model that has none?
 *
 * KIE does (`recraft/remove-background`), and so does fal (`fal-ai/bria/background/remove`).
 *
 * ⚠️ Named and exported so there is ONE writer of that fact. It was inlined as `provider === 'KIE'`
 * in the panel *while the panel also called `supportsTransparency`, which encodes the same rule* —
 * two writers of one fact, which is the shape FR7 objects to and the reason the capability is a table.
 *
 * ⚠️ It answers about the gateway's CATALOGUE, not about the operator's active price list. The list
 * is the authority at quote time (an admin who promotes a list without the cut-out row gets a refusal
 * before the debit, `media.spec.ts`), so the panel can over-offer by exactly that one configuration.
 * Deliberate: the alternative is shipping the price list to the browser to render a dropdown.
 */
export function hasCutoutPass(provider: ImageProviderName, catalogue?: MediaCatalogue): boolean {
  return cutoutModelFor(provider, catalogue) !== null;
}

/**
 * HOW a request is actually served — the realization half.
 *
 * 🔴 Computed ONCE per task in `startMediaTask` and passed to the quote, the provider payload AND the
 * destination path. If those three could each derive it, they could each derive it DIFFERENTLY, and
 * the file would be billed as one thing, written as another and referenced as a third.
 */
export interface ImageDelivery {
  /**
   * The model that will actually be called. Usually the requested one; a transparent request on a
   * gateway whose alpha lives in a different model resolves HERE, and the quote reports this id — so
   * the substitution is billed honestly and visibly, never silently.
   */
  model: string;

  /** A SECOND priced stage is owed (the gateway's cut-out model). Never true when `background` is set. */
  cutout: boolean;

  /** Sent as `background: "transparent"` on the payload — one call, real alpha. */
  background?: 'transparent';

  /**
   * What the gateway is asked to render. **jpg whenever a cut-out follows** — the alpha comes from
   * the second stage regardless, and the cut-out provider caps its INPUT at 5MB, which a 2K PNG
   * (measured 4–6MB) blows while the same image as jpg is ~2MB. `png` when the alpha is native,
   * because there is no second stage to carry it.
   */
  renderFormat: ImageOutputFormat;

  /** What lands in the project. `png` for anything with alpha, otherwise the rendered format. */
  finalFormat: ImageOutputFormat;

  /**
   * Append the flat-backdrop directive to the prompt (`cutoutRenderPrompt`).
   *
   * ⚠️ TRUE ONLY FOR A CUT-OUT. That directive exists for the REMOVER's benefit — it stops the model
   * painting a checkerboard the remover would then have to guess about. Sent to a model producing
   * native alpha it does the opposite of its job: it commands a flat opaque backdrop from a model
   * that was about to give us a genuinely empty one.
   */
  cutoutPrompt: boolean;
}

/** Why a transparent request cannot be served here — a sentence for the refusal, never a downgrade. */
export interface ImageDeliveryRefusal {
  refused: string;
}

export function isRefusal(result: ImageDelivery | ImageDeliveryRefusal): result is ImageDeliveryRefusal {
  return 'refused' in result;
}

export interface RealizeInput {
  provider: ImageProviderName;
  model: string;
  wantsAlpha: boolean;

  /** The caller's explicit format, honoured only when there is no alpha to carry. */
  explicitFormat: ImageOutputFormat;

  /** Does this gateway have a priced cut-out stage available? (`cutoutModelFor`.) */
  cutoutAvailable: boolean;

  /** Does the active price list price this model? Omitted = every native-alpha model is billable. */
  isPriced?: (model: string) => boolean;

  /** The gateway's resolved catalogue the native-alpha model is chosen from (default: its baked one). */
  catalogue?: MediaCatalogue;
}

/**
 * Map intent onto a gateway.
 *
 * 🔴 **A transparent request that cannot be served is REFUSED, never downgraded.** Dropping the alpha
 * would deliver the exact thing the user paid extra NOT to get, and report success while doing it.
 * That bug has shipped here once already.
 */
export function realizeImageDelivery(input: RealizeInput): ImageDelivery | ImageDeliveryRefusal {
  if (!input.wantsAlpha) {
    return {
      model: input.model,
      cutout: false,
      renderFormat: input.explicitFormat,
      finalFormat: input.explicitFormat,
      cutoutPrompt: false,
    };
  }

  const native = nativeAlphaModelFor(input.provider, input.model, input.isPriced, input.catalogue);

  if (native) {
    return {
      model: native,
      cutout: false,
      background: 'transparent',
      renderFormat: 'png',
      finalFormat: 'png',
      cutoutPrompt: false,
    };
  }

  if (input.cutoutAvailable) {
    return {
      model: input.model,
      cutout: true,
      renderFormat: 'jpg',
      finalFormat: 'png',
      cutoutPrompt: true,
    };
  }

  return {
    refused:
      `Transparent images cannot be produced on ${input.provider}: no model there emits an alpha ` +
      'channel and no priced cut-out pass is available to add one. Generate this image opaque ' +
      '(transparent: false), or switch MEDIA_PROVIDER to a gateway that can.',
  };
}
