/**
 * The BAKED media catalogue fields (SPEC §4.16, `data-driven-media-model-catalogue` P3, FR3) — how
 * every model the two baked price lists price is sent, offered and shown, with no prices.
 *
 * `baked-market-prices.ts` (KIE) and `baked-fal-prices.ts` (fal) attach these fields to their rows by
 * id (`withBakedCatalogue`), so the server's money path and the Media panel's offline fallback read one
 * source. A promoted list that predates the catalogue takes these fields per id when it is resolved
 * (FR4), and every id here is "tested" by definition: it is what the platform has always sent.
 *
 * Transcribed from the code that held these facts before they were data (those tables are deleted; the
 * catalogue is now their only source):
 *  - offers and defaults: the Media panel's `IMAGE_MODELS` / `VIDEO_MODELS`, `FAL_ROUTES` with the
 *    panel's fal fields, and the sound tab built from `SOUND_MODELS`;
 *  - `isDefault`: the `DEFAULTS` table per gateway (image, video, Google video, effect, music, first speech id);
 *  - `capabilities.nativeAlpha`: `CAPABILITIES` in `image-capabilities.ts`;
 *  - `capabilities.imageInput: false`: the `bytedance/` rule (prompt-only Seedance is priced so);
 *  - the Kling 3.0 mode and Kling 4.0 resolution defaults (`KLING_3_DEFAULT_MODE`,
 *    `KLING_4_DEFAULT_RESOLUTION`);
 *  - retired ids: `RETIRED_KIE_MEDIA_MODELS` — none of them is priced, so they live in
 *    `BAKED_RETIRED_MEDIA_MODELS` rather than as retired rows.
 *
 * 🔴 ORDER IS MEANING. Each gateway's list is in today's panel order, which is also the preference
 * order: the native-alpha model is the first visible one in list order (Nano Banana 3 before Seedream
 * 5.5, as `CAPABILITIES` declared), and a role with no visible default falls back to its first visible
 * model (Nano Banana 3, then Nano Banana 2, as the deleted `IMAGE_DEFAULT_PREFERENCE` did).
 *
 * Client-safe and free of value imports from `provider-defaults.ts`, `fal-routes.ts` and
 * `image-capabilities.ts`, which read the catalogue themselves; `catalogue-resolution.spec.ts` and the
 * T1 parity baseline (`baked-parity.spec.ts`) pin every transcription.
 */
import type {
  MediaCatalogueFields,
  MediaGateway,
  MediaModelRetirement,
  MediaOptionValue,
} from './media-catalogue-types';
import { FAL_SPEECH_VOICE_VALUES, type WireFamilyId } from './wire-families';

/** One baked model: its id, the label its price row carries, and its catalogue fields. */
export interface BakedCatalogueModel {
  /** The price-list id. */
  id: string;

  /** The price row's `label` (the baked price lists carry the same string; a test pins them). */
  label: string;

  /** The price row's `aliases`, when it has any (pinned to the baked price lists the same way). */
  aliases?: readonly string[];

  /** How the model is sent, offered and shown. */
  fields: MediaCatalogueFields;
}

/** The panel's four aspect choices, in panel order. */
const FOUR_ASPECTS: readonly string[] = ['16:9', '9:16', '1:1', '4:3'];

/** Kling and Grok 1.5 offer the first three. */
const THREE_ASPECTS: readonly string[] = FOUR_ASPECTS.slice(0, 3);

/** Veo offers landscape and portrait only. */
const TWO_ASPECTS: readonly string[] = FOUR_ASPECTS.slice(0, 2);

/** The aspect every model defaults to. */
const DEFAULT_ASPECT = '16:9';

/** Audio off, then on — the panel's order for every sound toggle. */
const SOUND_CHOICES: readonly boolean[] = [false, true];

/** The short clip lengths most video models offer in the panel, in seconds. */
const SHORT_CLIPS: readonly number[] = [5, 10];

/** The default clip length for every non-Veo video, in seconds. */
const DEFAULT_CLIP_SECONDS = 5;

/** Veo's clip lengths in seconds, and its default. */
const VEO_CLIPS: readonly number[] = [4, 6, 8];
const VEO_DEFAULT_SECONDS = 8;

/** The default image resolution wherever a model offers it. */
const DEFAULT_IMAGE_RESOLUTION = '2K';

/** The default video resolution for Seedance and Grok. */
const DEFAULT_VIDEO_RESOLUTION = '720p';

/** Kling 3.0's quality tier when none is named (`KLING_3_DEFAULT_MODE`). */
const KLING_3_DEFAULT_MODE = 'std';

/** Kling 4.0's resolution when none is named (`KLING_4_DEFAULT_RESOLUTION`). */
const KLING_4_DEFAULT_RESOLUTION = '720p';

/** fal's effect lengths offered in the panel (1–22 s, including the 5 s default), in seconds. */
const FAL_EFFECT_SECONDS: readonly number[] = [1, 2, 3, 5, 10, 15, 22];
const FAL_EFFECT_DEFAULT_SECONDS = 5;

/** Extra fields a model may set beyond its offers and defaults. */
type ExtraFields = Pick<MediaCatalogueFields, 'capabilities' | 'isDefault'>;

/** Fields for an image model priced on resolution, with the panel's four aspects. */
function imageFields(
  family: WireFamilyId,
  resolutions: readonly string[],
  defaultResolution: string,
  extra: ExtraFields = {},
): MediaCatalogueFields {
  return {
    family,
    offers: { resolution: resolutions, aspectRatio: FOUR_ASPECTS },
    defaults: { resolution: defaultResolution, aspectRatio: DEFAULT_ASPECT },
    ...extra,
  };
}

/** Fields for a model with no options at all (speech on KIE, the cut-out passes). */
function bareFields(family: WireFamilyId, extra: ExtraFields = {}): MediaCatalogueFields {
  return { family, offers: {}, defaults: {}, ...extra };
}

/** Fields built from an ordered list of `[option, offered values, default]` entries. */
function optionFields(
  family: WireFamilyId,
  options: ReadonlyArray<readonly [string, readonly MediaOptionValue[], MediaOptionValue]>,
  extra: ExtraFields = {},
): MediaCatalogueFields {
  const offers: Record<string, readonly MediaOptionValue[]> = {};
  const defaults: Record<string, MediaOptionValue> = {};

  for (const [key, values, defaultValue] of options) {
    offers[key] = values;
    defaults[key] = defaultValue;
  }

  return { family, offers, defaults, ...extra };
}

/** A Seedance row: resolution, audio, short clips, four aspects; prompt-only (the `bytedance/` rule). */
function seedanceFields(resolutions: readonly string[]): MediaCatalogueFields {
  return optionFields(
    'kie-video-seedance',
    [
      ['resolution', resolutions, DEFAULT_VIDEO_RESOLUTION],
      ['sound', SOUND_CHOICES, false],
      ['durationSeconds', SHORT_CLIPS, DEFAULT_CLIP_SECONDS],
      ['aspectRatio', FOUR_ASPECTS, DEFAULT_ASPECT],
    ],
    { capabilities: { imageInput: false, soundToggle: true } },
  );
}

/** A fal Kling 3.0 row (standard or pro): audio, short clips, three aspects. */
function falKlingFields(extra: ExtraFields = {}): MediaCatalogueFields {
  return optionFields(
    'fal-video-kling',
    [
      ['sound', SOUND_CHOICES, false],
      ['durationSeconds', SHORT_CLIPS, DEFAULT_CLIP_SECONDS],
      ['aspectRatio', THREE_ASPECTS, DEFAULT_ASPECT],
    ],
    { ...extra, capabilities: { soundToggle: true } },
  );
}

/** A fal Veo 3 row (fast or quality): audio, Veo clip lengths, two aspects. */
function falVeoFields(extra: ExtraFields = {}): MediaCatalogueFields {
  return optionFields(
    'fal-video-veo',
    [
      ['sound', SOUND_CHOICES, false],
      ['durationSeconds', VEO_CLIPS, VEO_DEFAULT_SECONDS],
      ['aspectRatio', TWO_ASPECTS, DEFAULT_ASPECT],
    ],
    { ...extra, capabilities: { soundToggle: true } },
  );
}

/** A fal ElevenLabs speech row: the documented voice names, the first one the default. */
function falSpeechFields(extra: ExtraFields = {}): MediaCatalogueFields {
  return optionFields('fal-speech', [['voice', FAL_SPEECH_VOICE_VALUES, FAL_SPEECH_VOICE_VALUES[0]]], extra);
}

/** KIE's baked catalogue, in panel (and preference) order: images, the cut-out, video, then sound. */
const KIE_MODELS: readonly BakedCatalogueModel[] = [
  {
    id: 'nano-banana-3',
    label: 'Nano Banana 3',
    fields: imageFields('kie-image-nano-3', ['1K', '2K', '4K', '8K'], DEFAULT_IMAGE_RESOLUTION, {
      isDefault: true,
      capabilities: { nativeAlpha: true },
    }),
  },
  {
    id: 'nano-banana-2',
    label: 'Nano Banana 2',
    fields: imageFields('kie-image-nano-legacy', ['1K', '2K', '4K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'nano-banana-2-lite',
    label: 'Nano Banana 2 Lite',
    fields: imageFields('kie-image-nano-legacy', ['1K'], '1K'),
  },
  {
    id: 'nano-banana-pro',
    label: 'Nano Banana Pro',
    fields: imageFields('kie-image-nano-legacy', ['1K', '2K', '4K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'seedream/5-5-text-to-image',
    label: 'Seedream 5.5',
    fields: imageFields('kie-image-seedream-5-5', ['1K', '1.5K', '2K', '3K'], DEFAULT_IMAGE_RESOLUTION, {
      capabilities: { nativeAlpha: true },
    }),
  },
  {
    id: 'seedream/5-pro',
    label: 'Seedream 5 Pro',
    fields: imageFields('kie-image-nano-legacy', ['1K', '2K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'flux-3/klein-text-to-image',
    label: 'Flux 3 Klein',
    fields: imageFields('kie-image-flux-3', ['1K', '2K', '4K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'flux-2/pro',
    label: 'Flux 2 Pro',
    fields: imageFields('kie-image-nano-legacy', ['1K', '2K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'flux-2/flex',
    label: 'Flux 2 Flex',
    fields: imageFields('kie-image-nano-legacy', ['1K', '2K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'recraft/remove-background',
    label: 'Recraft Remove Background (cut-out pass)',
    fields: bareFields('kie-cutout-recraft'),
  },
  {
    id: 'kling-3.0/video',
    label: 'Kling 3.0',
    fields: optionFields(
      'kie-video-kling-3',
      [
        ['mode', ['std', 'pro', '4K'], KLING_3_DEFAULT_MODE],
        ['sound', SOUND_CHOICES, false],
        ['durationSeconds', SHORT_CLIPS, DEFAULT_CLIP_SECONDS],
        ['aspectRatio', THREE_ASPECTS, DEFAULT_ASPECT],
      ],
      { isDefault: true, capabilities: { soundToggle: true } },
    ),
  },
  {
    id: 'kling-4.0/reference-to-video',
    label: 'Kling 4.0',
    fields: optionFields('kie-video-kling-4', [
      ['resolution', ['720p', '1080p', '4k'], KLING_4_DEFAULT_RESOLUTION],
      ['durationSeconds', [3, 5, 10, 15, 20, 30], DEFAULT_CLIP_SECONDS],
      ['aspectRatio', THREE_ASPECTS, DEFAULT_ASPECT],
    ]),
  },
  {
    id: 'kling-2.6',
    label: 'Kling 2.6',
    aliases: ['kling-2.6/text-to-video', 'kling-2.6/image-to-video'],
    fields: optionFields(
      'kie-video-kling-2',
      [
        ['sound', SOUND_CHOICES, false],
        ['durationSeconds', SHORT_CLIPS, DEFAULT_CLIP_SECONDS],
        ['aspectRatio', THREE_ASPECTS, DEFAULT_ASPECT],
      ],
      { capabilities: { soundToggle: true } },
    ),
  },
  { id: 'bytedance/seedance-2-5', label: 'Seedance 2.5', fields: seedanceFields(['480p', '720p', '1080p', '4K']) },
  { id: 'bytedance/seedance-2-5-flash', label: 'Seedance 2.5 Flash', fields: seedanceFields(['480p', '720p']) },
  { id: 'bytedance/seedance-2', label: 'Seedance 2', fields: seedanceFields(['480p', '720p', '1080p', '4K']) },
  { id: 'bytedance/seedance-2-fast', label: 'Seedance 2 Fast', fields: seedanceFields(['480p', '720p']) },
  { id: 'bytedance/seedance-1.5-pro', label: 'Seedance 1.5 Pro', fields: seedanceFields(['480p', '720p', '1080p']) },
  {
    id: 'grok-imagine-video-1-5-preview',
    label: 'Grok Imagine Video 1.5',
    fields: optionFields('kie-video-grok', [
      ['resolution', ['480p', '720p'], DEFAULT_VIDEO_RESOLUTION],
      ['durationSeconds', SHORT_CLIPS, DEFAULT_CLIP_SECONDS],
      ['aspectRatio', THREE_ASPECTS, DEFAULT_ASPECT],
    ]),
  },
  {
    id: 'veo3_lite',
    label: 'Veo 3.1 Lite',
    fields: optionFields(
      'kie-video-veo',
      [
        ['resolution', ['720p', '1080p', '4k'], '720p'],
        ['durationSeconds', VEO_CLIPS, VEO_DEFAULT_SECONDS],
        ['aspectRatio', TWO_ASPECTS, DEFAULT_ASPECT],
      ],
      { isDefault: true },
    ),
  },
  {
    id: 'suno/generate-sounds',
    label: 'Suno Sound Effects',
    fields: optionFields('kie-sound-suno-effects', [['loop', SOUND_CHOICES, false]], {
      isDefault: true,
      capabilities: { loop: true },
    }),
  },
  {
    id: 'suno/generate-music',
    label: 'Suno Music',
    fields: optionFields('kie-music-suno', [['instrumental', [true, false], true]], { isDefault: true }),
  },
  {
    id: 'elevenlabs/text-to-speech-multilingual-v2',
    label: 'ElevenLabs Multilingual v2',
    fields: bareFields('kie-speech-elevenlabs', { isDefault: true }),
  },
  {
    id: 'elevenlabs/text-to-speech-turbo-2-5',
    label: 'ElevenLabs Turbo 2.5',
    fields: bareFields('kie-speech-elevenlabs'),
  },
  { id: 'elevenlabs/text-to-speech-v4', label: 'ElevenLabs v4', fields: bareFields('kie-speech-elevenlabs') },
  {
    id: 'elevenlabs/text-to-speech-v4-turbo',
    label: 'ElevenLabs v4 Turbo',
    fields: bareFields('kie-speech-elevenlabs'),
  },
];

/** fal's baked catalogue, in the Media panel's order (image, cut-out, video), then sound in the panel's order. */
const FAL_MODELS: readonly BakedCatalogueModel[] = [
  {
    id: 'fal-ai/nano-banana-2',
    label: 'Nano Banana 2',
    fields: imageFields('fal-image-nano', ['1K', '2K', '4K'], DEFAULT_IMAGE_RESOLUTION, { isDefault: true }),
  },
  {
    id: 'fal-ai/nano-banana-pro',
    label: 'Nano Banana Pro',
    fields: imageFields('fal-image-nano', ['1K', '2K', '4K'], DEFAULT_IMAGE_RESOLUTION),
  },
  {
    id: 'fal-ai/bytedance/seedream/v4.5/text-to-image',
    label: 'Seedream 4.5',
    fields: optionFields('fal-image-seedream', [['aspectRatio', FOUR_ASPECTS, DEFAULT_ASPECT]]),
  },
  {
    id: 'fal-ai/bria/background/remove',
    label: 'Bria Background Removal',
    fields: bareFields('fal-cutout'),
  },
  {
    id: 'fal-ai/kling-video/v3/standard/text-to-video',
    label: 'Kling 3.0 Standard',
    fields: falKlingFields({ isDefault: true }),
  },
  { id: 'fal-ai/kling-video/v3/pro/text-to-video', label: 'Kling 3.0 Pro', fields: falKlingFields() },
  {
    id: 'xai/grok-imagine-video/text-to-video',
    label: 'Grok Imagine Video',
    fields: optionFields('fal-video-grok', [
      ['resolution', ['480p', '720p'], DEFAULT_VIDEO_RESOLUTION],
      ['durationSeconds', SHORT_CLIPS, DEFAULT_CLIP_SECONDS],
      ['aspectRatio', FOUR_ASPECTS, DEFAULT_ASPECT],
    ]),
  },
  { id: 'fal-ai/veo3/fast', label: 'Veo 3 Fast', fields: falVeoFields({ isDefault: true }) },
  { id: 'fal-ai/veo3', label: 'Veo 3', fields: falVeoFields() },
  {
    id: 'fal-ai/elevenlabs/sound-effects/v2',
    label: 'ElevenLabs Sound Effects v2',
    fields: optionFields(
      'fal-sound-effect',
      [
        ['loop', SOUND_CHOICES, false],
        ['durationSeconds', FAL_EFFECT_SECONDS, FAL_EFFECT_DEFAULT_SECONDS],
      ],
      { isDefault: true, capabilities: { loop: true } },
    ),
  },
  {
    id: 'fal-ai/minimax-music/v2.6',
    label: 'MiniMax Music 2.6',
    fields: optionFields('fal-music-minimax', [['instrumental', [true, false], true]], { isDefault: true }),
  },
  {
    id: 'fal-ai/elevenlabs/tts/multilingual-v2',
    label: 'ElevenLabs Multilingual v2',
    fields: falSpeechFields({ isDefault: true }),
  },
  { id: 'fal-ai/elevenlabs/tts/turbo-v2.5', label: 'ElevenLabs Turbo 2.5', fields: falSpeechFields() },
];

/** Every gateway's baked catalogue, in list order. */
export const BAKED_CATALOGUE: Readonly<Record<MediaGateway, readonly BakedCatalogueModel[]>> = {
  KIE: KIE_MODELS,
  FAL: FAL_MODELS,
};

/** The day kie.ai retired Veo 3 and Veo 3 Fast. */
const KIE_VEO_RETIRED_ON = '2026-12-09';

/** Where kie's retired Veo ids send their users. */
const KIE_VEO_RETIREMENT: MediaModelRetirement = {
  replacement: 'veo3_lite',
  retiredOn: KIE_VEO_RETIRED_ON,
  message: `kie retired veo3 and veo3_fast on ${KIE_VEO_RETIRED_ON} — use veo3_lite.`,
};

/**
 * Ids a gateway has RETIRED that no baked list prices any more — the one source of retired ids: the
 * resolved catalogue refuses them with their message, even when an old promoted list still prices them,
 * and the Admin Marketplace diff (`market-price-diff.ts`) drops them when an operator adopts the baked list.
 */
export const BAKED_RETIRED_MEDIA_MODELS: Readonly<
  Record<MediaGateway, Readonly<Record<string, MediaModelRetirement>>>
> = {
  KIE: { veo3: KIE_VEO_RETIREMENT, veo3_fast: KIE_VEO_RETIREMENT },
  FAL: {},
};

/** True when `provider` names a gateway the baked catalogue covers. */
export function isMediaGateway(provider: string): provider is MediaGateway {
  return Object.hasOwn(BAKED_CATALOGUE, provider);
}

/** The baked catalogue fields for one id on one gateway, or `null` when the baked catalogue has none. */
export function bakedCatalogueFields(provider: string, modelId: string): MediaCatalogueFields | null {
  if (!isMediaGateway(provider)) {
    return null;
  }

  return BAKED_CATALOGUE[provider].find((model) => model.id === modelId)?.fields ?? null;
}

/**
 * A baked price list's media rows with the baked catalogue fields attached by id, in baked-catalogue
 * order (any priced id the catalogue does not list keeps its place after them, without fields).
 *
 * Used by `baked-market-prices.ts` and `baked-fal-prices.ts`; prices and every other row field are
 * untouched.
 */
export function withBakedCatalogue<Row extends object>(
  provider: MediaGateway,
  media: Readonly<Record<string, Row>>,
): Record<string, Row & { catalogue?: MediaCatalogueFields }> {
  const attached: Record<string, Row & { catalogue?: MediaCatalogueFields }> = {};

  for (const model of BAKED_CATALOGUE[provider]) {
    if (Object.hasOwn(media, model.id)) {
      attached[model.id] = { ...media[model.id], catalogue: model.fields };
    }
  }

  for (const [id, row] of Object.entries(media)) {
    if (!Object.hasOwn(attached, id)) {
      attached[id] = { ...row };
    }
  }

  return attached;
}
