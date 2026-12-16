/**
 * The Media panel's view of a gateway's catalogue (SPEC §4.16, `data-driven-media-model-catalogue` FR6, P6).
 *
 * `buildPanelCatalogue(catalogue)` turns a resolved `MediaCatalogue` into what the panel draws: each tab's
 * models in list order, each model's fields with their choices and defaults, each tab's default model, and
 * whether the gateway can deliver transparency at all. It carries NO prices — the panel still quotes every
 * combination through `POST /api/projects/$projectId/media`, which uses the same lookup the debit uses.
 *
 * One builder, two callers: `GET /api/media/catalogue` serves it over the ACTIVE catalogue, and the panel
 * builds it over the BAKED catalogue when that request fails or is slow. With nothing promoted the two are
 * identical, and identical to the hand-written lists this replaced (`baked-parity.spec.ts` pins that).
 *
 * The catalogue holds facts (offers, defaults, capabilities, the price row's label); this file holds the
 * panel's WORDS for them: a per-model panel label table, a per-option field label table and per-value
 * choice labels. A new model needs none of them — it is shown under its price-row label and its options
 * under their keys' labels.
 *
 * Client-safe and pure: no `~/lib/.server/**` import, no I/O except `loadPanelCatalogue`'s one fetch.
 */
import {
  cutoutModelFor,
  defaultModelFor,
  nativeAlphaModelFor,
  type CatalogueModel,
  type MediaCatalogue,
} from './media-catalogue';
import type { MediaGateway, MediaModelCapabilities, MediaOptionValue, MediaRole } from './media-catalogue-types';
import type { WireFamilyId } from './wire-families';

/** One panel tab. `audio` is the tab labelled Sound — the task record, the wire and the price list all say audio. */
export type PanelTab = 'image' | 'video' | 'audio';

/** Every tab, in the order the panel draws them. */
export const PANEL_TABS: readonly PanelTab[] = ['image', 'video', 'audio'];

/** One choice a dropdown field offers. `value` is what the `<select>` holds; `label` is what it shows. */
export interface PanelFieldChoice {
  value: string;
  label: string;
}

/** How a field's string value is sent on the wire. */
export type PanelFieldValueType = 'string' | 'number' | 'boolean';

/** One control on a model's form: a dropdown, or a free-text input. */
export interface PanelField {
  /** The panel's key for the field: the request option name, except `duration` for `durationSeconds`. */
  key: string;

  /** The label drawn above the control. */
  label: string;

  /** The dropdown's choices, in offer order — empty for a free-text field. */
  choices: PanelFieldChoice[];

  /** The value the control starts on (a choice's `value`, or the empty string for free text). */
  default: string;

  /** How the value is sent: a boolean or number option is converted from the `<select>`'s string. */
  valueType: PanelFieldValueType;

  /** A free-text field (a textarea) instead of a dropdown — `choices` is empty for these. */
  input?: 'text';

  /** Drawn, and sent, only while another field holds this value (fal lyrics: only with vocals). */
  showWhen?: { key: string; value: string };
}

/** One model as a panel tab lists it. */
export interface PanelModel {
  /** The price-list id the request names. */
  id: string;

  /** The panel's label for it, with ` (default)` on its tab's default. */
  label: string;

  /** What the model is used for — decides the prompt's placeholder and whether speech is priced by its text. */
  role: MediaRole;

  /** The form's fields, in order. */
  fields: PanelField[];

  /** What the model can do; `imageInput: false` sends `imageInput: false` so the quote prices it prompt-only. */
  capabilities: MediaModelCapabilities;
}

/** What the Media panel draws for one gateway — no prices anywhere. */
export interface PanelCatalogue {
  /** The gateway it was built for, or `null` when this deployment serves no media. */
  provider: MediaGateway | null;

  /** Each tab's models, in list order. An empty Sound tab is absent from the panel. */
  tabs: Record<PanelTab, PanelModel[]>;

  /** Each tab's default model id — the one the tab opens on — or `null` when the tab is empty. */
  defaults: Record<PanelTab, string | null>;

  /** True when the gateway can deliver a transparent image by any route (a native-alpha model or a cut-out pass). */
  transparency: boolean;
}

/** The request a panel form sends — the same record its quote and its Generate use. */
export interface PanelRequest {
  model: string;
  prompt: string;
  options: Record<string, string | number | boolean>;
  durationSeconds?: number;
}

/** The read endpoint the panel fetches each time it opens. */
export const PANEL_CATALOGUE_URL = '/api/media/catalogue';

/** How long the panel waits for the endpoint before it falls back to the baked catalogue, in milliseconds. */
export const PANEL_CATALOGUE_TIMEOUT_MS = 5000;

/** The roles each tab lists, in the order the catalogue holds them (cut-out passes are never offered). */
const TAB_ROLES: Readonly<Record<PanelTab, readonly MediaRole[]>> = {
  image: ['image'],
  video: ['video', 'google-video'],
  audio: ['sound-effect', 'music', 'speech'],
};

/** The role whose default a tab opens on. */
const TAB_DEFAULT_ROLE: Readonly<Record<PanelTab, MediaRole>> = {
  image: 'image',
  video: 'video',
  audio: 'sound-effect',
};

/**
 * The roles whose default model is labelled ` (default)`. Google video, music and speech defaults never
 * were: Veo is chosen, never fallen back to, and the music and speech labels already say what they are.
 */
const DEFAULT_LABELLED_ROLES: ReadonlySet<MediaRole> = new Set<MediaRole>(['image', 'video', 'sound-effect']);

/** The suffix on a tab's default model, and on a field's default voice. */
const DEFAULT_SUFFIX = ' (default)';

/**
 * The panel's own label for a model, where it differs from the price row's label. Without an entry a model
 * is shown under its price-row label — so a model adopted as data needs no entry here.
 */
const PANEL_MODEL_LABELS: Readonly<Record<string, string>> = {
  'grok-imagine-video-1-5-preview': 'Grok Imagine 1.5',
  veo3_lite: 'Veo 3.1 Lite — Google',
  'suno/generate-sounds': 'Sound effect',
  'suno/generate-music': 'Music track',
  'elevenlabs/text-to-speech-multilingual-v2': 'Speech — multilingual v2',
  'elevenlabs/text-to-speech-turbo-2-5': 'Speech — turbo 2.5 (cheaper)',
  'elevenlabs/text-to-speech-v4': 'Speech — v4 (newest)',
  'elevenlabs/text-to-speech-v4-turbo': 'Speech — v4 turbo (newest, cheaper)',
  'fal-ai/veo3/fast': 'Veo 3 Fast — Google',
  'fal-ai/veo3': 'Veo 3 — Google, 2x the credits',
  'fal-ai/elevenlabs/sound-effects/v2': 'Sound effect',
  'fal-ai/minimax-music/v2.6': 'Music track',
  'fal-ai/elevenlabs/tts/multilingual-v2': 'Speech — multilingual v2',
  'fal-ai/elevenlabs/tts/turbo-v2.5': 'Speech — turbo 2.5 (cheaper)',
};

/** The request option that carries a clip length; the panel calls its field `duration`. */
const DURATION_OPTION_KEY = 'durationSeconds';

/** The panel's key for the clip-length field. */
const DURATION_FIELD_KEY = 'duration';

/** The panel's key for the Background control, which is also the request option it sets. */
const TRANSPARENT_FIELD_KEY = 'transparent';

/** The label drawn above each option's control, keyed by request option name. Unknown keys show the key itself. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  resolution: 'Resolution',
  mode: 'Quality',
  sound: 'Audio',
  durationSeconds: 'Duration',
  aspectRatio: 'Aspect',
  loop: 'Looping',
  instrumental: 'Vocals',
  voice: 'Voice',
  transparent: 'Background',
  lyrics: 'Lyrics',
};

/** Words for particular option values, keyed by option then by the value's string form. Others show the value. */
const CHOICE_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  mode: { std: 'Standard (720p)', pro: 'Pro (1080p)' },
  sound: { false: 'No audio', true: 'With audio' },
  loop: { false: 'One-shot', true: 'Loopable' },
  instrumental: { true: 'Instrumental', false: 'With vocals' },
};

/** Options whose default choice is labelled ` (default)` — a voice name alone does not say which one is used. */
const DEFAULT_MARKED_OPTIONS: ReadonlySet<string> = new Set(['voice']);

/** The unit shown after a clip length, in seconds. */
const SECONDS_SUFFIX = 's';

/**
 * Free-text fields a wire family's body carries. They are never offers (no schema lists their values), so
 * they come from the family: fal's MiniMax music takes lyrics, and only a track with vocals sends them.
 */
const FAMILY_TEXT_FIELDS: Readonly<Partial<Record<WireFamilyId, readonly PanelField[]>>> = {
  'fal-music-minimax': [
    {
      key: 'lyrics',
      label: FIELD_LABELS.lyrics,
      choices: [],
      default: '',
      valueType: 'string',
      input: 'text',
      showWhen: { key: 'instrumental', value: 'false' },
    },
  ],
};

/**
 * Build the panel's view of a resolved catalogue (FR6). Shared by the read endpoint (over the active
 * catalogue) and the panel's fallback (over the baked one).
 *
 * @param catalogue - A gateway's resolved catalogue; only its VISIBLE models are listed.
 * @returns Each tab's models and fields, each tab's default, and whether transparency is available.
 */
export function buildPanelCatalogue(catalogue: MediaCatalogue): PanelCatalogue {
  const transparency = nativeAlphaModelFor(catalogue) !== null || cutoutModelFor(catalogue) !== null;
  const hasCutoutPass = cutoutModelFor(catalogue) !== null;
  const defaultIds = new Set(
    [...DEFAULT_LABELLED_ROLES]
      .map((role) => defaultModelFor(catalogue, role)?.id)
      .filter((id): id is string => id !== undefined),
  );

  const tabs = {} as Record<PanelTab, PanelModel[]>;
  const defaults = {} as Record<PanelTab, string | null>;

  for (const tab of PANEL_TABS) {
    const roles = TAB_ROLES[tab];
    const listed = catalogue.models.filter((model) => roles.includes(model.role));

    tabs[tab] = listed.map((model) =>
      toPanelModel(model, { isLabelledDefault: defaultIds.has(model.id), transparency, hasCutoutPass }),
    );
    defaults[tab] = defaultModelFor(catalogue, TAB_DEFAULT_ROLE[tab])?.id ?? null;
  }

  return { provider: catalogue.provider, tabs, defaults, transparency };
}

/**
 * The panel for a deployment that serves no media: every tab empty, so the panel shows its unavailable card.
 *
 * @returns An empty panel catalogue with no gateway.
 */
export function emptyPanelCatalogue(): PanelCatalogue {
  return {
    provider: null,
    tabs: { image: [], video: [], audio: [] },
    defaults: { image: null, video: null, audio: null },
    transparency: false,
  };
}

/**
 * The tabs a panel draws: Image and Video always, Sound only when it lists a model — absent, not disabled,
 * on a gateway that serves no audio.
 *
 * @param panel - The panel catalogue.
 * @returns The tabs, in draw order.
 */
export function panelTabsOf(panel: PanelCatalogue): PanelTab[] {
  return panel.tabs.audio.length > 0 ? ['image', 'video', 'audio'] : ['image', 'video'];
}

/**
 * The model a tab shows: the one the user picked, else the tab's default, else its first model — or
 * `undefined` when the tab lists nothing.
 *
 * @param panel - The panel catalogue.
 * @param tab - The tab.
 * @param pickedId - The model id the user picked, or the empty string for none.
 * @returns The model to draw.
 */
export function panelModelFor(panel: PanelCatalogue, tab: PanelTab, pickedId: string): PanelModel | undefined {
  const models = panel.tabs[tab];

  return (
    models.find((model) => model.id === pickedId) ??
    models.find((model) => model.id === panel.defaults[tab]) ??
    models[0]
  );
}

/**
 * Whether a field is in play for these values — a hidden field is neither drawn nor sent.
 *
 * @param field - The field.
 * @param fields - Every field of the same model (the one `showWhen` names is among them).
 * @param values - The values the user has set, by field key.
 * @returns True when the field is drawn and sent.
 */
export function fieldShown(field: PanelField, fields: readonly PanelField[], values: Record<string, string>): boolean {
  if (!field.showWhen) {
    return true;
  }

  const controlling = fields.find((candidate) => candidate.key === field.showWhen?.key);

  return (values[field.showWhen.key] ?? controlling?.default) === field.showWhen.value;
}

/**
 * The request a panel form sends — one builder, so the quote and the Generate cannot disagree.
 *
 * Each shown field is sent as its option (a boolean or number converted from the `<select>`'s string),
 * the clip length as `durationSeconds`, free text only when there is some; a prompt-only model
 * (`capabilities.imageInput: false`) adds `imageInput: false`, which is how its price rows are keyed.
 *
 * @param model - The picked model.
 * @param values - The values the user has set, by field key (a missing key takes the field's default).
 * @param prompt - The prompt (or, for speech, the words to speak).
 * @returns The media request.
 */
export function buildPanelRequest(model: PanelModel, values: Record<string, string>, prompt: string): PanelRequest {
  const options: Record<string, string | number | boolean> = {};
  let durationSeconds: number | undefined;

  for (const field of model.fields) {
    const value = values[field.key] ?? field.default;

    // A field that is not in play is not sent (lyrics on an instrumental track would be refused).
    if (!fieldShown(field, model.fields, values)) {
      continue;
    }

    // Free text is sent only when there is some — an empty string is "not given", never a value.
    if (field.input === 'text') {
      if (value.trim()) {
        options[field.key] = value;
      }

      continue;
    }

    if (field.key === DURATION_FIELD_KEY) {
      durationSeconds = Number(value);
      continue;
    }

    options[field.key] = wireValue(field.valueType, value);
  }

  if (model.capabilities.imageInput === false) {
    options.imageInput = false;
  }

  return { model: model.id, prompt, options, durationSeconds };
}

/**
 * The note shown when the quote priced a different model than the one picked — a transparent request
 * re-pointed to a native-alpha model (D2) — or `null` when they agree.
 *
 * @param picked - The model the user picked.
 * @param quotedModel - The model the quote priced, or `null` before a quote.
 * @param models - The tab's models, for the priced model's label.
 * @returns The sentence, or `null`.
 */
export function repointNote(
  picked: PanelModel | undefined,
  quotedModel: string | null,
  models: readonly PanelModel[],
): string | null {
  if (!picked || !quotedModel || quotedModel === picked.id) {
    return null;
  }

  const quotedLabel = (models.find((model) => model.id === quotedModel)?.label ?? quotedModel).replace(
    DEFAULT_SUFFIX,
    '',
  );

  return `${picked.label} has no alpha channel, so a transparent image renders on ${quotedLabel} — the price shown is ${quotedLabel}'s.`;
}

/**
 * Fetches the active panel catalogue from the read endpoint, giving up after `timeoutMs`.
 *
 * Never throws and never logs: a failed, slow or malformed answer resolves `null`, and the panel then
 * draws the baked catalogue without a word (the server still refuses anything the active list does not
 * allow, so no money moves on a stale view).
 *
 * @param fetcher - The fetch to use (the browser's, or a test double).
 * @param timeoutMs - How long to wait, in milliseconds.
 * @returns The served panel catalogue, or `null` on any failure.
 */
export async function loadPanelCatalogue(
  fetcher: typeof fetch = fetch,
  timeoutMs: number = PANEL_CATALOGUE_TIMEOUT_MS,
): Promise<PanelCatalogue | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(PANEL_CATALOGUE_URL, { signal: controller.signal });

    if (!response.ok) {
      return null;
    }

    const body: unknown = await response.json();

    return isPanelCatalogue(body) ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * True when a value has the panel catalogue's shape — every tab a list of models with fields — so a
 * malformed answer falls back instead of crashing the form.
 *
 * @param value - The parsed response body.
 * @returns Whether it can be drawn.
 */
export function isPanelCatalogue(value: unknown): value is PanelCatalogue {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Partial<PanelCatalogue>;

  if (typeof candidate.tabs !== 'object' || candidate.tabs === null || typeof candidate.defaults !== 'object') {
    return false;
  }

  const tabs = candidate.tabs as Partial<Record<PanelTab, unknown>>;

  return PANEL_TABS.every(
    (tab) =>
      Array.isArray(tabs[tab]) &&
      (tabs[tab] as unknown[]).every(
        (model) =>
          typeof model === 'object' &&
          model !== null &&
          typeof (model as PanelModel).id === 'string' &&
          Array.isArray((model as PanelModel).fields),
      ),
  );
}

/** What one model's panel entry depends on beyond the model itself. */
interface PanelModelContext {
  /** True when the model is the default of a role whose default is labelled. */
  isLabelledDefault: boolean;

  /** True when the gateway can deliver transparency by any route. */
  transparency: boolean;

  /** True when the gateway has a visible cut-out pass. */
  hasCutoutPass: boolean;
}

/** One visible catalogue model as the panel lists it: label, offered fields, then the derived ones. */
function toPanelModel(model: CatalogueModel, context: PanelModelContext): PanelModel {
  const baseLabel = Object.hasOwn(PANEL_MODEL_LABELS, model.id) ? PANEL_MODEL_LABELS[model.id] : model.label;
  const label = context.isLabelledDefault ? `${baseLabel}${DEFAULT_SUFFIX}` : baseLabel;
  const offered = Object.entries(model.offers).map(([key, values]) => offeredField(key, values, model.defaults[key]));
  const background = model.role === 'image' ? backgroundField(model, context) : null;
  const text = FAMILY_TEXT_FIELDS[model.family] ?? [];

  return {
    id: model.id,
    label,
    role: model.role,
    fields: [...offered, ...(background ? [background] : []), ...text.map((field) => ({ ...field }))],
    capabilities: { ...model.capabilities },
  };
}

/** A dropdown for one offered option, its choices in offer order. */
function offeredField(
  optionKey: string,
  values: ReadonlyArray<MediaOptionValue>,
  defaultValue: MediaOptionValue | undefined,
): PanelField {
  const defaultString = String(defaultValue ?? values[0] ?? '');

  return {
    key: optionKey === DURATION_OPTION_KEY ? DURATION_FIELD_KEY : optionKey,
    label: Object.hasOwn(FIELD_LABELS, optionKey) ? FIELD_LABELS[optionKey] : optionKey,
    choices: values.map((value) => ({
      value: String(value),
      label: choiceLabel(optionKey, value, String(value) === defaultString),
    })),
    default: defaultString,
    valueType: valueTypeOf(values),
  };
}

/** The words for one option value. */
function choiceLabel(optionKey: string, value: MediaOptionValue, isDefault: boolean): string {
  const valueString = String(value);

  if (optionKey === DURATION_OPTION_KEY) {
    return `${valueString}${SECONDS_SUFFIX}`;
  }

  const words = CHOICE_LABELS[optionKey]?.[valueString] ?? valueString;

  return isDefault && DEFAULT_MARKED_OPTIONS.has(optionKey) ? `${words}${DEFAULT_SUFFIX}` : words;
}

/** How an option's values are sent, read from the values themselves. */
function valueTypeOf(values: ReadonlyArray<MediaOptionValue>): PanelFieldValueType {
  const first = values[0];

  if (typeof first === 'boolean') {
    return 'boolean';
  }

  return typeof first === 'number' ? 'number' : 'string';
}

/** A `<select>`'s string converted to the type its option is sent as. */
function wireValue(valueType: PanelFieldValueType, value: string): string | number | boolean {
  if (valueType === 'boolean') {
    return value === 'true';
  }

  return valueType === 'number' ? Number(value) : value;
}

/**
 * 🔴 THE BACKGROUND CONTROL IS DERIVED FROM THE CATALOGUE'S CAPABILITIES, NEVER HAND-ATTACHED.
 *
 * Offered on an image model when the gateway can deliver alpha at all, and this model can reach it: it
 * renders alpha itself (`nativeAlpha` — "no extra cost"), or the gateway has a priced cut-out pass (a
 * second stage, whose price the quote adds). A model with neither gets no control, so the panel never
 * offers a transparency the quote would refuse.
 */
function backgroundField(model: CatalogueModel, context: PanelModelContext): PanelField | null {
  const native = model.capabilities.nativeAlpha === true;

  if (!context.transparency || !(native || context.hasCutoutPass)) {
    return null;
  }

  return {
    key: TRANSPARENT_FIELD_KEY,
    label: FIELD_LABELS.transparent,
    choices: [
      { value: 'false', label: native ? 'Opaque' : 'Opaque — JPG' },

      /*
       * The COST is in the label because it differs by model and the user cannot see why: a cut-out is a
       * second priced stage; a native-alpha model gets transparency in the same call.
       */
      { value: 'true', label: native ? 'Transparent — PNG, no extra cost' : 'Transparent — PNG' },
    ],
    default: 'false',
    valueType: 'boolean',
  };
}
