/**
 * The wire families the code implements (SPEC §4.16, `data-driven-media-model-catalogue` P2, D3).
 *
 * A wire family is a request FORMAT: the body a gateway's API accepts, the endpoint the task is
 * created and polled on, and every option the body builder can send. It is the one part of a media
 * model that cannot be added as data — a new body is a new family and a code change by design. A
 * price-list row names its family (`MediaCatalogueFields.family`); promotion validation checks the
 * row's offers against the family's option schema, and the body builders in `service.ts` dispatch on
 * the family id instead of on id prefixes (FR5).
 *
 * Each id has exactly one body builder in `service.ts` (`BODY_BUILDERS`, a `Record` over
 * `WireFamilyId`): the KIE image families, the Kling 2 / 3 / 4, Seedance, Grok and Veo video bodies,
 * ElevenLabs speech, Suno effects and music, and the Recraft cut-out pass; on fal the Nano Banana and
 * Seedream image bodies, the Kling / Veo / Grok video body, ElevenLabs effects and speech, MiniMax music
 * and the Bria cut-out pass.
 *
 * Client-safe and import-free on purpose: the panel, the agent tools and the server all read it, and
 * `provider-defaults.ts` / `fal-routes.ts` read the catalogue in turn, so importing them here would
 * close a module cycle. The value lists below that mirror those modules (Suno versions, fal
 * voices, Seedream sizes, fal durations) are pinned to them by `catalogue-validation.spec.ts`.
 */
import type { MediaGateway, MediaRole, OptionSchema, WireEndpoint } from './media-catalogue-types';

/** Every wire family id, in registry order. A price-list row naming anything else is refused. */
export const WIRE_FAMILY_IDS = [
  'kie-image-nano-legacy',
  'kie-image-nano-3',
  'kie-image-seedream-5-5',
  'kie-image-flux-3',
  'kie-video-kling-2',
  'kie-video-kling-3',
  'kie-video-kling-4',
  'kie-video-seedance',
  'kie-video-grok',
  'kie-video-veo',
  'kie-speech-elevenlabs',
  'kie-sound-suno-effects',
  'kie-music-suno',
  'kie-cutout-recraft',
  'fal-image-nano',
  'fal-image-seedream',
  'fal-video-kling',
  'fal-video-veo',
  'fal-video-grok',
  'fal-sound-effect',
  'fal-speech',
  'fal-music-minimax',
  'fal-cutout',
] as const;

/** A stable wire family id, stored on price-list rows. */
export type WireFamilyId = (typeof WIRE_FAMILY_IDS)[number];

/** A request format the code implements: the only thing a new model cannot add as data. */
export interface WireFamily {
  /** Stable id stored on price-list rows, e.g. `kie-video-kling-4`. */
  id: WireFamilyId;

  /** The gateway whose API speaks this format. */
  gateway: MediaGateway;

  /** What models of this family produce. */
  role: MediaRole;

  /** The endpoint persisted with each task, from `MediaEndpoint`. */
  endpoint: WireEndpoint;

  /** Every option key the family's body builder sends, with the values it can send. */
  options: Readonly<Record<string, OptionSchema>>;

  /**
   * Request option keys whose price-list variants use a different key — fal prices Kling and Veo's
   * `sound` request option as `generate_audio` (`videoPriceOptions` in `service.ts`). Absent means
   * every option is priced under its own name.
   */
  priceKeys?: Readonly<Record<string, string>>;
}

/** Aspect ratios a KIE or fal image body can carry (`aspect_ratio`). */
const IMAGE_ASPECT_RATIOS: OptionSchema = {
  kind: 'enum',
  values: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'],
};

/** Aspect ratios the Kling 2.x / 3.0 and fal Kling bodies carry. */
const KLING_ASPECT_RATIOS: OptionSchema = { kind: 'enum', values: ['16:9', '9:16', '1:1'] };

/** Aspect ratios the Kling 4.0, Seedance and Grok bodies carry. */
const WIDE_VIDEO_ASPECT_RATIOS: OptionSchema = {
  kind: 'enum',
  values: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
};

/** Veo takes landscape or portrait only, on both gateways. */
const VEO_ASPECT_RATIOS: OptionSchema = { kind: 'enum', values: ['16:9', '9:16'] };

/** A plain on/off option. */
const BOOLEAN_OPTION: OptionSchema = { kind: 'boolean' };

/** Suno's sound-effect versions (`SUNO_EFFECT_VERSIONS` in `provider-defaults.ts`). */
export const SUNO_EFFECT_VERSION_VALUES: readonly string[] = ['V5', 'V5_5', 'V6', 'V6_1'];

/** Suno's music versions (`SUNO_MUSIC_VERSIONS` in `provider-defaults.ts`). */
export const SUNO_MUSIC_VERSION_VALUES: readonly string[] = [
  'V4',
  'V4_5',
  'V4_5PLUS',
  'V4_5ALL',
  'V5',
  'V5_5',
  'V6',
  'V6_MINI',
  'V6_WILD',
  'V6_1',
  'V6_1_WILD',
];

/** fal's documented ElevenLabs voice names, default first (`SOUND_GATEWAY_FACTS.FAL.voices`). */
export const FAL_SPEECH_VOICE_VALUES: readonly string[] = [
  'Rachel',
  'Aria',
  'Roger',
  'Sarah',
  'Laura',
  'Charlie',
  'George',
  'Callum',
  'River',
  'Liam',
  'Charlotte',
  'Alice',
  'Matilda',
  'Will',
  'Jessica',
  'Eric',
  'Chris',
  'Brian',
  'Daniel',
  'Lily',
  'Bill',
];

/** The aspect ratios fal's Seedream body has an explicit `image_size` for (`SEEDREAM_IMAGE_SIZES`). */
export const FAL_SEEDREAM_ASPECT_VALUES: readonly string[] = ['16:9', '9:16', '1:1', '4:3', '3:4'];

/**
 * Every family the code implements, keyed by id.
 *
 * Free-text and continuous inputs (an ElevenLabs voice id on KIE, stability, lyrics, a Suno style or
 * tempo) are absent: no schema can list their values, so they are never offers. `sound-request.ts`
 * validates them before any debit, as it does today.
 */
export const WIRE_FAMILIES: Readonly<Record<WireFamilyId, WireFamily>> = {
  'kie-image-nano-legacy': {
    id: 'kie-image-nano-legacy',
    gateway: 'KIE',
    role: 'image',
    endpoint: 'jobs',
    options: { resolution: { kind: 'enum', values: ['1K', '2K', '4K'] }, aspectRatio: IMAGE_ASPECT_RATIOS },
  },
  'kie-image-nano-3': {
    id: 'kie-image-nano-3',
    gateway: 'KIE',
    role: 'image',
    endpoint: 'jobs',
    options: { resolution: { kind: 'enum', values: ['1K', '2K', '4K', '8K'] }, aspectRatio: IMAGE_ASPECT_RATIOS },
  },
  'kie-image-seedream-5-5': {
    id: 'kie-image-seedream-5-5',
    gateway: 'KIE',
    role: 'image',
    endpoint: 'jobs',
    options: { resolution: { kind: 'enum', values: ['1K', '1.5K', '2K', '3K'] }, aspectRatio: IMAGE_ASPECT_RATIOS },
  },
  'kie-image-flux-3': {
    id: 'kie-image-flux-3',
    gateway: 'KIE',
    role: 'image',
    endpoint: 'jobs',
    options: { resolution: { kind: 'enum', values: ['1K', '2K', '4K'] }, aspectRatio: IMAGE_ASPECT_RATIOS },
  },
  'kie-video-kling-2': {
    id: 'kie-video-kling-2',
    gateway: 'KIE',
    role: 'video',
    endpoint: 'jobs',
    options: {
      sound: BOOLEAN_OPTION,
      durationSeconds: { kind: 'integer', minimum: 5, maximum: 10 },
      aspectRatio: KLING_ASPECT_RATIOS,
    },
  },
  'kie-video-kling-3': {
    id: 'kie-video-kling-3',
    gateway: 'KIE',
    role: 'video',
    endpoint: 'jobs',
    options: {
      mode: { kind: 'enum', values: ['std', 'pro', '4K'] },
      sound: BOOLEAN_OPTION,
      durationSeconds: { kind: 'integer', minimum: 3, maximum: 15 },
      aspectRatio: KLING_ASPECT_RATIOS,
    },
  },
  'kie-video-kling-4': {
    id: 'kie-video-kling-4',
    gateway: 'KIE',
    role: 'video',
    endpoint: 'jobs',
    options: {
      resolution: { kind: 'enum', values: ['720p', '1080p', '4k'] },
      durationSeconds: { kind: 'integer', minimum: 3, maximum: 30 },
      aspectRatio: WIDE_VIDEO_ASPECT_RATIOS,
    },
  },
  'kie-video-seedance': {
    id: 'kie-video-seedance',
    gateway: 'KIE',
    role: 'video',
    endpoint: 'jobs',
    options: {
      resolution: { kind: 'enum', values: ['480p', '720p', '1080p', '4K'] },
      sound: BOOLEAN_OPTION,
      durationSeconds: { kind: 'integer', minimum: 4, maximum: 15 },
      aspectRatio: WIDE_VIDEO_ASPECT_RATIOS,
    },
  },
  'kie-video-grok': {
    id: 'kie-video-grok',
    gateway: 'KIE',
    role: 'video',
    endpoint: 'jobs',
    options: {
      resolution: { kind: 'enum', values: ['480p', '720p', '1080p'] },
      durationSeconds: { kind: 'integer', minimum: 1, maximum: 15 },
      aspectRatio: WIDE_VIDEO_ASPECT_RATIOS,
    },
  },
  'kie-video-veo': {
    id: 'kie-video-veo',
    gateway: 'KIE',
    role: 'google-video',
    endpoint: 'veo',
    options: {
      resolution: { kind: 'enum', values: ['720p', '1080p', '4k'] },
      durationSeconds: { kind: 'integer', minimum: 4, maximum: 8 },
      aspectRatio: VEO_ASPECT_RATIOS,
    },
  },
  'kie-speech-elevenlabs': {
    id: 'kie-speech-elevenlabs',
    gateway: 'KIE',
    role: 'speech',
    endpoint: 'jobs',
    options: {},
  },
  'kie-sound-suno-effects': {
    id: 'kie-sound-suno-effects',
    gateway: 'KIE',
    role: 'sound-effect',
    endpoint: 'suno-sounds',
    options: { loop: BOOLEAN_OPTION, sunoModel: { kind: 'enum', values: SUNO_EFFECT_VERSION_VALUES } },
  },
  'kie-music-suno': {
    id: 'kie-music-suno',
    gateway: 'KIE',
    role: 'music',
    endpoint: 'suno-music',
    options: {
      instrumental: BOOLEAN_OPTION,
      customMode: BOOLEAN_OPTION,
      sunoModel: { kind: 'enum', values: SUNO_MUSIC_VERSION_VALUES },
    },
  },
  'kie-cutout-recraft': {
    id: 'kie-cutout-recraft',
    gateway: 'KIE',
    role: 'cutout',
    endpoint: 'jobs',
    options: {},
  },
  'fal-image-nano': {
    id: 'fal-image-nano',
    gateway: 'FAL',
    role: 'image',
    endpoint: 'fal-queue',
    options: { resolution: { kind: 'enum', values: ['1K', '2K', '4K'] }, aspectRatio: IMAGE_ASPECT_RATIOS },
  },
  'fal-image-seedream': {
    id: 'fal-image-seedream',
    gateway: 'FAL',
    role: 'image',
    endpoint: 'fal-queue',
    options: { aspectRatio: { kind: 'enum', values: FAL_SEEDREAM_ASPECT_VALUES } },
  },
  'fal-video-kling': {
    id: 'fal-video-kling',
    gateway: 'FAL',
    role: 'video',
    endpoint: 'fal-queue',
    options: {
      sound: BOOLEAN_OPTION,
      durationSeconds: { kind: 'integer', minimum: 3, maximum: 15 },
      aspectRatio: KLING_ASPECT_RATIOS,
    },
    priceKeys: { sound: 'generate_audio' },
  },
  'fal-video-veo': {
    id: 'fal-video-veo',
    gateway: 'FAL',
    role: 'google-video',
    endpoint: 'fal-queue',
    options: {
      sound: BOOLEAN_OPTION,
      resolution: { kind: 'enum', values: ['720p', '1080p'] },
      durationSeconds: { kind: 'integer', minimum: 4, maximum: 8 },
      aspectRatio: VEO_ASPECT_RATIOS,
    },
    priceKeys: { sound: 'generate_audio' },
  },
  'fal-video-grok': {
    id: 'fal-video-grok',
    gateway: 'FAL',
    role: 'video',
    endpoint: 'fal-queue',
    options: {
      resolution: { kind: 'enum', values: ['480p', '720p'] },
      durationSeconds: { kind: 'integer', minimum: 1, maximum: 15 },
      aspectRatio: WIDE_VIDEO_ASPECT_RATIOS,
    },
  },
  'fal-sound-effect': {
    id: 'fal-sound-effect',
    gateway: 'FAL',
    role: 'sound-effect',
    endpoint: 'fal-queue',
    options: { loop: BOOLEAN_OPTION, durationSeconds: { kind: 'integer', minimum: 1, maximum: 22 } },
  },
  'fal-speech': {
    id: 'fal-speech',
    gateway: 'FAL',
    role: 'speech',
    endpoint: 'fal-queue',
    options: { voice: { kind: 'enum', values: FAL_SPEECH_VOICE_VALUES } },
  },
  'fal-music-minimax': {
    id: 'fal-music-minimax',
    gateway: 'FAL',
    role: 'music',
    endpoint: 'fal-queue',
    options: { instrumental: BOOLEAN_OPTION },
  },
  'fal-cutout': {
    id: 'fal-cutout',
    gateway: 'FAL',
    role: 'cutout',
    endpoint: 'fal-queue',
    options: {},
  },
};

/** True when `value` names a family the code implements. */
export function isWireFamilyId(value: unknown): value is WireFamilyId {
  return typeof value === 'string' && Object.hasOwn(WIRE_FAMILIES, value);
}

/** The family for an id, or `null` for one the code does not implement. */
export function wireFamilyFor(id: string): WireFamily | null {
  return isWireFamilyId(id) ? WIRE_FAMILIES[id] : null;
}

/** Every family one gateway speaks, in registry order. */
export function wireFamiliesOf(gateway: string): WireFamily[] {
  return WIRE_FAMILY_IDS.map((id) => WIRE_FAMILIES[id]).filter((family) => family.gateway === gateway);
}

/** The price-list key a request option is matched under for this family (itself unless renamed). */
export function priceKeyFor(family: WireFamily, optionKey: string): string {
  return family.priceKeys?.[optionKey] ?? optionKey;
}

/**
 * True when one option value is something the schema can put on the wire.
 *
 * Enum values match case-insensitively, exactly as price variants do (`variantOptionMatches`): KIE's
 * own docs mix `4K` / `4k`, and a capital letter must not decide whether a model can be offered.
 */
export function schemaAccepts(schema: OptionSchema, value: unknown): boolean {
  switch (schema.kind) {
    case 'enum':
      return (
        typeof value === 'string' && schema.values.some((allowed) => allowed.toLowerCase() === value.toLowerCase())
      );

    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;

    case 'boolean':
      return typeof value === 'boolean';

    default: {
      const unreachable: never = schema;
      return unreachable;
    }
  }
}

/** A readable description of what a schema accepts, for refusal and validation messages. */
export function describeSchema(schema: OptionSchema): string {
  switch (schema.kind) {
    case 'enum':
      return `one of ${schema.values.join(', ')}`;

    case 'integer':
      return `a whole number from ${schema.minimum} to ${schema.maximum}`;

    case 'boolean':
      return 'true or false';

    default: {
      const unreachable: never = schema;
      return unreachable;
    }
  }
}

/**
 * True when two option values are the same choice: strings compare case-insensitively (the price
 * lookup's rule), numbers and booleans strictly.
 */
export function sameOptionValue(left: unknown, right: unknown): boolean {
  if (typeof left === 'string' && typeof right === 'string') {
    return left.toLowerCase() === right.toLowerCase();
  }

  return left === right;
}
