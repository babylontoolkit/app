/**
 * THE MEDIA PANEL'S FIELD DERIVATION (SPEC §4.16, FR7; `data-driven-media-model-catalogue` FR6).
 *
 * ## Why this file exists
 *
 * The independent verifier's mutation was a single early `return model` from the Background derivation —
 * which deletes the Background control from every model on every gateway, i.e. **removes transparency
 * from the product** — and the suite stayed green at 1113 tests. There was no `MediaPanel` spec of any
 * kind, so the provider-aware model lists, the derived field and the remount guard were all
 * unverified. That is the shape this repo keeps recording: the stores were right, the routes were
 * right, and every defect lived in the wiring nothing exercised.
 *
 * ## What is under test, and what deliberately is not
 *
 * Since `data-driven-media-model-catalogue` T7 the panel's lists are DATA: `buildPanelCatalogue` turns a
 * gateway's resolved catalogue into tabs, fields and defaults, and the panel draws whatever
 * `GET /api/media/catalogue` serves (or the baked catalogue when that fails). The derivation is pure and is
 * tested here over each gateway's BAKED catalogue — exactly what the panel shows with nothing promoted.
 * Rendering the panel against a served catalogue is `media-catalogue-panel.spec.tsx`'s job.
 *
 * ⚠️ Every assertion here is about the OFFER. Whether a transparent request can actually be SERVED is
 * the quote's job and is covered in `media.spec.ts`.
 */
import { describe, expect, it } from 'vitest';
import { bakedMediaCatalogue, type MediaCatalogue } from '~/lib/media/media-catalogue';
import {
  buildPanelCatalogue,
  buildPanelRequest,
  emptyPanelCatalogue,
  panelTabsOf,
  repointNote,
  type PanelCatalogue,
  type PanelField,
  type PanelModel,
  type PanelTab,
} from '~/lib/media/panel-catalogue';
import { validatePanelSoundRequest } from '~/lib/media/sound-request';

/** The gateways that can actually serve a render — `null` is the absence of one, never a third gateway. */
const GATEWAYS = ['KIE', 'FAL'] as const;

/** The two tabs every gateway draws. */
const KINDS = ['image', 'video'] as const;

/** A gateway's panel as drawn with nothing promoted. */
const panelOf = (provider: (typeof GATEWAYS)[number]): PanelCatalogue =>
  buildPanelCatalogue(bakedMediaCatalogue(provider));

/** One tab's models on one gateway. */
const tabOf = (provider: (typeof GATEWAYS)[number], tab: PanelTab): PanelModel[] => panelOf(provider).tabs[tab];

const ids = (models: readonly PanelModel[]): string[] => models.map((model) => model.id);
const byId = (models: readonly PanelModel[], id: string): PanelModel => models.find((model) => model.id === id)!;
const backgroundOf = (model: PanelModel): PanelField | undefined =>
  model.fields.find((field) => field.key === 'transparent');
const choiceLabels = (field: PanelField | undefined): string =>
  (field?.choices ?? []).map((choice) => choice.label).join('|');

/** A catalogue whose capabilities are rewritten — to prove the control follows the data, not an id. */
function withCapabilities(
  catalogue: MediaCatalogue,
  change: (model: MediaCatalogue['models'][number]) => MediaCatalogue['models'][number],
): MediaCatalogue {
  return { ...catalogue, models: catalogue.models.map(change) };
}

describe('the Background control is DERIVED from the catalogue capabilities', () => {
  /*
   * CONTROL, and the one that would have caught the verifier's mutation: at least one model on each
   * gateway must actually GET the control. Every "is absent" assertion below is satisfied by a
   * function that never adds it, so without this the whole file passes for a product with no transparency.
   */
  it('offers it on KIE and on fal — the product HAS transparency (control)', () => {
    expect(backgroundOf(byId(tabOf('KIE', 'image'), 'nano-banana-2'))).toBeDefined();
    expect(backgroundOf(byId(tabOf('FAL', 'image'), 'fal-ai/nano-banana-2'))).toBeDefined();
  });

  it('offers it on EVERY KIE image model — natively on the alpha models, by re-point or cut-out on the rest', () => {
    const catalogue = bakedMediaCatalogue('KIE');

    for (const model of tabOf('KIE', 'image')) {
      const native = catalogue.models.find((entry) => entry.id === model.id)?.capabilities.nativeAlpha === true;
      const labels = choiceLabels(backgroundOf(model));

      expect(labels, `${model.id} should be offered transparency`).not.toBe('');
      expect(/no extra cost/.test(labels), `${model.id}: "no extra cost" only on a native model`).toBe(native);
    }
  });

  it('KIE has a native-alpha model (nano-banana-3)', () => {
    expect(choiceLabels(backgroundOf(byId(tabOf('KIE', 'image'), 'nano-banana-3')))).toMatch(/no extra cost/);
  });

  it('fal has none — every fal offer is a cut-out pass', () => {
    for (const model of tabOf('FAL', 'image')) {
      expect(choiceLabels(backgroundOf(model)), model.id).not.toMatch(/no extra cost/);
    }
  });

  it('follows the capability, not the id: a native flag flipped off loses "no extra cost"', () => {
    const flipped = withCapabilities(bakedMediaCatalogue('KIE'), (model) =>
      model.id === 'nano-banana-3' ? { ...model, capabilities: { ...model.capabilities, nativeAlpha: false } } : model,
    );

    expect(choiceLabels(backgroundOf(byId(buildPanelCatalogue(flipped).tabs.image, 'nano-banana-3')))).toBe(
      'Opaque — JPG|Transparent — PNG',
    );
  });

  it('offers it on no model of a gateway with no native-alpha model and no cut-out pass', () => {
    const catalogue = bakedMediaCatalogue('FAL');
    const noCutout = { ...catalogue, models: catalogue.models.filter((model) => model.role !== 'cutout') };
    const panel = buildPanelCatalogue(noCutout);

    expect(panel.transparency).toBe(false);
    expect(panel.tabs.image.length).toBeGreaterThan(0);

    for (const model of panel.tabs.image) {
      expect(backgroundOf(model), model.id).toBeUndefined();
    }
  });

  it('notes the re-point when the quote prices a different model, and stays silent when it does not', () => {
    const images = tabOf('KIE', 'image');
    const flux = byId(images, 'flux-3/klein-text-to-image');

    expect(repointNote(flux, 'nano-banana-3', images)).toMatch(/renders on Nano Banana 3 .* Nano Banana 3's/);
    expect(repointNote(flux, 'flux-3/klein-text-to-image', images)).toBeNull();
    expect(repointNote(flux, null, images)).toBeNull();
  });

  it('never puts a Background control on a video or sound model', () => {
    for (const provider of GATEWAYS) {
      for (const model of [...tabOf(provider, 'video'), ...tabOf(provider, 'audio')]) {
        expect(backgroundOf(model), `${provider}/${model.id} must not offer transparency`).toBeUndefined();
      }
    }
  });

  it('builds each call from scratch — a second build does not stack a duplicate control', () => {
    const catalogue = bakedMediaCatalogue('FAL');
    const first = buildPanelCatalogue(catalogue);
    const second = buildPanelCatalogue(catalogue);
    const model = byId(second.tabs.image, 'fal-ai/nano-banana-2');

    expect(model.fields.filter((field) => field.key === 'transparent')).toHaveLength(1);
    expect(model.fields.map((field) => field.key)).toEqual(
      byId(first.tabs.image, 'fal-ai/nano-banana-2').fields.map((field) => field.key),
    );
  });
});

describe('the KIE catalogue (update-all-kie-models T6)', () => {
  it('opens on nano-banana-3 — the gateway default, labelled so, with 8K', () => {
    const panel = panelOf('KIE');
    const first = panel.tabs.image[0];

    expect(panel.defaults.image).toBe('nano-banana-3');
    expect(first.id).toBe('nano-banana-3');
    expect(first.label).toBe('Nano Banana 3 (default)');
    expect(first.fields.find((field) => field.key === 'resolution')!.choices.map((choice) => choice.value)).toEqual([
      '1K',
      '2K',
      '4K',
      '8K',
    ]);
  });

  it('offers the newest model in each family', () => {
    expect(ids(tabOf('KIE', 'image'))).toEqual(
      expect.arrayContaining(['seedream/5-5-text-to-image', 'flux-3/klein-text-to-image']),
    );
    expect(ids(tabOf('KIE', 'video'))).toEqual(
      expect.arrayContaining([
        'kling-4.0/reference-to-video',
        'bytedance/seedance-2-5',
        'bytedance/seedance-2-5-flash',
      ]),
    );
  });

  it('offers veo3_lite as the only Google video, and no retired id', () => {
    const catalogue = bakedMediaCatalogue('KIE');
    const google = catalogue.models.filter((model) => model.role === 'google-video').map((model) => model.id);
    const offered = [...ids(tabOf('KIE', 'image')), ...ids(tabOf('KIE', 'video'))];

    expect(google).toEqual(['veo3_lite']);
    expect(offered).toContain('veo3_lite');
    expect(offered.filter((id) => Object.hasOwn(catalogue.retired, id))).toEqual([]);
    expect(Object.keys(catalogue.retired)).toEqual(expect.arrayContaining(['veo3', 'veo3_fast']));
  });

  it('sends Seedance as prompt-only from its capability, not from a `bytedance/` id prefix', () => {
    const seedance = byId(tabOf('KIE', 'video'), 'bytedance/seedance-2-5');
    const kling = byId(tabOf('KIE', 'video'), 'kling-3.0/video');

    expect(buildPanelRequest(seedance, {}, 'a city').options.imageInput).toBe(false);
    expect(buildPanelRequest(kling, {}, 'a city').options).not.toHaveProperty('imageInput');
    expect(buildPanelRequest({ ...seedance, capabilities: {} }, {}, 'a city').options).not.toHaveProperty('imageInput');
  });
});

/**
 * 🔴 THREE GATEWAY STATES, NOT TWO (2026-08-11).
 *
 * A deployment can serve NO media at all, and that state must draw NOTHING to choose from — the panel
 * renders its unavailable card off exactly this emptiness. It once took the `else` of a two-branch ternary
 * and drew KIE's catalogue on a box that could serve none of it.
 */
describe('the panel catalogue for a gateway', () => {
  it('is EMPTY when there is no gateway — the defect this replaced', () => {
    const none = emptyPanelCatalogue();

    expect(none.provider).toBeNull();
    expect(none.tabs).toEqual({ image: [], video: [], audio: [] });
    expect(buildPanelCatalogue(bakedMediaCatalogue('Comet')).tabs.image).toEqual([]);
  });

  /*
   * THE CONTROL: every real gateway offers models for both kinds. Every "is empty" assertion above is
   * satisfied by a builder that returns nothing for everything — a product with no media generation.
   */
  it('CONTROL — every real gateway offers models for both kinds', () => {
    for (const provider of GATEWAYS) {
      for (const kind of KINDS) {
        expect(tabOf(provider, kind).length, `${provider}/${kind} must offer something`).toBeGreaterThan(0);
      }
    }
  });

  it("lists each gateway's OWN visible catalogue, in list order, for each kind", () => {
    for (const provider of GATEWAYS) {
      const catalogue = bakedMediaCatalogue(provider);

      expect(ids(tabOf(provider, 'image'))).toEqual(
        catalogue.models.filter((model) => model.role === 'image').map((model) => model.id),
      );
      expect(ids(tabOf(provider, 'video'))).toEqual(
        catalogue.models
          .filter((model) => model.role === 'video' || model.role === 'google-video')
          .map((model) => model.id),
      );
    }
  });

  it('offers fal its own catalogue — Background on every image, no cut-out model', () => {
    const image = tabOf('FAL', 'image');

    expect(ids(image)).toContain('fal-ai/nano-banana-2');
    expect(ids(image)).not.toContain('fal-ai/bria/background/remove');
    expect(ids(image).every((id) => id.startsWith('fal-ai/'))).toBe(true);

    for (const model of image) {
      expect(backgroundOf(model), `${model.id} has no Background control`).toBeDefined();
    }

    expect(ids(tabOf('FAL', 'video'))).toEqual([
      'fal-ai/kling-video/v3/standard/text-to-video',
      'fal-ai/kling-video/v3/pro/text-to-video',
      'xai/grok-imagine-video/text-to-video',
      'fal-ai/veo3/fast',
      'fal-ai/veo3',
    ]);
  });

  it('never lists a cut-out pass on KIE either', () => {
    expect(ids(tabOf('KIE', 'image'))).not.toContain('recraft/remove-background');
  });

  /*
   * The catalogues are disjoint, which is what makes "the fal list" and "the KIE list" different claims.
   */
  it('offers disjoint catalogues per gateway', () => {
    for (const kind of KINDS) {
      const kie = new Set(ids(tabOf('KIE', kind)));

      expect(
        ids(tabOf('FAL', kind)).filter((id) => kie.has(id)),
        kind,
      ).toEqual([]);
    }
  });
});

/**
 * Sound (§4.16). The tab is built from the catalogue's sound roles, so it is present wherever the gateway
 * prices a visible sound model, and its controls come from the models' offers — never from a gateway name.
 */
const fieldsOf = (provider: (typeof GATEWAYS)[number]): Map<string, PanelField[]> =>
  new Map(tabOf(provider, 'audio').map((model) => [model.id, model.fields]));

describe('the Sound tab is per gateway', () => {
  it('shows the Sound tab on FAL with ElevenLabs voices, a length on effects and lyrics on music', () => {
    const sound = tabOf('FAL', 'audio');

    expect(panelTabsOf(panelOf('FAL'))).toEqual(['image', 'video', 'audio']);
    expect(ids(sound)).toEqual([
      'fal-ai/elevenlabs/sound-effects/v2',
      'fal-ai/minimax-music/v2.6',
      'fal-ai/elevenlabs/tts/multilingual-v2',
      'fal-ai/elevenlabs/tts/turbo-v2.5',
    ]);

    const voice = fieldsOf('FAL')
      .get('fal-ai/elevenlabs/tts/multilingual-v2')!
      .find((field) => field.key === 'voice')!;

    expect(voice.default).toBe('Rachel');
    expect(voice.choices[0]).toEqual({ value: 'Rachel', label: 'Rachel (default)' });

    const length = fieldsOf('FAL')
      .get('fal-ai/elevenlabs/sound-effects/v2')!
      .find((field) => field.key === 'duration')!;

    expect(length.default).toBe('5');
    expect(Math.max(...length.choices.map((choice) => Number(choice.value)))).toBe(22);

    const music = fieldsOf('FAL').get('fal-ai/minimax-music/v2.6')!;

    expect(music.map((field) => field.key)).toEqual(['instrumental', 'lyrics']);
    expect(music.find((field) => field.key === 'lyrics')).toMatchObject({
      input: 'text',
      showWhen: { key: 'instrumental', value: 'false' },
    });
  });

  it("still shows KIE's sound fields on KIE, under the panel's labels", () => {
    const sound = tabOf('KIE', 'audio');

    expect(panelTabsOf(panelOf('KIE'))).toEqual(['image', 'video', 'audio']);
    expect(ids(sound)).toEqual([
      'suno/generate-sounds',
      'suno/generate-music',
      'elevenlabs/text-to-speech-multilingual-v2',
      'elevenlabs/text-to-speech-turbo-2-5',
      'elevenlabs/text-to-speech-v4',
      'elevenlabs/text-to-speech-v4-turbo',
    ]);

    const keys = new Map(sound.map((model) => [model.id, model.fields.map((field) => field.key)]));

    expect(keys.get('suno/generate-sounds')).toEqual(['loop']);
    expect(keys.get('suno/generate-music')).toEqual(['instrumental']);
    expect(keys.get('elevenlabs/text-to-speech-multilingual-v2')).toEqual([]);
    expect(sound.map((model) => model.label)).toEqual([
      'Sound effect (default)',
      'Music track',
      'Speech — multilingual v2',
      'Speech — turbo 2.5 (cheaper)',
      'Speech — v4 (newest)',
      'Speech — v4 turbo (newest, cheaper)',
    ]);
  });

  /*
   * CONTROL: the tab must be able to VANISH. Both assertions above pass for a panel that always draws a
   * Sound tab, which is the bug this replaced in the other direction (a tab every quote refuses).
   */
  it('hides the Sound tab when the gateway has no visible sound model', () => {
    const catalogue = bakedMediaCatalogue('FAL');
    const soundRoles = new Set(['sound-effect', 'music', 'speech']);
    const silent = { ...catalogue, models: catalogue.models.filter((model) => !soundRoles.has(model.role)) };

    expect(buildPanelCatalogue(silent).tabs.audio).toEqual([]);
    expect(panelTabsOf(buildPanelCatalogue(silent))).toEqual(['image', 'video']);
    expect(panelTabsOf(emptyPanelCatalogue())).toEqual(['image', 'video']);
  });

  /*
   * Every DEFAULT the panel would send passes the route's validator on its own gateway — a default the
   * route refuses is a tab whose first Generate always fails.
   */
  it("the panel's default request for every sound model passes the gateway's validator", () => {
    for (const provider of GATEWAYS) {
      for (const model of tabOf(provider, 'audio')) {
        const request = buildPanelRequest(model, {}, 'upbeat arcade coin pickup chime');
        const result = validatePanelSoundRequest(
          {
            model: request.model,
            prompt: request.prompt,
            options: request.options,
            durationSeconds: request.durationSeconds,
          },
          provider,
        );

        expect(result, `${provider}/${model.id}`).toMatchObject({ ok: true });
      }
    }
  });
});
