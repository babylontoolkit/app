/**
 * HOW A TRANSPARENCY REQUEST IS REALIZED PER GATEWAY (SPEC §4.16, T8).
 *
 * Every assertion here stands in front of a failure that costs money or ships the wrong pixels while
 * reporting success — the §4.16 failure that already shipped once (a logo with a grey box baked in,
 * over a navy hero, where a dark box does not announce itself).
 *
 * Three properties, and each one fails silently in a different direction:
 *
 *  1. **KIE is byte-identical to the pre-T8 behaviour** (render jpg, deliver png, second priced stage,
 *     flat-backdrop directive). This is the AC7 control: the whole point of extracting the intent half
 *     was that the incumbent gateway must not move.
 *  2. **No live gateway has a native-alpha model** (Comet's `gpt-image-1.5` was the only one, and Comet
 *     stopped being a media gateway on 2026-10-01). KIE and fal both reach alpha through a priced
 *     cut-out pass on the REQUESTED model.
 *  3. **An unservable transparency is REFUSED, never downgraded.** Downgrading delivers exactly the
 *     thing the user paid extra not to get, and says "done" while doing it.
 *
 * ⚠️ Pure module, no env, no network — deliberately. The realization decision is the one thing that
 * must be identical in a unit test and in production, so nothing in it may depend on configuration.
 */
import { describe, expect, it } from 'vitest';
import {
  cutoutModelFor,
  hasCutoutPass,
  imageModelCapability,
  isRefusal,
  nativeAlphaModelFor,
  realizeImageDelivery,
  supportsTransparency,
  type ImageDelivery,
  type ImageDeliveryRefusal,
  type RealizeInput,
} from './image-capabilities';

/** A realization request with the two gateway facts spelled out at every call site. */
function realize(overrides: Partial<RealizeInput> = {}): ImageDelivery | ImageDeliveryRefusal {
  return realizeImageDelivery({
    provider: 'KIE',
    model: 'nano-banana-2',
    wantsAlpha: false,
    explicitFormat: 'jpg',
    cutoutAvailable: true,
    ...overrides,
  });
}

/** Narrowing helper — a refusal reaching an assertion about a delivery must say so, not read `undefined`. */
function delivery(result: ImageDelivery | ImageDeliveryRefusal): ImageDelivery {
  if (isRefusal(result)) {
    throw new Error(`expected a delivery, got a refusal: ${result.refused}`);
  }

  return result;
}

describe('nativeAlphaModelFor — which model on this gateway can actually do alpha', () => {
  it('answers nano-banana-3 on KIE (D2), and keeps a requested Seedream 5.5 — both render real alpha', () => {
    /*
     * Since 2026-12-15 Nano Banana 3 and Seedream 5.5 take `background: "transparent"`. Nano Banana 3
     * is declared FIRST, so it is the model a transparent request on any other KIE model moves to.
     */
    expect(nativeAlphaModelFor('KIE')).toBe('nano-banana-3');
    expect(nativeAlphaModelFor('KIE', 'nano-banana-2')).toBe('nano-banana-3');
    expect(nativeAlphaModelFor('KIE', 'seedream/5-5-text-to-image')).toBe('seedream/5-5-text-to-image');
  });

  it('still has NO alpha on the older KIE models — Nano Banana 2 / Pro, Flux, Seedream 5 Pro stay flat RGB', () => {
    for (const model of [
      'nano-banana-2',
      'nano-banana-pro',
      'flux-2/pro',
      'flux-3/klein-text-to-image',
      'seedream/5-pro',
    ]) {
      expect(imageModelCapability('KIE', model), model).toBeUndefined();
    }
  });

  it('skips a native-alpha model the active list cannot price (an unadopted promoted list, D7)', () => {
    const pricedOnlySeedream = (model: string) => model === 'seedream/5-5-text-to-image';

    expect(nativeAlphaModelFor('KIE', 'nano-banana-2', pricedOnlySeedream)).toBe('seedream/5-5-text-to-image');
    expect(nativeAlphaModelFor('KIE', 'nano-banana-3', () => false)).toBeNull();
  });

  it('has NOTHING on fal either — its native-alpha model is deliberately unused', () => {
    expect(nativeAlphaModelFor('FAL')).toBeNull();
    expect(nativeAlphaModelFor('FAL', 'fal-ai/nano-banana-2')).toBeNull();
  });

  it('treats an UNKNOWN model as incapable — the safe direction', () => {
    /*
     * Absent from the table means "we have never measured this", and the two ways of being wrong are
     * not symmetrical: optimistically assuming alpha ships an opaque image against a paid-for
     * transparent request (silent), while pessimistically assuming none costs a second stage (visible
     * on the quote).
     */
    expect(imageModelCapability('KIE', 'gpt-image-1.5')).toBeUndefined();
    expect(imageModelCapability('FAL', 'gpt-image-9')).toBeUndefined();
  });
});

describe('supportsTransparency — whether the panel may offer the control at all', () => {
  it('is true on KIE (native alpha) and on fal (the cut-out pass) — the mechanism, not just the answer', () => {
    /*
     * ⚠️ `true` for both passes for `() => true`, so the mechanism is pinned too: KIE's `true` comes from
     * its native-alpha model, fal's from its cut-out (fal has no native-alpha model in use).
     */
    expect(supportsTransparency('KIE')).toBe(true);
    expect(nativeAlphaModelFor('KIE')).toBe('nano-banana-3');
    expect(supportsTransparency('FAL')).toBe(true);
    expect(nativeAlphaModelFor('FAL')).toBeNull();
    expect(hasCutoutPass('FAL')).toBe(true);
  });
});

describe('the cut-out pass is per gateway (media-gateways T4)', () => {
  it('FAL supports transparency through a cut-out pass', () => {
    /*
     * fal has a native-alpha model in its catalogue and it is deliberately NOT used — so fal's `true`
     * must come from the cut-out, never from the capability table. Asserting the mechanism, not just
     * the answer: `() => true` passes the first line and fails the next two.
     */
    expect(supportsTransparency('FAL')).toBe(true);
    expect(nativeAlphaModelFor('FAL')).toBeNull();
    expect(hasCutoutPass('FAL')).toBe(true);
    expect(cutoutModelFor('FAL')).toBe('fal-ai/bria/background/remove');

    // Realized exactly like KIE: same requested model, a second stage, jpg render → png file.
    expect(realize({ provider: 'FAL', model: 'fal-ai/nano-banana-2', wantsAlpha: true })).toEqual({
      model: 'fal-ai/nano-banana-2',
      cutout: true,
      renderFormat: 'jpg',
      finalFormat: 'png',
      cutoutPrompt: true,
    });
  });

  it('keeps KIE on Recraft — byte-identical to before T4', () => {
    expect(cutoutModelFor('KIE')).toBe('recraft/remove-background');
    expect(hasCutoutPass('KIE')).toBe(true);
  });

  it('every gateway answers, and no two share a cut-out id', () => {
    const ids = (['KIE', 'FAL'] as const).map((provider) => cutoutModelFor(provider));

    expect(ids.every((id) => id !== null)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('realizeImageDelivery — opaque requests', () => {
  it('passes an explicit jpg straight through, on both gateways', () => {
    for (const provider of ['KIE', 'FAL'] as const) {
      expect(realize({ provider, model: 'm', explicitFormat: 'jpg' })).toEqual({
        model: 'm',
        cutout: false,
        renderFormat: 'jpg',
        finalFormat: 'jpg',
        cutoutPrompt: false,
      });
    }
  });

  it('passes an explicit png straight through — an opaque png is a legitimate ask', () => {
    // `toEqual`, not `toMatchObject`: `background` must be ABSENT on an opaque request.
    expect(realize({ provider: 'FAL', model: 'fal-ai/nano-banana-2', explicitFormat: 'png' })).toEqual({
      model: 'fal-ai/nano-banana-2',
      cutout: false,
      renderFormat: 'png',
      finalFormat: 'png',
      cutoutPrompt: false,
    });
  });
});

/** No native-alpha model is billable — the shape of a KIE list promoted before Nano Banana 3 existed. */
const NOTHING_NATIVE_PRICED = () => false;

describe('realizeImageDelivery — KIE, native alpha (D2)', () => {
  it('renders a transparent request natively on nano-banana-3: one task, background transparent, png', () => {
    expect(realize({ provider: 'KIE', model: 'nano-banana-2', wantsAlpha: true })).toEqual({
      model: 'nano-banana-3',
      cutout: false,
      background: 'transparent',
      renderFormat: 'png',
      finalFormat: 'png',
      cutoutPrompt: false,
    });
  });

  it('re-points a non-alpha model to nano-banana-3 — the quote then prices THAT row', () => {
    expect(delivery(realize({ provider: 'KIE', model: 'flux-3/klein-text-to-image', wantsAlpha: true })).model).toBe(
      'nano-banana-3',
    );
  });

  it('keeps a requested native-alpha model (Seedream 5.5) rather than moving it', () => {
    expect(delivery(realize({ provider: 'KIE', model: 'seedream/5-5-text-to-image', wantsAlpha: true })).model).toBe(
      'seedream/5-5-text-to-image',
    );
  });
});

describe('realizeImageDelivery — KIE without a priced native-alpha model, the AC7 control', () => {
  it('is byte-identical to the pre-T8 cut-out behaviour', () => {
    /*
     * jpg IN, png OUT, a second priced stage, and the flat-backdrop directive. The render is jpg on
     * purpose — the alpha comes from stage 2 regardless, and Recraft caps its INPUT at 5MB, which a 2K
     * PNG (measured 4-6MB) blows.
     */
    expect(
      realize({ provider: 'KIE', model: 'nano-banana-2', wantsAlpha: true, isPriced: NOTHING_NATIVE_PRICED }),
    ).toEqual({
      model: 'nano-banana-2',
      cutout: true,
      renderFormat: 'jpg',
      finalFormat: 'png',
      cutoutPrompt: true,
    });
  });

  it('never sets `background` on a cut-out', () => {
    expect(
      delivery(realize({ provider: 'KIE', wantsAlpha: true, isPriced: NOTHING_NATIVE_PRICED })).background,
    ).toBeUndefined();
  });

  it('keeps the REQUESTED model — there is nothing billable to substitute to', () => {
    expect(
      delivery(realize({ provider: 'KIE', model: 'flux-2-pro', wantsAlpha: true, isPriced: NOTHING_NATIVE_PRICED }))
        .model,
    ).toBe('flux-2-pro');
  });
});

describe('realizeImageDelivery — a transparency that cannot be served is REFUSED', () => {
  it('refuses when the gateway has neither native alpha nor a priced cut-out', () => {
    /*
     * 🔴 THE MUTATION TARGET. Falling through to an opaque render here delivers precisely the thing
     * the user paid extra not to get and calls it a success — the failure this whole module exists to
     * make impossible.
     */
    const result = realize({
      provider: 'KIE',
      wantsAlpha: true,
      cutoutAvailable: false,
      isPriced: NOTHING_NATIVE_PRICED,
    });

    expect(isRefusal(result)).toBe(true);
    expect((result as ImageDeliveryRefusal).refused).toMatch(/KIE/);
  });

  it('says what to do instead, naming the opt-out the caller can actually type', () => {
    const result = realize({
      provider: 'KIE',
      wantsAlpha: true,
      cutoutAvailable: false,
      isPriced: NOTHING_NATIVE_PRICED,
    }) as ImageDeliveryRefusal;

    // A refusal that names no remedy gets read as the feature being broken (`build-failure.ts`).
    expect(result.refused).toMatch(/transparent: false/);
  });

  it('does NOT refuse the same request when the cut-out IS available (the control)', () => {
    // Without this, the refusal test passes for a function that refuses every transparent request.
    expect(isRefusal(realize({ provider: 'KIE', wantsAlpha: true, cutoutAvailable: true }))).toBe(false);
  });

  it('never refuses an OPAQUE request, cut-out available or not', () => {
    expect(isRefusal(realize({ provider: 'KIE', wantsAlpha: false, cutoutAvailable: false }))).toBe(false);
  });
});

describe('isRefusal', () => {
  it('discriminates the two shapes', () => {
    expect(isRefusal({ refused: 'no' })).toBe(true);
    expect(isRefusal({ model: 'm', cutout: false, renderFormat: 'jpg', finalFormat: 'jpg', cutoutPrompt: false })).toBe(
      false,
    );
  });
});
