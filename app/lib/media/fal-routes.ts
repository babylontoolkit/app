/**
 * fal.ai's wire facts (SPEC §4.16, `_specs/media-gateways_plan.md` T3) — the duration shapes and image
 * sizes a fal request body needs, per payload family.
 *
 * ## What decides the body now
 *
 * On fal the model id IS the submit path (`POST https://queue.fal.run/{id}`), so there is no second
 * spelling to drift — but the request bodies differ per family in ways nothing else in the platform
 * can see: Kling wants its duration as a STRING (`"5"`), Grok as an integer, Veo as `"8s"`; Seedream
 * takes an `image_size` where Nano Banana takes `aspect_ratio` + `resolution`.
 *
 * Since `data-driven-media-model-catalogue` T6 the service picks a body by the model's catalogue WIRE
 * FAMILY (FR5), never by an id table: `falVideoFamilyFor` maps a fal video family onto its duration
 * shape, `falWireDuration` spells the length, and `falDurationRefusal` refuses, before the debit, a
 * length the wire cannot express. Which fal models exist is the catalogue's answer (`baked-catalogue.ts`
 * and the promoted price list), never this file's.
 *
 * ## Client-safe on purpose
 *
 * Imports nothing from `~/lib/.server/**` (the panel ships in the browser bundle).
 *
 * ⚠️ **Built from fal's DOCUMENTED shapes** (each model's `https://fal.ai/models/<id>/llms.txt`, read
 * 2026-10-01). The paid render probe (`scripts/fal-media-probe.mjs`) could not run — fal answered 403
 * "Exhausted balance" — so nothing here has been confirmed by a render yet. Every shape decision lives
 * in this file and `fal-client.ts` so the probe can correct it in one place.
 */
import type { WireFamilyId } from './wire-families';

/** The video durations each family accepts, in SECONDS — the panel's choices and the quote's wall. */
export const FAL_VIDEO_DURATIONS: Readonly<Record<'video-kling' | 'video-grok' | 'video-veo', readonly number[]>> = {
  /* `"3"`–`"15"` on the wire (a string enum). */
  'video-kling': [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],

  /* `1`–`15` on the wire (an integer). */
  'video-grok': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],

  /* `"4s"` / `"6s"` / `"8s"` on the wire. */
  'video-veo': [4, 6, 8],
};

/**
 * The duration in the shape the family's wire wants, or `null` when it cannot be expressed.
 *
 * 🔴 NEVER ROUNDED. A per-second render is billed for `durationSeconds`; sending the nearest allowed
 * value instead renders a clip of a different length than the one debited — under-billed in one
 * direction, a short clip in the other. `falDurationRefusal` refuses those durations before the debit.
 * @param family - The fal video duration family.
 * @param seconds - The requested clip length in seconds.
 * @returns The wire value (`"5"`, `5` or `"8s"`), or `null`.
 */
export function falWireDuration(family: FalVideoFamily, seconds: number): string | number | null {
  if (!FAL_VIDEO_DURATIONS[family].includes(seconds)) {
    return null;
  }

  switch (family) {
    case 'video-kling':
      return String(seconds);

    case 'video-grok':
      return seconds;

    case 'video-veo':
      return `${seconds}s`;

    default: {
      const unreachable: never = family;
      return unreachable;
    }
  }
}

/** A fal video body's duration family — the three shapes `falWireDuration` can spell. */
export type FalVideoFamily = keyof typeof FAL_VIDEO_DURATIONS;

/**
 * The fal video duration shape of a catalogue wire family (FR5: the family, never the id, decides the
 * body), or `null` for a family that is not fal video.
 */
const FAL_VIDEO_FAMILY_BY_WIRE_FAMILY: Readonly<Partial<Record<WireFamilyId, FalVideoFamily>>> = {
  'fal-video-kling': 'video-kling',
  'fal-video-veo': 'video-veo',
  'fal-video-grok': 'video-grok',
};

/**
 * The fal video duration family a catalogue wire family sends, or `null` when it sends no fal video.
 * @param wireFamily - The model's catalogue wire family.
 * @returns The duration family, or `null`.
 */
export function falVideoFamilyFor(wireFamily: WireFamilyId): FalVideoFamily | null {
  return FAL_VIDEO_FAMILY_BY_WIRE_FAMILY[wireFamily] ?? null;
}

/**
 * Why a fal video length cannot be sent exactly — a sentence for a refusal BEFORE the debit — or `null`.
 * @param model - The model id, for the message.
 * @param family - The model's fal video duration family.
 * @param seconds - The requested clip length in seconds.
 * @returns The refusal, or `null` when the wire can express the length.
 */
export function falDurationRefusal(model: string, family: FalVideoFamily, seconds: number): string | null {
  if (falWireDuration(family, seconds) !== null) {
    return null;
  }

  return (
    `"${model}" renders ${FAL_VIDEO_DURATIONS[family].join(', ')} seconds only — ` +
    `${seconds}s cannot be rendered exactly, so it is refused rather than billed for one length and ` +
    'rendered at another.'
  );
}

/**
 * Seedream 4.5's `image_size` per aspect ratio.
 *
 * ⚠️ EXPLICIT SIZES, NOT fal's presets. The presets (`landscape_16_9` is 1024x576, `square_hd`
 * 1024x1024) are below this model's floor — its schema requires each side 1920–4096 OR a total of
 * 2560*1440 to 4096*4096 pixels — so a preset would be refused at fal after the debit. Each size here
 * sits at or above that floor.
 */
export const SEEDREAM_IMAGE_SIZES: Readonly<Record<string, { width: number; height: number }>> = {
  '16:9': { width: 2560, height: 1440 },
  '9:16': { width: 1440, height: 2560 },
  '1:1': { width: 2048, height: 2048 },
  '4:3': { width: 2304, height: 1728 },
  '3:4': { width: 1728, height: 2304 },
};
