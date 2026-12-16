/**
 * The media catalogue's data types (SPEC §4.16, `data-driven-media-model-catalogue` P1–P5).
 *
 * A media row in a provider's price list may carry one nested, optional `catalogue` object
 * (`MediaCatalogueFields`): how the model is sent (its wire family), what it offers, its defaults and
 * capabilities, whether it is its gateway's default and whether the vendor retired it. Rows without it
 * stay valid and take the baked fields for the same id (FR4).
 *
 * Client-safe on purpose: the Media panel, the agent tools and the server all read these types, so this
 * module imports nothing from `~/lib/.server/**`.
 */
import type { WireFamilyId } from './wire-families';

/** The two media gateways a wire family can belong to — the same names as `ImageProviderName`. */
export type MediaGateway = 'KIE' | 'FAL';

/** What a media model is used for; a gateway has exactly one default per role it serves (cutout excepted). */
export type MediaRole = 'image' | 'video' | 'google-video' | 'speech' | 'sound-effect' | 'music' | 'cutout';

/** Every role, in the order the catalogue reports them. */
export const MEDIA_ROLES: readonly MediaRole[] = [
  'image',
  'video',
  'google-video',
  'speech',
  'sound-effect',
  'music',
  'cutout',
];

/** The roles whose default is required — every role but the cut-out pass, which is never picked. */
export const ROLES_WITH_DEFAULT: readonly MediaRole[] = MEDIA_ROLES.filter((role) => role !== 'cutout');

/** The price-list `kind` each role's rows must carry (a video role priced as audio is refused). */
export const KIND_FOR_ROLE: Readonly<Record<MediaRole, 'image' | 'video' | 'audio'>> = {
  image: 'image',
  video: 'video',
  'google-video': 'video',
  speech: 'audio',
  'sound-effect': 'audio',
  music: 'audio',
  cutout: 'image',
};

/**
 * The upstream route a task is created and polled on.
 *
 * Structurally the live subset of `MediaEndpoint` (`lib/.server/media/provider.ts`) — declared here
 * because that module is server-only and this one ships to the browser. Every value is assignable to
 * `MediaEndpoint` (the `comet-*` values there exist only so old records parse), and
 * `catalogue-validation.spec.ts` pins the two together.
 */
export type WireEndpoint = 'jobs' | 'veo' | 'suno-sounds' | 'suno-music' | 'fal-queue';

/** The values one option of a wire family can carry on the wire. */
export type OptionSchema =
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'integer'; minimum: number; maximum: number }
  | { kind: 'boolean' };

/** One value a request option can take: what the panel and the tools send. */
export type MediaOptionValue = string | number | boolean;

/** The catalogue fields of one media row: how the model is sent, offered and shown. */
export interface MediaCatalogueFields {
  /** The wire family the code sends this model with. */
  family: WireFamilyId;

  /**
   * Each option the model offers, with the values a user may choose, in panel order.
   *
   * Keys are REQUEST option names (`resolution`, `mode`, `sound`, `aspectRatio`, `voice`, …).
   * `durationSeconds` is the request's top-level clip length, which the quote also matches against
   * price variants (`lookupOptions` in `service.ts`).
   */
  offers: Readonly<Record<string, ReadonlyArray<MediaOptionValue>>>;

  /** The value each offered option takes when a request names none. */
  defaults: Readonly<Record<string, MediaOptionValue>>;

  /** What the model can do beyond its family's base body. */
  capabilities?: MediaModelCapabilities;

  /** True when this model is its gateway's default for its family's role. */
  isDefault?: boolean;

  /** Set when the vendor retired the model: it is refused, hidden and flagged in Admin. */
  retired?: MediaModelRetirement;
}

/** Optional abilities a model has within its family. */
export interface MediaModelCapabilities {
  /** Renders a real alpha channel in one task. */
  nativeAlpha?: boolean;

  /** Accepts reference images. `false` also prices the request as prompt-only (`imageInput: false`). */
  imageInput?: boolean;

  /** Offers a sound or audio toggle. */
  soundToggle?: boolean;

  /** Can render a seamless loop. */
  loop?: boolean;
}

/** The capability keys, named once so validation and resolution cannot disagree. */
export const MEDIA_CAPABILITY_KEYS: readonly (keyof MediaModelCapabilities)[] = [
  'nativeAlpha',
  'imageInput',
  'soundToggle',
  'loop',
];

/** Where a retired model's users are sent instead. */
export interface MediaModelRetirement {
  /** The id of the replacement model, which must itself be priced and not retired. */
  replacement: string;

  /** The ISO date the vendor retired the model. */
  retiredOn: string;

  /** The refusal message shown to users and agents. */
  message: string;
}

/** The outcome of one admin test render of a model on its real gateway. */
export interface ModelTestRecord {
  /** The family the model was tested with; a different family needs a new test. */
  family: WireFamilyId;

  /** True when the gateway returned a usable file. */
  passed: boolean;

  /** ISO time the test finished. */
  testedAt: string;

  /** The vendor's message on failure, or an empty string. */
  vendorMessage: string;

  /** Where the produced file can be fetched, or null on failure. */
  outputUrl: string | null;

  /** The platform's cost of the render in USD. */
  usd: number;
}

/** Every test record of one gateway, keyed by model id (`pricing/<slug>-market/model-tests.json`). */
export type ModelTestRecords = Readonly<Record<string, ModelTestRecord>>;
