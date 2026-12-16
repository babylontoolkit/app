/**
 * The protocol for using the built-in media tools, on EVERY turn that offers them (SPEC §4.16).
 *
 * ## Why this exists
 *
 * These four rules were written for the creation brief (`registry/create-project.ts`) and lived ONLY
 * there. But the tools themselves are offered on ordinary and `/slash` turns too — so the most
 * demanding media turn in the product, `/bt-landing redesign the landing page for <game>`, handed the
 * model three spending tools and no protocol whatsoever. Each missing rule has its own failure, and
 * they are the failures that were reported:
 *
 *  - ⚠️ **This bullet used to say "batch the calls".** It instructed ONE parallel round because
 *    `MEDIA_TURN_STEPS` was 3 and a second round exhausted the loop. Both halves are retired
 *    (2026-08-08): `MEDIA_TURN_STEPS` was dead code with no reader, and the cap that enforced the
 *    instruction (`MAX_MEDIA_ROUNDS`) refused three images a live design had asked for. A media turn
 *    now gets its own ceiling (`MEDIA_IMAGE_ROUNDS`, tool-policy.ts) and the model requests one image
 *    per call. **Never reinstate a batching instruction without re-checking that ceiling first** — the
 *    instruction only ever existed because the ceiling was too low.
 *  - **Artifacts are TEXT, not tools.** This is the documented pathology that killed the first
 *    media-enabled creation: with tools in scope the model emits `<boltArtifact>` as a TOOL CALL,
 *    which is `NoSuchToolError` — historically a dead generation after the tokens were spent.
 *    `tool-repair.ts` now bounces it, but a bounce still burns a round out of three, and the rule is
 *    what stops it happening at all. It is exactly "the artifact doesn't come back when we use the
 *    image tools from chat".
 *  - **Reference the returned paths verbatim.** The system prompt says never invent an asset path;
 *    a generated file does not exist yet when the model writes the code, so without an explicit
 *    carve-out the model reasonably refuses to reference it — or invents a different name that will
 *    never exist.
 *  - **Degrade while the render lands.** Async-enqueue means the code ships ~30s before the bytes.
 *    Without a styled fallback the page renders visibly broken in the meantime.
 *
 * ## Placement (this is load-bearing, §4.2.8)
 *
 * Returned as a note for the VOLATILE TAIL — it must be pushed AFTER the last cache breakpoint, like
 * `discussNote`. Whether media tools are offered varies per turn (`hasMediaTools` depends on the KIE
 * key and the project), so a breakpoint-covered position would re-write the ~110k-token file-context
 * entry at 2x whenever it changed.
 *
 * Creation does NOT use this: its brief already carries a richer, art-directed version, and sending
 * both would pay twice for two copies that can disagree.
 */

import { activeMediaCatalogue } from '~/lib/.server/media/active-catalogue';
import { isMediaGateway } from '~/lib/media/baked-catalogue';
import { catalogueModels, defaultModelFor, type MediaCatalogue } from '~/lib/media/media-catalogue';
import type { MediaRole } from '~/lib/media/media-catalogue-types';

/** The roles `generate_sound` serves; the note names that tool only when the catalogue has one of them. */
const SOUND_ROLES: readonly MediaRole[] = ['sound-effect', 'speech', 'music'];

/** The roles the model guidance names, with the words the note uses for each (cut-out is never picked). */
const GUIDED_ROLES: ReadonlyArray<readonly [MediaRole, string]> = [
  ['image', 'Images (`generate_image`)'],
  ['video', 'Video (`generate_video`)'],
  ['google-video', 'Google Veo video (only when the user asks for Veo — the most expensive video)'],
  ['sound-effect', 'Sound effects (`generate_sound`, kind=sound_effect)'],
  ['speech', 'Speech (`generate_sound`, kind=speech)'],
  ['music', 'Music (`generate_sound`, kind=music)'],
];

export interface MediaNoteInput {
  /** Media tools are actually in this turn's tool set — never advertise a capability that is absent. */
  hasMediaTools: boolean;

  /** The creation brief owns its own, richer copy of these rules. */
  isFirstBuildTurn: boolean;

  /**
   * Which phase of the creation plan this is (§4.4e), or `null` for the pre-phase single turn.
   *
   * 🔴 The suppression above exists because SOMETHING ELSE already carries this copy — the creation
   * brief did. A PHASE does not: the art phase's task is two sentences about reading `DESIGN.md`, not
   * the protocol. So a creation phase gets the note, and only the old single-turn creation is
   * suppressed. Getting this backwards is silent in the expensive direction: the model would be
   * handed `generate_image` with no statement of how paths come back, and the §4.16 rule it most
   * reliably breaks without one is "do not wait for the render".
   */
  creationPhase?: string | null;

  /**
   * The media gateway this turn's tools were built for. `generate_sound` is named only when its
   * catalogue serves an audio role (the SAME rule `createMediaTools` gates the tool on): the tool is
   * absent on a gateway with no audio, and a note naming it there advertises a capability the turn
   * does not have.
   */
  mediaProvider?: string | null;

  /**
   * The gateway's resolved catalogue. Optional: without it the note reads the ACTIVE catalogue
   * synchronously (`activeMediaCatalogue` — this function is synchronous and so is its caller's prompt
   * assembly). A caller that already awaited `loadActiveMediaCatalogue` passes it here.
   */
  catalogue?: MediaCatalogue;

  /**
   * Name the gateway's models and their defaults in the note (FR10, D6). For the MANAGED agent: its
   * provisioned tool definitions are hashed and stay model-free, so this uncached note is the only
   * place model guidance may go. The classic tools carry the same facts in their own descriptions.
   */
  listModels?: boolean;

  /** Overrides the audio check — tests only (a stub gateway with `sound: null`). */
  defaults?: { sound: unknown };
}

/**
 * The model guidance for one gateway, from its catalogue: each role's default and the other visible
 * models, in catalogue order. Empty when the gateway serves no media role.
 * @param catalogue The gateway's resolved catalogue.
 * @returns The note's model section, as lines.
 */
export function mediaModelGuidance(catalogue: MediaCatalogue): string[] {
  const roleLines = GUIDED_ROLES.flatMap(([role, label]) => {
    const fallback = defaultModelFor(catalogue, role);

    if (!fallback) {
      return [];
    }

    const others = catalogueModels(catalogue, role)
      .filter((model) => model.id !== fallback.id)
      .map((model) => `\`${model.id}\``);
    const alsoClause = others.length > 0 ? `; also ${others.join(', ')}` : '';

    return [`- ${label}: default \`${fallback.id}\`${alsoClause}.`];
  });

  if (roleLines.length === 0) {
    return [];
  }

  return [
    '',
    `## Media models on ${catalogue.provider}`,
    '',
    'Leave `model` unset to use the default. Name another model only when the user asks for it; an id not ' +
      'listed here is refused before any credits are spent.',
    ...roleLines,
  ];
}

/** Whether the note may name `generate_sound`: the test override, else the catalogue's audio roles. */
function noteHasSound(input: MediaNoteInput, catalogue: MediaCatalogue | undefined): boolean {
  if (input.defaults) {
    return input.defaults.sound !== null;
  }

  // No gateway named (older callers) = the tool is present: every shipped gateway has served sound since T6.
  return catalogue === undefined || SOUND_ROLES.some((role) => catalogueModels(catalogue, role).length > 0);
}

/** The catalogue the note reads: the one passed in, else the active one of a named media gateway. */
function noteCatalogue(input: MediaNoteInput): MediaCatalogue | undefined {
  if (input.catalogue) {
    return input.catalogue;
  }

  return input.mediaProvider && isMediaGateway(input.mediaProvider)
    ? activeMediaCatalogue(input.mediaProvider)
    : undefined;
}

/**
 * The per-turn media protocol note for the volatile tail, or `null` when the turn offers no media tools
 * (or the creation brief already carries its own copy).
 * @param input What this turn offers, and for which gateway.
 * @returns The note text, or `null`.
 */
export function mediaProtocolNote(input: MediaNoteInput): string | null {
  if (!input.hasMediaTools || (input.isFirstBuildTurn && !input.creationPhase)) {
    return null;
  }

  const catalogue = noteCatalogue(input);
  const hasSound = noteHasSound(input, catalogue);
  const modelGuidance = input.listModels && catalogue ? mediaModelGuidance(catalogue) : [];

  return [
    '# Built-in media generation (available this turn)',
    '',
    (hasSound
      ? 'You have `generate_image` / `generate_video` / `generate_google_video` / `generate_sound`. They '
      : 'You have `generate_image` / `generate_video` / `generate_google_video`. They ') +
      'save into the project under `public/assets/generated/` and cost the user credits. Use them when ' +
      `the user asks for ${hasSound ? 'art or audio' : 'art'}, or when bespoke assets are clearly needed for the design you ` +
      'are building. Rules:',
    '',
    ...(hasSound
      ? [
          '- `generate_sound` covers gameplay sound effects (kind=sound_effect, the default), spoken lines ' +
            '(kind=speech) and backing music (kind=music). Music costs several times an effect, so generate ' +
            'it ONLY when the user actually asked for music.',
        ]
      : []),
    '- `<boltArtifact>` and `<boltAction>` are PLAIN-TEXT TAGS you write in your reply. NEVER call ' +
      'them as tools — they are not tools, and the call fails.',
    '- Ask for ONE image per call, at the point in the design where you need it. There is no batching ' +
      'rule and no round budget: request a piece of art, get its path back immediately, keep ' +
      'designing, and request the next one when the design calls for it. You have room for several — ' +
      'just leave yourself a step to write the files in.',
    '- Each call returns the asset path IMMEDIATELY; the render finishes in the background. Do NOT ' +
      'wait for it, poll for it, or mention waiting.',
    '- The returned paths are the ONE exception to "never invent an asset path": reference them ' +
      'exactly as returned (as `./assets/generated/…` URLs) and the files will appear there.',
    '- Keep the leading `./` EXACTLY as returned, in JSX and in CSS. A published game is served under ' +
      'a prefix (`/play/<id>/`), so a root-absolute `/assets/…` resolves to the wrong origin path and ' +
      '404s for every visitor — it looks fine in dev, where the app is at the root, and fine in CSS, ' +
      'where the bundler rewrites it for you. Only your JSX string literals ship broken.',
    '- Design every surface to look finished while a render is still landing — a styled background ' +
      'colour or gradient behind each generated image, never a blank box.',
    '- These files SHIP IN THE GAME, so mind their weight. Ordinary art (backgrounds, textures, ' +
      'panels, scenery) defaults to jpg — leave `output_format` unset for it. A 2K photographic png ' +
      'is ~10MB against under 1MB as jpg, at the same price.',
    '- For art that must sit OVER something — a logo or wordmark on the hero, an emblem, a sprite, a ' +
      'cut-out character — pass `transparent: true`. It renders and then cuts the art out into a real ' +
      'RGBA PNG for a couple of extra credits. **Never write "transparent background" (or "no ' +
      'background", or "PNG with alpha") into the PROMPT**: the generator has no alpha channel, so it ' +
      'paints a fake grey-and-white checkerboard into the artwork instead, permanently. `transparent: ' +
      'true` is the only thing that produces actual transparency.',
    ...modelGuidance,
  ].join('\n');
}
