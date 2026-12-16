/**
 * WHICH MODEL A MEDIA TOOL CALLS WHEN THE AGENT NAMES NONE (SPEC §4.16).
 *
 * ## The defect this exists to close (found live, T9, 2026-08-11)
 *
 * `generate_image` defaulted to `nano-banana-2`, `generate_video` to `kling-3.0/video` and
 * `generate_google_video` to `veo3_fast` — three literals inlined in the tool schemas, every one of
 * them a **KIE** model id. Nothing in the type system or the tests said so, because while KIE was the
 * only gateway a "default model" and "a KIE model" were the same string.
 *
 * (Comet was a media gateway until 2026-10-01; the measurement below is why the table is per gateway.)
 *
 * On Comet none of those ids is in the price list, so `lookupMediaPrice` returns null and
 * `startMediaTask` REFUSES — correctly, before any debit. The result is not a wrong render or a wrong
 * bill; it is a whole tool round spent discovering that the defaults do not exist here. Measured on
 * the first live Comet media turn (`gen_mso6s0gd_frqrfh`):
 *
 *   step 0: 3 calls, ALL refused (2x generate_image + generate_video, all default models)
 *           8187ms - 578 out - 31,098 cache-write tokens - 0 tasks created
 *   step 1: the model re-read the refusal, named Comet ids, 2 images created
 *   step 2: the video, after `generate_google_video`'s default was refused the same way
 *   step 3: the answer
 *
 * Four steps where two would do. It SELF-HEALS — `MediaRefusedError` names the available models, so
 * the agent recovers on the next round — which is exactly why it would never have been reported as a
 * bug: the art arrives, the ledger is right, and the only trace is a turn that cost about twice what
 * it should have. That is the §4.2.8 silent-failure shape (nothing throws, the bill goes up).
 *
 * ## Why a table and not a constant
 *
 * The same reason the cache warmer's `!== 'KIE'` guard was wrong (2026-08-08): in a codebase built so
 * the gateway is a config swap, any value that silently means "the vendor we happened to start with"
 * stops being true on the next deploy, and stops being true QUIETLY. A default model is per gateway or
 * it is a bug waiting for `MEDIA_PROVIDER` to change.
 *
 * ## The invariant that keeps it honest
 *
 * **Every default here must be priced in that provider's own baked price list.** A default that cannot
 * be quoted is precisely the bug above, so `provider-defaults.spec.ts` asserts it against the real
 * baked lists rather than against a copy of this table — a table checked against itself proves only
 * that it was typed consistently. If an operator promotes a list that drops a default, the refusal is
 * still correct and still names the alternatives; the test is what stops us SHIPPING one that way.
 *
 * Client-safe (no `~/lib/.server/**` imports) so the Media panel can render the same defaults the
 * agent gets, rather than a second opinion about them.
 */
import type { ImageProviderName } from './image-capabilities';
import {
  bakedMediaCatalogue,
  catalogueModels,
  defaultModelFor,
  findCatalogueModel,
  type MediaCatalogue,
} from './media-catalogue';
import type { MediaRole } from './media-catalogue-types';
import { bakedCatalogueFields } from './baked-catalogue';

export interface MediaModelDefaults {
  /** `generate_image` when the agent names no model. */
  image: string;

  /**
   * `generate_video` — the gateway's general-purpose video model, or `null` when it has none.
   *
   * 🔴 **NEVER A GOOGLE/VEO MODEL, ON ANY GATEWAY (owner rule, 2026-08-11).** `generate_google_video`
   * exists precisely so Veo is asked for on purpose: it is the most expensive video on either
   * catalogue, and a general tool that quietly resolves to it spends that money without anyone
   * choosing to. `null` means an unqualified `generate_video` call is REFUSED here and told to name a
   * model or call `generate_google_video` — a free refusal, before any debit.
   *
   * ⚠️ This regressed once, in the T9 defaults fix, and the regression was WORSE than the bug it
   * replaced: `generate_video` previously defaulted to `kling-3.0/video`, which Comet cannot price, so
   * an unqualified call was already refused for free. Pointing it at `veo3-fast` to remove a wasted
   * tool round converted that free refusal into an automatic 128-credit Veo render. **Removing a
   * refusal is not a cost saving when the thing you replaced it with spends money.**
   */
  video: string | null;

  /**
   * `generate_google_video` — the Veo family specifically.
   *
   * ⚠️ The id differs by gateway for the SAME model: KIE spells it `veo3_fast` (underscore) and fal
   * `fal-ai/veo3/fast`. That one character is the whole defect in miniature — it looks like the same
   * value and is not, and no type can tell you which spelling a given gateway wants.
   */
  googleVideo: string;

  /**
   * Other video ids worth naming in `generate_video`'s schema, as a ready-made clause ('' for none).
   *
   * ⚠️ Provider-scoped for the same reason as the defaults, and it is not cosmetic: this text sits in
   * the CACHED prompt, so a KIE model list shown on a fal deploy actively teaches the agent ids that
   * will be refused — buying the wasted round back that the defaults just removed.
   */
  videoAlternatives: string;

  /**
   * `generate_video`'s `mode` and `resolution` hints — the knobs are gateway-specific too.
   *
   * ⚠️ These were hardcoded KIE prose (`'kling-3.0 tier: std (720p)…'`, `'For seedance/grok models…'`)
   * and were left behind on the first pass as "cosmetic". They are not: this file's own header says
   * naming a foreign id teaches the agent ids that will be refused, and on Comet no model starts with
   * `kling-3.0`, so `mode` is never even added to the payload — dead prose in the CACHED prefix
   * describing a knob that does nothing. Empty string means "this gateway has no such knob".
   */
  videoModeHint: string;
  videoResolutionHint: string;

  /**
   * `generate_sound`'s default model per kind, or `null` on a gateway that serves no audio.
   *
   * `null` is not a placeholder: it is what makes the tool and the Media panel's Sound tab ABSENT on
   * a gateway with no audio routes. Advertising a sound tool there would buy a refused call
   * on every turn that wants one — the same wasted round the image/video defaults exist to remove.
   */
  sound: { effect: string; music: string; speech: string } | null;

  /**
   * The resolutions `generate_google_video` may name on this gateway, default first.
   *
   * ⚠️ Gateway-scoped because the cached tool description is built from it: fal's Veo renders 720p and
   * 1080p only, so the KIE text ("720p, 1080p or 4k") promised a 4k clip fal would render at 720p while
   * billing the request as asked. The tool refuses a resolution outside this list, before any debit.
   */
  googleVideoResolutions: readonly string[];
}

/** The three kinds `generate_sound` serves — the MCP's vocabulary (`kie-sound`), kept verbatim. */
export type SoundKind = 'sound_effect' | 'music' | 'speech';

/** Suno version options — a REQUEST option, never a price key (every version costs the same). */
export const SUNO_EFFECT_VERSIONS = ['V5', 'V5_5', 'V6', 'V6_1'] as const;
export const SUNO_MUSIC_VERSIONS = [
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
] as const;

/**
 * How a gateway's sound arguments are spoken — which validator and which tool text apply.
 *
 * A DIALECT, not a provider name: KIE serves Suno (effects + music, with a version option) and
 * ElevenLabs (speech, any voice id); fal serves ElevenLabs effects with a length, ElevenLabs speech
 * with a fixed set of voice NAMES, and MiniMax music with lyrics. A third gateway that spoke either
 * dialect would reuse it rather than adding a branch.
 */
export type SoundDialect = 'suno' | 'elevenlabs-minimax';

/** One gateway's sound catalogue (SPEC §4.16, `_specs/media-gateways_plan.md` T6). */
export interface SoundModels {
  dialect: SoundDialect;

  /** The PRICED model id for each kind — a price-list key, a wire route and a payload shape at once. */
  effect: string;
  music: string;

  /** Speech model ids, the default FIRST. */
  speech: readonly string[];

  /**
   * The speech models that accept a `language_code` — a subset of `speech`. Data, never an id test:
   * the rule used to be "the one whose id contains `turbo`", which stopped being one model the day
   * ElevenLabs v4 and v4 Turbo shipped (both take a language code).
   */
  speechLanguageModels: readonly string[];

  /**
   * The speech models with NO `speed` / `style` input (ElevenLabs v4). The validator refuses those
   * options for them before any debit, rather than sending a field the model rejects after it.
   */
  speechWithoutSpeedOrStyle: readonly string[];

  /**
   * The voice names this gateway accepts, the default FIRST — or `null` when any voice name or id is
   * accepted (KIE's ElevenLabs takes raw voice ids, so a list would refuse real voices).
   *
   * ⚠️ fal's `voice` is a free string with NO enum in its schema, so an unknown name is refused only at
   * run time — after the debit. Offering exactly the documented list is what makes that refusal free.
   */
  voices: readonly string[] | null;

  /** Suno version choices for effects and music, or `null` on a gateway with no version option. */
  musicOptions: { effectVersions: readonly string[]; musicVersions: readonly string[] } | null;

  /**
   * A sound effect's length in seconds — the bounds and the default used when none is stated — or
   * `null` when the gateway has no length control (Suno picks its own).
   *
   * 🔴 The default is not cosmetic on a gateway that prices effects PER SECOND: a request with no
   * length cannot be priced at all, so the quote and the payload both resolve it through
   * `soundEffectSeconds` — one function, so the length billed is the length asked for.
   */
  effectSeconds: { min: number; max: number; default: number } | null;
}

/**
 * The facts about how a gateway speaks sound that are NOT a model list: its dialect, the voices and Suno
 * versions it accepts, the effect length bounds, and which speech models take a language code or refuse
 * speed / style. The model ids themselves (effect, music, speech) come from the catalogue
 * (`soundModelsFor`), so a sound model promoted and tested in Admin needs no code here.
 */
export type SoundGatewayFacts = Omit<SoundModels, 'effect' | 'music' | 'speech'>;

/**
 * Each gateway's sound facts, named ONCE (SPEC §4.16).
 *
 * A RECORD, never a ternary: a gateway added to `ImageProviderName` must state its facts here or fail to
 * compile. `speechLanguageModels` / `speechWithoutSpeedOrStyle` name model ids because the catalogue has
 * no capability for those wire inputs yet; they are validator facts about a model's input schema, never
 * the list of models a gateway serves.
 */
export const SOUND_GATEWAY_FACTS: Readonly<Record<ImageProviderName, SoundGatewayFacts>> = {
  KIE: {
    dialect: 'suno',
    speechLanguageModels: [
      'elevenlabs/text-to-speech-turbo-2-5',
      'elevenlabs/text-to-speech-v4',
      'elevenlabs/text-to-speech-v4-turbo',
    ],
    speechWithoutSpeedOrStyle: ['elevenlabs/text-to-speech-v4', 'elevenlabs/text-to-speech-v4-turbo'],
    voices: null,
    musicOptions: { effectVersions: SUNO_EFFECT_VERSIONS, musicVersions: SUNO_MUSIC_VERSIONS },
    effectSeconds: null,
  },

  /* fal.ai — voices are fal's documented ElevenLabs names (read 2026-10-01). */
  FAL: {
    dialect: 'elevenlabs-minimax',

    /* fal's dialect validator takes no language code or speed / style for speech; unread there. */
    speechLanguageModels: [],
    speechWithoutSpeedOrStyle: [],
    voices: [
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
    ],
    musicOptions: null,
    effectSeconds: { min: 0.5, max: 22, default: 5 },
  },
};

/**
 * A gateway's sound facts, or `null` for a gateway that serves no sound (never KIE's by default).
 * @param provider - The gateway.
 * @returns The facts, or `null`.
 */
function soundFactsFor(provider: ImageProviderName | string): SoundGatewayFacts | null {
  return Object.hasOwn(SOUND_GATEWAY_FACTS, provider) ? SOUND_GATEWAY_FACTS[provider as ImageProviderName] : null;
}

/**
 * The default model id of a role: the given catalogue's, else the gateway's baked catalogue's (so an
 * active catalogue that serves no model of the role still names the id a quote then refuses, with the
 * available models named, before any debit).
 * @param catalogue - The catalogue to read first.
 * @param provider - The gateway whose baked catalogue answers when `catalogue` has no model of the role.
 * @param role - The role.
 * @returns The default model id, or `null` when neither catalogue serves the role.
 */
function catalogueDefaultId(catalogue: MediaCatalogue, provider: string, role: MediaRole): string | null {
  return (defaultModelFor(catalogue, role) ?? defaultModelFor(bakedMediaCatalogue(provider), role))?.id ?? null;
}

/**
 * The speech model ids a catalogue shows, its default FIRST, then the rest in catalogue order.
 * @param catalogue - The catalogue.
 * @returns The ids (empty when it serves no speech).
 */
function speechIdsDefaultFirst(catalogue: MediaCatalogue): string[] {
  const speechDefault = defaultModelFor(catalogue, 'speech');

  if (!speechDefault) {
    return [];
  }

  const others = catalogueModels(catalogue, 'speech').filter((model) => model !== speechDefault);

  return [speechDefault.id, ...others.map((model) => model.id)];
}

/**
 * A gateway's sound catalogue, or `null` for a gateway with no sound facts or no sound models.
 *
 * The priced ids (effect, music, speech — default first) are the catalogue's visible ones, so a speech
 * model promoted and tested in Admin is accepted by the validators with no code; the dialect, voices and
 * version options are the gateway's facts. A role the given catalogue does not serve is answered from
 * the gateway's baked catalogue.
 * @param provider - The gateway.
 * @param catalogue - The gateway's resolved catalogue (default: its baked one).
 * @returns The sound catalogue, or `null`.
 */
export function soundModelsFor(provider: ImageProviderName | string, catalogue?: MediaCatalogue): SoundModels | null {
  const facts = soundFactsFor(provider);

  if (!facts) {
    return null;
  }

  const source = catalogue ?? bakedMediaCatalogue(provider);
  const effect = catalogueDefaultId(source, provider, 'sound-effect');
  const music = catalogueDefaultId(source, provider, 'music');
  const speech = speechIdsDefaultFirst(source);
  const speechIds = speech.length > 0 ? speech : speechIdsDefaultFirst(bakedMediaCatalogue(provider));

  if (!effect || !music || speechIds.length === 0) {
    return null;
  }

  return { ...facts, effect, music, speech: speechIds };
}

/**
 * The length a sound effect is priced AND requested at, in seconds — or `undefined` where the gateway
 * has no length control.
 *
 * The ONE resolver both the quote and the payload read: a per-second price looked up with one length
 * and a body sent with another bills a clip that was never rendered.
 */
export function soundEffectSeconds(provider: ImageProviderName | string, requested?: number): number | undefined {
  const range = soundFactsFor(provider)?.effectSeconds;

  return range ? (requested ?? range.default) : requested;
}

/**
 * Which sound kind a model id is, or `null` when it is not a sound model at all.
 *
 * The ONE writer of that question — the Media panel, the sound validators and the agent tools all
 * ask it, and three private spellings of one question drift apart. The answer is the
 * model's catalogue ROLE: the given catalogue's, else every gateway's baked one (so a fal id is never
 * mistaken for "not sound").
 * @param model - The model id (or alias).
 * @param catalogue - The gateway's resolved catalogue, when the caller has one.
 * @returns The sound kind, or `null` when the model is not a sound model the catalogue shows.
 */
export function soundKindForModel(model: string, catalogue?: MediaCatalogue): SoundKind | null {
  const catalogues = catalogue ? [catalogue] : providersWithDefaults().map((provider) => bakedMediaCatalogue(provider));

  for (const candidate of catalogues) {
    const entry = findCatalogueModel(candidate, model);

    if (entry) {
      return soundKindForRole(entry.role);
    }
  }

  return null;
}

/** The sound kind each audio role is, in `generate_sound`'s vocabulary. */
const SOUND_KIND_BY_ROLE: Readonly<Partial<Record<MediaRole, SoundKind>>> = {
  'sound-effect': 'sound_effect',
  music: 'music',
  speech: 'speech',
};

/**
 * The sound kind a catalogue role is, or `null` for a role that is not sound.
 * @param role - The model's catalogue role.
 * @returns The sound kind, or `null`.
 */
export function soundKindForRole(role: MediaRole): SoundKind | null {
  return SOUND_KIND_BY_ROLE[role] ?? null;
}

/**
 * Kling 3.0's quality tier when none is named — `std` (720p), the cheapest. ONE constant, read by the
 * tool, the hint and the payload builder: the builder once defaulted to `pro` while the tool and the
 * hint said `std`, so an unnamed tier would have been priced as one thing and rendered as another.
 */
export const KLING_3_DEFAULT_MODE = bakedStringDefault('kling-3.0/video', 'mode', 'std');

/**
 * Kling 4.0's resolution when none is named — the cheapest priced row. Read by the tool AND the
 * payload builder, for the same reason as `KLING_3_DEFAULT_MODE`: Kling 4.0 prices on `resolution`,
 * so the row the quote picks and the clip the payload asks for must come from one value.
 */
export const KLING_4_DEFAULT_RESOLUTION = bakedStringDefault('kling-4.0/reference-to-video', 'resolution', '720p');

/**
 * One KIE model's baked catalogue default as a string — the catalogue is the one source of these knobs.
 * @param modelId - The baked KIE model id.
 * @param key - The option.
 * @param fallback - Used only if the baked catalogue stops naming the default.
 * @returns The default.
 */
function bakedStringDefault(modelId: string, key: string, fallback: string): string {
  const value = bakedCatalogueFields('KIE', modelId)?.defaults[key];

  return typeof value === 'string' ? value : fallback;
}

/** The parts of a gateway's defaults that are prose and wire facts, never model ids. */
type MediaToolHints = Pick<
  MediaModelDefaults,
  'videoAlternatives' | 'videoModeHint' | 'videoResolutionHint' | 'googleVideoResolutions'
>;

/**
 * Each gateway's tool hints. The model ids are not here: they come from the catalogue
 * (`mediaModelDefaults`), so this table names no default a deploy could drift from.
 */
const MEDIA_TOOL_HINTS: Readonly<Record<ImageProviderName, MediaToolHints>> = {
  KIE: {
    videoAlternatives:
      ' Also: kling-4.0/reference-to-video (newest Kling; resolution 720p, 1080p or 4k; 3-30s), ' +
      'bytedance/seedance-2-5 and bytedance/seedance-2-5-flash (newest Seedance; Flash is 480p/720p), ' +
      'kling-2.6, bytedance/seedance-2, …',
    videoModeHint: `kling-3.0 tier: std (720p), pro (1080p) or 4K. Default ${KLING_3_DEFAULT_MODE}.`,
    videoResolutionHint: 'For kling-4.0, seedance and grok models: 480p, 720p, 1080p, 4K (per model).',
    googleVideoResolutions: ['720p', '1080p', '4k'],
  },

  /* fal.ai (media-only gateway, `_specs/media-gateways_plan.md` T3). */
  FAL: {
    videoAlternatives:
      ' Also: fal-ai/kling-video/v3/pro/text-to-video (higher quality), ' +
      'xai/grok-imagine-video/text-to-video (cheapest; resolution 480p or 720p).',

    /* Kling's tier on fal is a different MODEL id (standard/pro), not a `mode` field. */
    videoModeHint: '',
    videoResolutionHint: 'Grok Imagine only: 480p or 720p. Default 720p.',

    /* fal's Veo takes `720p` / `1080p` only — no 4k. */
    googleVideoResolutions: ['720p', '1080p'],
  },
};

/**
 * The id named when neither the active nor the baked catalogue serves a role. Not a model: a quote
 * refuses it as unknown, naming the available models, before any debit. The baked catalogue serves
 * image and Google video on every gateway (`provider-defaults.spec.ts`), so this is never reached there.
 */
const UNSERVED_MODEL_ID = '';

/**
 * The defaults for a gateway.
 *
 * ⚠️ An unrecognised provider falls back to **KIE's** table rather than throwing: this is called from
 * inside a tool's `execute`, and a throw there kills a generation the user has already paid for. A
 * wrong-but-priced default is refused before any debit and names the alternatives; a throw is not.
 * @param provider - The gateway.
 * @param catalogue - The gateway's resolved catalogue (default: its baked one).
 * @returns The gateway's defaults.
 */
export function mediaModelDefaults(
  provider: ImageProviderName | string,
  catalogue?: MediaCatalogue,
): MediaModelDefaults {
  const gateway: ImageProviderName = isKnownGateway(provider) ? provider : 'KIE';
  const source = catalogue ?? bakedMediaCatalogue(gateway);

  /*
   * 🔴 THE MODEL IDS COME FROM THE CATALOGUE (FR8) — its `isDefault` row per role, else the role's first
   * visible model, else the gateway's baked catalogue — so the panel, the tools and the money path name
   * one default. `video` has no baked fallback on purpose: `null` refuses an unqualified call for free.
   */
  const sound = soundModelsFor(gateway, source);

  return {
    ...MEDIA_TOOL_HINTS[gateway],
    image: catalogueDefaultId(source, gateway, 'image') ?? UNSERVED_MODEL_ID,
    video: defaultModelFor(source, 'video')?.id ?? null,
    googleVideo: catalogueDefaultId(source, gateway, 'google-video') ?? UNSERVED_MODEL_ID,
    sound: sound ? { effect: sound.effect, music: sound.music, speech: sound.speech[0] } : null,
  };
}

/**
 * True when `provider` is a gateway this module has defaults for.
 * @param provider - The gateway name.
 * @returns True for a known gateway.
 */
function isKnownGateway(provider: string): provider is ImageProviderName {
  return Object.hasOwn(MEDIA_TOOL_HINTS, provider);
}

/** The part of a price list this needs — client-safe, so the server's list type is not imported. */
export interface PricedMediaIds {
  media: Readonly<Record<string, unknown>>;
}

/**
 * The image model `generate_image` (and the Media panel) uses when none is named (D7, FR8).
 *
 * With the gateway's resolved `catalogue`: its image default (`defaultModelFor`). Otherwise, from the
 * baked catalogue restricted to the ids `list` prices: the flagged default, else the first priced image
 * model in catalogue order — so an operator list promoted before Nano Banana 3 existed keeps rendering on
 * Nano Banana 2 rather than defaulting to a model it cannot bill. With nothing priced, the gateway's
 * static default (which a quote then refuses with the available models named, before any debit).
 * @param list - The gateway's active price list, when the caller has one.
 * @param provider - The gateway.
 * @param catalogue - The gateway's resolved catalogue, when the caller has one (it wins over `list`).
 * @returns The default image model id.
 */
export function resolveDefaultImageModel(
  list: PricedMediaIds | null | undefined,
  provider: ImageProviderName | string,
  catalogue?: MediaCatalogue,
): string {
  const fallback = mediaModelDefaults(provider).image;

  if (catalogue) {
    return defaultModelFor(catalogue, 'image')?.id ?? fallback;
  }

  if (!list || !isKnownGateway(provider)) {
    return fallback;
  }

  const priced = catalogueModels(bakedMediaCatalogue(provider), 'image').filter((model) =>
    Object.hasOwn(list.media, model.id),
  );

  return (priced.find((model) => model.isDefault) ?? priced[0])?.id ?? fallback;
}

/** Every gateway this table knows, for the specs to iterate rather than re-list. */
export function providersWithDefaults(): ImageProviderName[] {
  return Object.keys(MEDIA_TOOL_HINTS) as ImageProviderName[];
}
