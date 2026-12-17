/**
 * 🔴 CREATION IS A PLAN OF PHASES, NOT ONE TURN (2026-08-08, `_specs/phased-creation_plan.md`).
 *
 * ## The failure this exists to make impossible
 *
 * One model turn was asked to write the game, a complete landing-page and chrome redesign, and two
 * design docs. Measured on `gen_mskc4r0y` (opus-5, Anthropic direct):
 *
 *   - 14 files / 90,288 chars of artifact in ONE response
 *   - hit the provider ceiling — `maxTokens: 64_000`, `stop_reason: max_tokens`
 *   - **14 `<boltAction>` opens, 4 closes** — formatting discipline decays across an 11-minute reply
 *   - nine files welded into one 93,856-byte `KartTrack.ts`; the game never reached disk
 *   - 688,305 ms on a single step; 1,162 credits; settled `completed`; "🎮 Your game is ready"
 *
 * The response does not fit. Not marginally — structurally: the artifact alone is 50–62k output
 * tokens plus 20k+ of reasoning, against a 64,000 ceiling. Character split of that run: game code
 * 45%, landing + chrome 33%, docs 7%. Split into phases, no phase needs more than a third of the
 * ceiling, and the two failures above stop being reachable rather than becoming less likely.
 *
 * **This is not a prompt problem and cannot be fixed by one.** The cached prefix was already cut 4×
 * (77,699 → 38,591 tokens) and is **2.6% of that bill**; output is 66%.
 *
 * ## Why the phase list is a CONSTANT
 *
 * The phases for "build a game from a brief" are always the same, so a model turn that emits them
 * would be an extra turn and an extra failure mode to produce a fixed list — and variance is the
 * disease here, not the cure. `phases` is data only so a plan can be replayed, capped and clamped on
 * the way back in from a browser; it is never authored by a model and never derived from user text.
 *
 * ⚠️ **Never add a router here.** Deciding which phases apply by reading the request would be the
 * fourth keyword classifier in this codebase (skills, docs, genre, landing) and the first one over
 * the MODEL's own output, which is worse. Where a step can legitimately be a no-op its own task says
 * so and asks for one line; those turns cost a few hundred output tokens against a warm prefix.
 * Measure that before optimising it, and if it is material the answer is a cheaper task wording,
 * never a route.
 *
 * 🔴 **`frontend` IS NOT ONE OF THOSE STEPS (owner, 2026-08-14).** *"FIRST BUILD MUST redesign the
 * landing pages and chrome as a part of the first initial build. then continue on building whatever
 * the prompt asked for."* Its task carried a skip clause — *"if the request was a single narrow
 * change that did not call for a redesign, leave the landing page and the chrome alone"* — written
 * when phases were imagined as running for ordinary edits too. They do not: a plan only ever exists
 * on a FIRST BUILD (`projectOwesBuild`), so on every turn that task can reach, the page it is being
 * given permission to leave alone is the STOCK STARTER. The clause was an invitation to skip the one
 * step the owner says is mandatory, and *"create an empty project for a mario kart racer, I will plan
 * the game later"* — a real prompt from a real failed run — reads exactly like the narrow request it
 * described. `game` and `art` keep their no-op clauses, because "the user asked for the front end
 * only" and "this design needs no bespoke art" are genuine outcomes rather than guesses at intent.
 *
 * ## PURE, and shared by client and server
 *
 * Sited beside `turn-outcome.ts` for its reason: the server decides and the client renders, so a
 * single definition is the only thing that stops the two disagreeing about what a phase IS or
 * whether a build is over — the two-writers drift this codebase keeps rediscovering.
 */
import type { GamePlatformId } from '~/types/game-registry';
import type { TurnOutcomeState } from './turn-outcome';

export type CreationPhaseId = 'design' | 'game' | 'game-systems' | 'frontend' | 'art' | 'verify';

export interface CreationPhase {
  id: CreationPhaseId;

  /**
   * Card row: "Game world". Sentence case, no verb — it names a thing, not an activity.
   *
   * Two words, and sharing no word with another scheduled phase (owner, 2026-08-14) — these are read
   * as a LIST, where a one-word row reads as a different kind of thing and two rows sharing a word
   * read as two halves of one step. Pinned in the spec.
   */
  label: string;

  /** Liveness panel: "Creating your game world". Present tense, addressed to the user. */
  activeLabel: string;

  /**
   * May this phase call the media tools?
   *
   * TRUE for exactly one phase. Creation used to have media off entirely
   * (`CREATION_ALLOWS_MEDIA = false`) because a run once spent every step it had on images and
   * shipped no game — a real fix for a real bug, which left the model designing a page that needs
   * six images and then writing a shopping list it could not act on. Phases resolve it properly:
   * art is its own step, so it cannot starve the build no matter how many images it renders.
   */
  allowsMedia: boolean;

  /**
   * 🔴 MUST this phase write files to count as successful? (live-caught 2026-08-14.)
   *
   * `owesFiles` in the proxy turns "a first build turn that wrote nothing" into a FAILED, refunded
   * generation — the §4.6 guard that stops a build billing in full and delivering an empty project.
   * Under phases that predicate became too broad, because a phase can be told IN ITS OWN TASK that
   * writing nothing is the right answer: `art` ends with *"if the design needs no bespoke art,
   * generate nothing and say so in one line"*, and `game` with the equivalent for a request that asks
   * only for a front end. Obeying the instruction then failed the turn.
   *
   * It is not hypothetical: `verify` ran with no compile errors, correctly wrote nothing, and was
   * failed for it — the user's build ended in an error message over a project that had just built.
   *
   * So the answer is per phase and it is DATA, not a guess: `frontend` is mandatory (owner rule — a
   * first build always redesigns the landing page and chrome), and the rest may legitimately be a
   * one-line "nothing to do here". A monolithic creation with NO phase still owes files, which is
   * what keeps every pre-phase project behaving exactly as it did.
   */
  owesFiles: boolean;

  /**
   * What this step owes, appended to the phase message.
   *
   * Each task ends by telling the model to write nothing if the user's request did not call for this
   * work. That sentence is what makes a narrow request cheap WITHOUT a classifier.
   */
  task: string;
}

/**
 * 🔴 ORDER: ART DIRECTION → GAME CODE → FRONT END (D18, tool loop 2026-09-30).
 *
 * The old front-end-first order was a truncation hedge that a tool loop with a done-gate no longer
 * needs. The order now follows risk and dependency: design + enqueue every render first, build the
 * game while context is freshest, then the front end over art that has already landed. The full
 * rationale is `_specs/tool-loop_plan.md` §Codebase Analysis ("is frontend → art → game the best order?").
 */
export const CREATION_PHASES: readonly CreationPhase[] = [
  {
    /*
     * 🔴 THE FIRST STEP (D18). Declared FIRST in the table: it designs the game and the art, and
     * enqueues every render so they land while the game is being coded. The only SCHEDULED phase with
     * media; `art` keeps its media flag only so a stored plan naming it can still run.
     */
    id: 'design',
    label: 'Art direction',
    activeLabel: 'Designing your game and its art',
    allowsMedia: true,
    owesFiles: true,
    task:
      'Design the game before anything is built. Write your todo list for this step first.\n' +
      '1. Write `SPEC.md`: what this game is, how it plays (controls, rules, scoring, win and lose), its ' +
      'modes, and the GameMode that runs it (read its real class name off `src/scripts/`).\n' +
      '2. Write `DESIGN.md`: the visual direction (palette, type, mood), and the list of art the game and ' +
      'its front end need — landing hero, backgrounds, chrome art, and any in-game textures or sprites — ' +
      'each with subject, aspect ratio, and whether it needs a transparent background. Add an **Audio** ' +
      'list too: the gameplay sounds this game needs (about 3-6 — the cues a player hears, such as a ' +
      'jump, a pickup, an impact, a UI click, an engine), each with the event that fires it, a short ' +
      'description, and whether it loops or is a one-shot.\n' +
      '3. Generate every piece of art on that list now, one generate call per image. Do not wait for ' +
      'them — they render in the background and will be ready for the later steps. Record each returned ' +
      'path in `DESIGN.md`.\n' +
      '4. Generate every sound on the Audio list the same way — one `generate_sound` call per sound, ' +
      '`kind: sound_effect`. Record each returned path in `DESIGN.md`. Do NOT generate music unless the ' +
      'user actually asked for music; it costs several times what an effect does.\n' +
      'Do not write game code, the landing page, or the chrome in this step.',
  },
  {
    id: 'frontend',
    label: 'Front end',
    activeLabel: 'Designing your front end',
    allowsMedia: false,
    owesFiles: true,
    task:
      'Design the complete front end, following the bt-landing skill (pre-loaded in your Skills), using ' +
      '`DESIGN.md` as your design brief and the art already rendered into `public/assets/generated/` ' +
      '(the paths are recorded in `DESIGN.md`). That is the landing page (`src/pages/Home.tsx` + ' +
      '`Home.css`, rewritten completely, full page width per the Layout law) AND the game chrome in ' +
      '`src/chrome/**` (preloader, splash, overlay) in the same theme. Wire the play contract to the ' +
      'GameMode from `SPEC.md` — read its real class name off `src/scripts/`, never invent one. Write ' +
      'your todo list first.\n' +
      "Verify with `check_game` (pass the GameMode's class name) and keep fixing until it passes. " +
      '🔴 THIS STEP IS NOT OPTIONAL on a first build: redesign both the landing page and the chrome, ' +
      'every time.',
  },
  {
    id: 'art',

    /*
     * "Art work", not "Art" (owner, 2026-08-14) — *"make uniform looking"*. Every row names a body of
     * work in two words and NO two of them share a word: **Front end · Art work · Game code**. A one-word row read as a different KIND of thing sitting in the same list, and the
     * step line it feeds ("Step 2 — art.") read as a truncation rather than a label.
     */
    label: 'Art work',
    activeLabel: 'Generating your artwork',
    allowsMedia: true,
    owesFiles: false,
    task:
      'Render the art this design calls for. Read the list you wrote in `DESIGN.md` and generate ' +
      'those images, ONE per call, at the point in the design where each is needed.\n\n' +
      'Then wire the returned `/assets/generated/…` paths into the files the previous step wrote. ' +
      'Those paths are the one exception to never inventing an asset path — use exactly what the ' +
      'tool returned, never a path you expect it to return.\n\n' +
      'If the design needs no bespoke art, generate nothing and say so in one line.',
  },
  {
    /*
     * 🔴 THE WHOLE GAME IS ONE STEP AGAIN — the split is REVERTED (owner, live 2026-08-14).
     *
     * *"I mean it is working, everything just is in the Game mode stage… and that is kool… can we just
     * keep that little stage thing 3 modes… JUST MAKE SURE IT FINISHES — that is the whole point,
     * unreliable finishes."*
     *
     * The split was built to bound the one remaining unbounded step, on the theory that `game` had
     * inherited the monolith's failure. Watched live, it had not: the front end and art steps had
     * already taken the two fixed-size bodies of work out of the reply, and what was left FIT. A
     * fourth step therefore bought nothing and cost a turn — one more warm-prefix read, one more
     * history re-send, and one more place a build can stop.
     *
     * ⚠️ **A step is a failure point as well as a bound.** That is the half the split's reasoning
     * missed: every phase boundary is somewhere the plan can pause and need a person, and the owner's
     * stated priority is FINISHING. Splitting work that already fits trades a bound nobody needed for
     * a stall nobody wants.
     *
     * The label is "Game code" and not "Game world" or "Game mode", both of which this step wore for
     * about an hour: it owns the GameMode, the scene, the controls, the rules, the scoring and
     * `SPEC.md`, so a name describing only the world (or only the mode) undersells its scope — and
     * this row's name is what the user judges the build by while it runs.
     *
     * `game-systems` stays DECLARED and RETIRED (see `RETIRED_PHASES`) so the plans written during
     * that hour resolve and self-heal rather than stranding on a step that no longer runs.
     */
    id: 'game',
    label: 'Game code',
    activeLabel: 'Writing your game code',
    allowsMedia: false,
    owesFiles: false,
    task:
      'Build the GAME described in `SPEC.md` — the playable project in `src/scripts/**`: the GameMode ' +
      'named there plus whatever Script Components, systems and helpers it needs. Write your todo list ' +
      'first. Keep the play contract exactly as described. Use the in-game art listed in `DESIGN.md` ' +
      'where it fits (the files are in `public/assets/generated/`). Wire up the sounds on that file’s ' +
      'Audio list so they actually play on the events they name — load the `audio-source` reference for ' +
      'the Toolkit’s audio API. Do NOT touch the landing page or the ' +
      'game chrome — that is the next step.\n' +
      "Verify with `check_game` (pass the GameMode's class name) and keep fixing until it passes. If the " +
      'request was a single narrow change that does not call for game code, do only what was asked and ' +
      'say so in one line.',
  },
  {
    /*
     * RETIRED the same day it shipped — see the `game` phase above and `RETIRED_PHASES`. Kept
     * DECLARED, never scheduled, so a plan stored during the hour it was live still resolves.
     */
    id: 'game-systems',
    label: 'Core mechanics',
    activeLabel: 'Building your core mechanics',
    allowsMedia: false,
    owesFiles: false,
    task:
      'Build the GAMEPLAY on top of the core that now runs. The GameMode, its scene and its controls ' +
      'already exist and work — read them, extend them, and do not rewrite them. Do NOT touch the ' +
      'landing page or the game chrome either.\n\n' +
      'This step owes everything the request asked for that the core does not have yet: the rules and ' +
      'scoring, the pickups, obstacles, enemies, tracks or levels, the HUD, and the win and lose ' +
      'conditions.\n\n' +
      'If the core already delivers everything the request asked for, add nothing and say so in one line.',
  },
  {
    id: 'verify',
    label: 'Verify',
    activeLabel: 'Checking your project builds',
    allowsMedia: false,
    owesFiles: false,
    task:
      'The project failed to compile. Fix the errors reported below and change nothing else.\n\n' +
      'Repair the smallest thing that makes it build: do not redesign, do not rewrite working files, ' +
      'and do not start over. Every file already written is correct unless an error names it.',
  },
];

/**
 * 🔴 `verify` IS NOT IN THE DEFAULT PLAN (live-caught 2026-08-14, `gen_mst3kiyp_71fdy6`).
 *
 * This was `CREATION_PHASES.map(p => p.id)` — every declared phase, including `verify`. But `verify`'s
 * task is a REPAIR prompt: *"The project failed to compile. Fix the errors reported below and change
 * nothing else."* Run unconditionally at the end of a healthy build there are no errors to report, so
 * the model is told to fix a failure that did not happen.
 *
 * Measured: it spent ELEVEN steps reading the project hunting for a defect that did not exist, wrote
 * nothing (correctly — there was nothing to fix), and `owesFiles` then turned "wrote nothing" into a
 * FAILED generation. The user's build reached its last step and reported an error over a project that
 * had just been built successfully.
 *
 * ⚠️ **Self-healing already covers this, and better.** `decideAutoRepair` fires on a real Vite compile
 * error inside its window, carries the actual compiler output, and is capped at two attempts — and it
 * is armed again the instant the plan completes, which is exactly why `creationPlanActive` returns
 * `disarm: false` rather than disarming the watch between phases. A repair pass that runs whether or
 * not there is anything to repair is strictly worse than one triggered by the error itself.
 *
 * The phase stays in `CREATION_PHASES` so a stored plan naming it still resolves (and so an operator
 * or a future flow can schedule it deliberately); it is simply not scheduled by default.
 */
export const DEFAULT_CREATION_PHASES: readonly CreationPhaseId[] = ['design', 'game', 'frontend'];

/**
 * Bumped only when the stored shape changes incompatibly. An unrecognised version is treated as NO
 * plan, which degrades a project to the pre-phase single turn — the safe direction, because the
 * alternative is running a plan whose meaning this build does not know.
 */
export const CREATION_PLAN_VERSION = 1;

/**
 * A ceiling on a value that arrives in a browser body. Not a product limit — a bound on what a
 * malformed or hostile payload can make the runner do.
 */
export const MAX_CREATION_PHASES = 8;

export interface CreationPhaseRecord {
  id: CreationPhaseId;

  /** The generation that ran it — the join to `generations` and therefore to what it cost. */
  generationId: string;

  /** ISO timestamp. Stamped by the caller; this module never reads a clock (it must stay pure). */
  at: string;

  /** That turn's own verdict, so a rescued phase is still visible after its alert is dismissed. */
  state: TurnOutcomeState;
}

export interface CreationPlan {
  v: number;

  /** Ordered. `next` indexes into this, so it is the plan. */
  phases: CreationPhaseId[];

  /** Index of the next phase to RUN. `=== phases.length` means the plan is complete. */
  next: number;

  done: CreationPhaseRecord[];
}

export function phaseById(id: CreationPhaseId): CreationPhase {
  const phase = CREATION_PHASES.find((p) => p.id === id);

  if (!phase) {
    throw new Error(`Unknown creation phase: ${id}`);
  }

  return phase;
}

/**
 * Resolve a phase id from an untrusted value.
 *
 * 🔴 **Resolves DOWN — an unrecognised id is `null`, never a default.** This value arrives in a
 * BROWSER BODY and selects a toolset (the art phase can spend credits on renders), so the same rule
 * as `parseUserEffort`: inventing a more capable phase than the caller named is the expensive
 * direction and it throws nothing.
 */
export function parseCreationPhaseId(value: unknown): CreationPhaseId | null {
  if (typeof value !== 'string') {
    return null;
  }

  return CREATION_PHASES.some((p) => p.id === value) ? (value as CreationPhaseId) : null;
}

/**
 * 🔴 PHASES THAT MAY NO LONGER BE SCHEDULED (2026-08-14).
 *
 * `verify` is declared — a stored plan naming it must still RESOLVE rather than throw — but it can no
 * longer be RUN. Its task is a repair prompt ("The project failed to compile. Fix the errors reported
 * below") and nothing supplies it errors, so it hunts a defect that does not exist. Removing it from
 * `DEFAULT_CREATION_PHASES` fixed that for new builds and did nothing for the plans already on disk:
 * the phase LIST is stored on the project row, so every in-flight build kept a 4-phase plan pointing
 * at a step that new builds no longer have. Reported as *"it says step 3 of 4, what happened to step
 * 4 of 4?"* — the honest answer being that step 4 was the one that failed.
 *
 * `game-systems` is here for the same reason and a different cause: it was live for about an hour and
 * is REVERTED, not broken (see the `game` phase — the split bought no bound and cost a turn). Plans
 * written in that hour, including one mid-build, carry a four-phase list; retiring the id is what
 * lets those collapse back to `front end → art work → game code` on the next read instead of parking
 * on a step that is no longer scheduled. **This mechanism is the reason a phase can be added or
 * removed at all** — without it every change to the default list strands whatever is in flight.
 *
 * Filtered at the PARSE, so one rule covers both doors: a plan read back from the row and a plan
 * posted by a browser. A stranded plan then self-heals — dropping the trailing phase makes `next`
 * clamp to the new length, i.e. the build reads as COMPLETE, which it is: frontend, art and game all
 * landed.
 *
 * ⚠️ Retiring an id NEVER un-declares it. `phaseById` must still resolve one for `plan.done`, which
 * keeps the record of what actually ran — evidence a later change is not entitled to erase.
 */
const RETIRED_PHASES: readonly CreationPhaseId[] = ['verify', 'game-systems'];

/** Does this phase get the media tools? Unknown/absent phases never do. */
export function phaseAllowsMedia(phase: CreationPhaseId | null): boolean {
  return phase ? phaseById(phase).allowsMedia : false;
}

/**
 * Must this phase write files to count as a success? See `CreationPhase.owesFiles`.
 *
 * 🔴 **`null` — no phase at all — is TRUE**, and that direction is the whole safety of this function.
 * A monolithic creation (a project made before phases, or the unregistered-project path) still owes
 * files, so the §4.6 no-files refund is untouched for every flow that is not a phase. Only a phase
 * that explicitly declares it may do nothing is excused, and it is excused because its own task told
 * it so.
 */
export function phaseOwesFiles(phase: CreationPhaseId | null): boolean {
  return phase ? phaseById(phase).owesFiles : true;
}

/**
 * Validate a plan sent by the browser.
 *
 * 🔴 **Malformed returns `undefined` = "no plan", which is NOT the same as clearing the handoff.**
 * The brief's rule ("anything malformed clears, because a corrupt handoff is exactly a project that
 * should stop offering to build itself") is right for a brief and catastrophic for a plan: clearing
 * on a corrupt plan strands a half-built project with no way to resume. A dropped plan falls back to
 * the pre-phase single turn, which is survivable; a dropped brief is not.
 */
export function parseCreationPlan(value: unknown): CreationPlan | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const { v, phases, next, done } = value as Partial<CreationPlan>;

  if (v !== CREATION_PLAN_VERSION || !Array.isArray(phases)) {
    return undefined;
  }

  const declaredPhases = phases
    .slice(0, MAX_CREATION_PHASES)
    .map(parseCreationPhaseId)
    .filter((p): p is CreationPhaseId => p !== null && !RETIRED_PHASES.includes(p));

  if (declaredPhases.length === 0) {
    return undefined;
  }

  const parsedDone: CreationPhaseRecord[] = (Array.isArray(done) ? done : [])
    .slice(0, MAX_CREATION_PHASES)
    .flatMap((entry) => {
      const record = entry as Partial<CreationPhaseRecord>;
      const id = parseCreationPhaseId(record?.id);

      if (!id) {
        return [];
      }

      return [
        {
          id,
          generationId: typeof record.generationId === 'string' ? record.generationId : '',
          at: typeof record.at === 'string' ? record.at : '',
          state: isTurnOutcomeState(record.state) ? record.state : 'finished',
        },
      ];
    });

  /*
   * Clamped to the phase list rather than trusted. A `next` past the end silently reports a plan as
   * complete; a negative one re-runs a finished phase and pays for it.
   *
   * Clamped against the list actually being RETURNED, because that is what `isCreationPlanComplete`
   * and `currentCreationPhase` index into.
   */
  const parsedNext =
    typeof next === 'number' && Number.isFinite(next)
      ? Math.min(Math.max(Math.trunc(next), 0), declaredPhases.length)
      : 0;

  return { v: CREATION_PLAN_VERSION, phases: declaredPhases, next: parsedNext, done: parsedDone };
}

/**
 * Exported for its spec. `paused` and `unverified` (tool-loop outcomes, D22) must be accepted, or a
 * stored plan's phase verdict silently reads back as `finished` on the next parse.
 */
export function isTurnOutcomeState(value: unknown): value is TurnOutcomeState {
  return (
    value === 'finished' ||
    value === 'rescued' ||
    value === 'incomplete' ||
    value === 'paused' ||
    value === 'unverified'
  );
}

/**
 * Fold an incoming plan onto the stored one.
 *
 * 🔴 **`next` only ever moves FORWARD.** A full replace lets two tabs, or an out-of-order retry,
 * move the counter backwards and re-run a phase that already ran — paying for it twice and
 * overwriting files that were correct. This is the ledger's `seq` lesson applied to a counter that
 * decides what gets rebuilt: a read-then-write is a race, so the merge is the write.
 *
 * `done` is likewise unioned rather than replaced, keyed on the phase id, because the record of a
 * completed phase is evidence and a stale client must not be able to erase it.
 */
export function mergeCreationPlan(existing: CreationPlan | undefined, incoming: CreationPlan | undefined) {
  if (!incoming) {
    return existing;
  }

  if (!existing) {
    return incoming;
  }

  const done = [...existing.done];

  for (const record of incoming.done) {
    if (!done.some((d) => d.id === record.id)) {
      done.push(record);
    }
  }

  return {
    v: CREATION_PLAN_VERSION,
    phases: incoming.phases,
    next: Math.max(existing.next, incoming.next),
    done,
  } satisfies CreationPlan;
}

export function newCreationPlan(phases: readonly CreationPhaseId[] = DEFAULT_CREATION_PHASES): CreationPlan {
  return { v: CREATION_PLAN_VERSION, phases: [...phases], next: 0, done: [] };
}

/** Record a finished phase and move to the next. Never moves backwards, never past the end. */
export function advanceCreationPlan(plan: CreationPlan, record: CreationPhaseRecord): CreationPlan {
  return {
    v: CREATION_PLAN_VERSION,
    phases: plan.phases,
    next: Math.min(plan.next + 1, plan.phases.length),
    done: plan.done.some((d) => d.id === record.id) ? plan.done : [...plan.done, record],
  };
}

export function isCreationPlanComplete(plan: CreationPlan | undefined | null): boolean {
  return !plan || plan.next >= plan.phases.length;
}

/**
 * 🔴 DOES THIS PROJECT STILL OWE A BUILD? — the SERVER's definition of a first build turn (2026-08-14).
 *
 * ## The failure this exists for
 *
 * `carriesCreationBrief` was the only answer to "is this a first build turn?", and it sniffs the last
 * user message for `CREATION_BRIEF_MARKER`. The hidden brief was retired on 2026-08-08 (`dc58da2`) —
 * deliberately, the guidance moved into the baked prompt — and the CLIENT derivation was updated to
 * match. The SERVER's was not, so the flag has been **permanently false ever since**, and with it all
 * ten protections it drives. Measured on `gen_msswm3qx_u4u2bt`: a creation ran 416s across 9 tool
 * rounds with the ORDINARY tool policy and no skills preloaded, emitted 82 characters and zero files,
 * and settled `completed` for 117 credits — because `owesFiles` is `isFirstBuildTurn && !discussNote`,
 * so the §4.6 no-files refund could not fire. `statusKind: "edit"` on a brand-new project is the
 * fingerprint.
 *
 * Nothing threw, and the whole suite stayed green: every spec asserts *"with the marker present, X
 * happens"*, with the flag both true and false, mutation-verified. **None asserted the marker is ever
 * present on a real build.** Same shape as the cache warmer's `not KIE` guard — a test can only assert
 * the behaviour someone wrote down; it cannot notice that the behaviour stopped being reachable.
 *
 * ## Why the ROW and not the message
 *
 * This flag now gates a REFUND, so it may never be a value the browser can assert. The project row is
 * the one authority the client cannot forge: `creation_handoff` is written by an ownership-checked
 * PATCH whose plan counter is monotonic (`mergeCreationPlan`), and its PRESENCE has meant "created,
 * never built" since migration 0016. The agent route already loads the project for its ownership
 * check, so reading this costs nothing.
 *
 * ⚠️ **The "no plan" case is the OPPOSITE of `isCreationPlanComplete`'s, and that is not an
 * inconsistency.** For a PLAN, absent means "there is nothing left to run" — correct, it is asked
 * about a plan that may never have existed. For a PROJECT, a handoff with no plan is a project that
 * was created and whose build has not started yet: the most owed a build can possibly be. Reusing the
 * plan predicate here would return `false` for exactly the turn this function exists to identify, and
 * it would do it silently.
 */
export function projectOwesBuild(
  handoff: { plan?: CreationPlan; userPrompt?: string; blankCanvas?: boolean } | null | undefined,
): boolean {
  /*
   * Cleared. Under migration 0016 that meant "the first build turn was sent"; since phases it means
   * "the last phase completed" (`CreationHandoff.plan`). Either way the build is over, and every later
   * turn is an ordinary edit.
   */
  if (!handoff) {
    return false;
  }

  /*
   * 🔴 A BLANK CANVAS PROJECT NEVER OWES A *BUILD* (owner, 2026-08-14).
   *
   * *"If we are using the BLANK CANVAS options DO NOT AUTO create front end and artwork… all operations
   * from that point are just regular prompt turns."*
   *
   * The user chose an empty scene, so there is no build the platform is entitled to run on their
   * behalf: no phases, and no first-build treatment either. Answering `true` here would keep every one
   * of the ten first-build protections switched on — including the forced `bt-landing` + `bt-design`
   * preload, which pushes the model toward exactly the landing-page redesign this flag exists to
   * prevent, on every turn, for as long as the handoff exists.
   *
   * ⚠️ Checked BEFORE the plan test, because a blank-canvas handoff has no plan and would otherwise
   * take the "created, never built" branch below — which is the most-owed answer there is.
   *
   * ⚠️ Strictly `=== true`, not truthy. Both parse layers already narrow it, but this is the predicate
   * the money path reads, the record arrives from a client bundle that may be older than this code,
   * and `1` or `"yes"` exempting a project from its build is a silent no-op of the whole first-build
   * pipeline. Caught by its own spec on the first run.
   */
  if (handoff.blankCanvas === true) {
    return false;
  }

  // Created, never built — see the ⚠️ above.
  if (!handoff.plan) {
    return true;
  }

  return !isCreationPlanComplete(handoff.plan);
}

/** The phase that runs next, or `null` when the plan is complete. */
export function currentCreationPhase(plan: CreationPlan | undefined | null): CreationPhase | null {
  if (!plan || isCreationPlanComplete(plan)) {
    return null;
  }

  return phaseById(plan.phases[plan.next]);
}

/**
 * The VISIBLE text of a phase turn — one short line, and deliberately nothing else.
 *
 * 🔴 **The TASK is not in here; it rides in the system tail** (`creationPhaseNote`). Three reasons,
 * and the first two are rules this repo already enforces elsewhere:
 *
 *   1. **The history is UNCACHED and permanent.** Every byte of a user message is re-sent at full
 *      input rate on every later turn, forever. A four-phase build would weld ~5KB of instructions
 *      into the transcript to say something the model only needs on the turn it applies to.
 *   2. **The user's own message stays the user's own.** The hidden machine-written brief was retired
 *      by owner decision on 2026-08-08 and `new-project-mode-wiring.spec.tsx` pins its absence. An
 *      earlier draft of phases appended the task to the user's words instead — visible, so not
 *      literally the thing that was removed, but the same idea wearing a better hat. The rule stands.
 *   3. **Phase 1 needs no message at all.** It rides the words the user actually typed, with only
 *      `creationPhase` in the request body, so the first build turn is byte-identical to what it was.
 *
 * ⚠️ It no longer carries `CREATION_BRIEF_MARKER`, and that is safe ONLY because the server stopped
 * depending on it: `isFirstBuildTurn` is derived from the project ROW now (`projectOwesBuild`), which
 * is true for every phase until the last one lands. Restoring a marker check as the sole signal is
 * how this went dead for six days — see that function's header.
 */
export function creationPhaseMessage(plan: CreationPlan, index: number = plan.next): string {
  const phase = phaseById(plan.phases[index]);

  /*
   * 🔴 NO "of N" (owner, 2026-08-14): *"Dont say `Step 2 of 3 - art work` but instead `Step 2 - art
   * work`… no need `of 3` part."*
   *
   * The total belongs to the CARD, which draws every row and can show the shape of the build at a
   * glance. Repeating it on each message spends the one line a phase turn gets restating something
   * already on screen — and it is the half that goes wrong: the denominator is the plan's length,
   * which differs between a resumed plan and a new one (a stored 3-phase plan is still valid and
   * still runs), so two messages in the same transcript could honestly disagree about how many steps
   * a build has. The ordinal cannot.
   */
  return `Step ${index + 1} — ${phase.label.toLowerCase()}.`;
}

/**
 * What this step owes, as a SYSTEM note for the turn it applies to (§4.4e).
 *
 * ## Placement
 *
 * Appended in the VOLATILE TAIL, after the last cache breakpoint — the same rule as `discussNote` and
 * the media protocol note, and for the same reason: it changes on every phase, so anywhere earlier
 * would re-write the file-context entry at the 2× cache-WRITE rate four times per build. In the tail
 * it costs one uncached read of ~300 tokens and invalidates nothing.
 *
 * ## Why a note and not a message
 *
 * It is instructions for THIS turn, not a thing the user said. Putting it in the conversation would
 * pay for it on every subsequent turn forever (the history is uncached), and would leave four blocks
 * of scaffolding sitting in a transcript the user reads.
 */
export function creationPhaseNote(phase: CreationPhaseId | null): string | null {
  if (!phase) {
    return null;
  }

  const { label, task } = phaseById(phase);

  return (
    `# This step of the build: ${label}\n\n` +
    `The project already exists and is installed — do not re-create it.\n\n` +
    task
  );
}

export interface CreationPlanView {
  /** One row per phase, in order, for the card. */
  rows: Array<{
    id: CreationPhaseId;
    label: string;
    state: 'done' | 'current' | 'pending';
    outcome?: TurnOutcomeState;
  }>;

  /** `Step 2`, or null when complete. Same wording as the phase message — see `creationPhaseMessage`. */
  step: string | null;

  complete: boolean;
}

export function describeCreationPlan(plan: CreationPlan, liveIndex?: number | null): CreationPlanView {
  const complete = isCreationPlanComplete(plan);

  /* A live step (a managed build's checklist, `liveCreationStep`) only ever moves the card FORWARD. */
  const current = typeof liveIndex === 'number' && liveIndex > plan.next ? liveIndex : plan.next;

  return {
    rows: plan.phases.map((id, n) => ({
      id,
      label: phaseById(id).label,
      state: n < current ? 'done' : n === current ? 'current' : 'pending',
      outcome: plan.done.find((d) => d.id === id)?.state,
    })),
    step: complete ? null : `Step ${current + 1}`,
    complete,
  };
}

/**
 * The step a MANAGED first build is on RIGHT NOW, read from the agent's own checklist (owner, 2026-10-02:
 * *"the build plan stayed on step 1 the whole time, even thru game code and front end stages"*). Pure.
 *
 * A managed build runs every step in ONE turn, and the plan only advances when a turn ends — so for the
 * whole build (~15–20 minutes) the card said Step 1. The build guidance requires every todo to carry its
 * step number (`Step 2: …`, `managedBuildGuidance`), so the step of the first todo still open is a
 * statement the agent made about its own progress — not a guess. All step todos done → the last step
 * (verifying). Never moves the card BACKWARDS past what the plan has recorded, and never past its end.
 * `null` when no todo carries a step number (an older agent, or a turn that made no checklist).
 */
export function liveCreationStep(
  plan: CreationPlan,
  todos: ReadonlyArray<{ content: string; status: string }>,
): number | null {
  const numbered = todos
    .map((todo) => ({ todo, step: /^\s*\**\s*step\s+(\d+)\b/i.exec(todo.content)?.[1] }))
    .filter((t): t is { todo: (typeof todos)[number]; step: string } => Boolean(t.step));

  if (numbered.length === 0) {
    return null;
  }

  const open = numbered.find((t) => t.todo.status !== 'completed');
  const step = open ? Number(open.step) : Math.max(...numbered.map((t) => Number(t.step)));
  const last = plan.phases.length - 1;

  return Math.min(last, Math.max(plan.next, step - 1));
}

export interface CreationPlanOutcome {
  state: TurnOutcomeState;
  headline: string;
  detail: string;
}

/**
 * 🔴 THE PLAN-LEVEL VERDICT — because the per-TURN one is about to go quiet.
 *
 * `describeTurnOutcome` is defined against the shape of the monolithic failure: `truncatedByLength`,
 * `completionPassWroteFiles`, `forcedContinuation`. Under phases all three approach zero, which is
 * the goal — and it is EXACTLY the `wastedOutput` mistake, where a metric defined as "sum of
 * all-but-last step outputs" reported zero waste on the most expensive generation in the product, in
 * good faith, forever, the moment the fix made a creation one step.
 *
 * A creation that completed two phases and stopped on the third is a broken project made entirely of
 * healthy turns. Nothing that answers per turn can see that. This does.
 *
 * ⚠️ The rates must be WATCHED too (`finish_reason === 'length'`, the completeness pass firing,
 * scoped to creation phases). A detector that stops firing has to be observed stopping.
 */
export function describeCreationPlanOutcome(plan: CreationPlan): CreationPlanOutcome {
  const remaining = plan.phases.length - plan.next;

  if (remaining > 0) {
    const phase = phaseById(plan.phases[plan.next]);

    return {
      state: 'incomplete',
      headline: 'Your build has not finished',
      detail:
        `${remaining} of ${plan.phases.length} steps are still to run, starting with ` +
        `${phase.label.toLowerCase()}. Nothing is lost — everything already built is on disk, and ` +
        'continuing picks up from exactly there.',
    };
  }

  /*
   * Complete, but a phase needed an automatic second pass to get there. Reported for the same reason
   * the per-turn verdict reports it: an automatic transition on a paid path is something the user
   * hears about when their outcome differed from what they asked for.
   */
  if (plan.done.some((d) => d.state !== 'finished')) {
    return {
      state: 'rescued',
      headline: 'Your project is ready — one step needed a second pass',
      detail:
        'Every step completed, but at least one had to be automatically continued to finish. The ' +
        'project is complete; it cost more than a clean run, and is worth a look over.',
    };
  }

  return { state: 'finished', headline: '', detail: '' };
}

/*
 * ================================================================================================
 * THE MANAGED ENGINE'S FIRST BUILD — one turn, every phase (`_specs/managed-agents-engine_plan.md` T9).
 *
 * The phases above exist because ONE legacy request could not hold the whole build (a 64k output
 * ceiling, see this module's header). A Managed Agents session has no per-request ceiling — Anthropic
 * runs the loop — so the managed engine runs the whole plan as ONE turn, with the phase list as
 * guidance in its first message. The phase TABLE stays the one source: the managed guidance is built
 * from the same labels and tasks, so the two engines cannot disagree about what a phase is.
 * ================================================================================================
 */

/**
 * The phases a managed first build owes, in order: what the project row's plan has not run yet, or the
 * default plan when the build has not started. Read from the ROW (`CreationHandoff.plan`), never from
 * the request's `creationPhase` — a stale client posting a later phase must not choose which steps run.
 */
export function managedBuildPhases(plan: CreationPlan | undefined | null): CreationPhaseId[] {
  if (!plan) {
    return [...DEFAULT_CREATION_PHASES];
  }

  if (isCreationPlanComplete(plan)) {
    return [];
  }

  return plan.phases.slice(plan.next).filter((id) => !RETIRED_PHASES.includes(id));
}

/**
 * The phase tasks that change off BabylonJS (game-platform-pill T6). A BabylonJS build keeps the
 * table's own tasks word for word; every other platform swaps in its own line for each phase named
 * here, and keeps the table's task for the rest. ThreeJS has a game mode in `src/scripts/`
 * registered with `SceneManager.RegisterClass`; Unreal Engine and Unity Engine have no game class at all — the game is
 * the export in the frame, and the work is the overlay and the messages wired to it. Generic Engine has no game class either,
 * but its game IS written here: an HTML page in `game/` that talks through the bridge script.
 */
const PLATFORM_PHASE_TASKS: Record<Exclude<GamePlatformId, 'babylonjs'>, Partial<Record<CreationPhaseId, string>>> = {
  generic: {
    design:
      'Design the game before anything is built. Write your todo list for this step first.\n' +
      '1. Write `SPEC.md`: what this game is, how it plays (controls, rules, scoring, win and lose), the library it ' +
      'uses (Phaser, PixiJS or plain canvas code — whatever the brief asks for), and the messages the game page and ' +
      'the overlay exchange over the bridge.\n' +
      '2. Write `DESIGN.md`: the visual direction (palette, type, mood), the art the game and the front end need (each ' +
      'with subject, aspect ratio and transparency) and an **Audio** list of 3-6 gameplay sounds with the event that fires each.\n' +
      '3. Generate every image and every sound on those lists now, one generate call each (`kind: sound_effect` for ' +
      'sounds; no music unless the user asked). Do not wait for them. Record each returned path in `DESIGN.md`.\n' +
      'Do not write game code, the landing page, or the chrome in this step.',
    game:
      'Build the GAME described in `SPEC.md` as the HTML game page in `game/`: `game/main.ts` (and any modules it ' +
      'imports under `game/`), loaded by `game/index.html`. Install the library the brief asks for with `npm install` ' +
      '(Phaser, PixiJS…) and import it only from `game/`, never from `src/`. The page keeps ' +
      '`<script src="/codewrx-bridge.js"></script>` and calls `CodewrxBridge.start()`, `progress()` while it loads and ' +
      '`complete()` once it is playable; it posts discrete events (never per-frame values) with `CodewrxBridge.post`. ' +
      'Follow `references/generic-game-platform.md`. Write your todo list first. Wire the sounds on the Audio list ' +
      'to the events they name. Do NOT touch the landing page or the game chrome.\n' +
      'Verify with `check_game` (no gameMode needed) and keep fixing until it passes. If the request was a single ' +
      'narrow change that does not call for game code, do only what was asked and say so in one line.',
    frontend:
      'Design the complete front end, following the bt-landing skill (pre-loaded in your Skills), using ' +
      '`DESIGN.md` and the art in `public/assets/generated/`: the landing page (`src/pages/Home.tsx` + `Home.css`, ' +
      "rewritten completely) AND the chrome in `src/chrome/**`. Its play buttons call navigate('/play', { sceneUrl }) " +
      'with a scene url from `src/config/scenes.ts`, and the overlay talks to the game only over ' +
      '`GameManager.EventBus`. The landing page never imports the game library. Write your todo list first.\nVerify ' +
      'with `check_game` (no gameMode needed) and keep fixing until it passes. 🔴 THIS STEP IS NOT OPTIONAL on a first build.',
  },
  threejs: {
    design:
      'Design the game before anything is built. Write your todo list for this step first.\n' +
      '1. Write `SPEC.md`: what this game is, how it plays (controls, rules, scoring, win and lose), and the ' +
      'ThreeJS game mode that runs it (read its registered name off `src/scripts/`).\n' +
      '2. Write `DESIGN.md`: the visual direction (palette, type, mood), the art the front end needs (each with ' +
      'subject, aspect ratio and transparency) and an **Audio** list of 3-6 gameplay sounds with the event that fires each.\n' +
      '3. Generate every image and every sound on those lists now, one generate call each (`kind: sound_effect` for ' +
      'sounds; no music unless the user asked). Do not wait for them. Record each returned path in `DESIGN.md`.\n' +
      'Do not write game code, the landing page, or the chrome in this step.',
    game:
      'Build the GAME described in `SPEC.md` as a ThreeJS game mode in `src/scripts/**`: a `SceneController` ' +
      'subclass from `@threejs-toolkit/next/scenemanager` registered with ' +
      "`SceneManager.RegisterClass('<Name>', <Name>)`, plus the script components (`ScriptComponent`) it needs. " +
      'Follow `references/three-js-platform.md`; never import `@babylonjs/*`. Write your todo list first. Wire ' +
      'the sounds on the Audio list to the events they name. Do NOT touch the landing page or the game chrome.\n' +
      "Verify with `check_game` (pass the game mode's registered name) and keep fixing until it passes. If the " +
      'request was a single narrow change that does not call for game code, do only what was asked and say so in one line.',
    frontend:
      'Design the complete front end, following the bt-landing skill (pre-loaded in your Skills), using ' +
      '`DESIGN.md` as your design brief and the art in `public/assets/generated/`: the landing page ' +
      '(`src/pages/Home.tsx` + `Home.css`, rewritten completely) AND the game chrome in `src/chrome/**` ' +
      "(preloader, splash, overlay) in the same theme. Its play button calls navigate('/play', { gameMode, " +
      'sceneUrl }) with the game mode from `SPEC.md` — read its registered name off `src/scripts/`. Write your ' +
      "todo list first.\nVerify with `check_game` (pass the game mode's name) and keep fixing until it passes. " +
      '🔴 THIS STEP IS NOT OPTIONAL on a first build: redesign both the landing page and the chrome, every time.',
  },
  phaser: {
    design:
      'Design the game before anything is built. Write your todo list for this step first.\n' +
      '1. Write `SPEC.md`: what this game is, how it plays (controls, rules, scoring, win and lose), and the ' +
      'Phaser game mode that runs it (read its registered name off `src/scripts/`).\n' +
      '2. Write `DESIGN.md`: the visual direction (palette, type, mood), the art the front end and the game need ' +
      '(sprites, backgrounds and tiles, each with subject, size and transparency) and an **Audio** list of 3-6 ' +
      'gameplay sounds with the event that fires each.\n' +
      '3. Generate every image and every sound on those lists now, one generate call each (`kind: sound_effect` for ' +
      'sounds; no music unless the user asked). Do not wait for them. Record each returned path in `DESIGN.md`.\n' +
      'Do not write game code, the landing page, or the chrome in this step.',
    game:
      'Build the GAME described in `SPEC.md` as a Phaser game mode in `src/scripts/**`: a `SceneController` from ' +
      '`@phaserjs-toolkit/next/scenemanager` (`loadAssets` / `createScene`, behaviour in `ScriptComponent`s) registered ' +
      "with `SceneManager.RegisterClass('<Name>', <Name>)`, loading its art and sounds in `loadAssets` from `public/`. " +
      'Follow `references/phaser-game-platform.md`; never import `three`, `@babylonjs/*` or `@threejs-toolkit/*`. ' +
      'Write your todo list first. Wire the sounds on the Audio list to the events they name. Do NOT touch the ' +
      'landing page or the game chrome.\n' +
      "Verify with `check_game` (pass the game mode's registered name) and keep fixing until it passes. If the " +
      'request was a single narrow change that does not call for game code, do only what was asked and say so in one line.',
    frontend:
      'Design the complete front end, following the bt-landing skill (pre-loaded in your Skills), using ' +
      '`DESIGN.md` as your design brief and the art in `public/assets/generated/`: the landing page ' +
      '(`src/pages/Home.tsx` + `Home.css`, rewritten completely) AND the game chrome in `src/chrome/**` ' +
      "(preloader, splash, overlay) in the same theme. Its play button calls navigate('/play', { gameMode }) with " +
      'the game mode from `SPEC.md` — read its registered name off `src/scripts/`. The landing page never imports ' +
      "Phaser. Write your todo list first.\nVerify with `check_game` (pass the game mode's name) and keep fixing " +
      'until it passes. 🔴 THIS STEP IS NOT OPTIONAL on a first build: redesign both the landing page and the chrome, every time.',
  },
  unreal: {
    design:
      'Design the web app around the Unreal Engine game before anything is built. Write your todo list first.\n' +
      '1. Write `SPEC.md`: what the game is, its scenes (`src/config/scenes.ts`), and the messages the overlay ' +
      'and the game exchange over `GameManager.EventBus`. There is no game class in this project.\n' +
      '2. Write `DESIGN.md`: the visual direction and the art the front end and overlay need.\n' +
      '3. Generate every image on that list now, one call each; do not wait. Record each returned path in `DESIGN.md`.\n' +
      'Do not write the landing page or the chrome in this step.',
    game:
      'Wire the overlay and the messages to the game frame, as `SPEC.md` describes: the React overlay in ' +
      '`src/chrome/**` listens and posts over `GameManager.EventBus` (never the `bridge:*` names), and the scenes ' +
      'stay listed in `src/config/scenes.ts`. There is no game class — never add a GameMode or engine code. Follow ' +
      '`references/unreal-engine-platform.md`. Do NOT touch the landing page. Verify with `check_game` until it passes.',
    frontend:
      'Design the complete front end, following the bt-landing skill (pre-loaded in your Skills), using ' +
      '`DESIGN.md` and the art in `public/assets/generated/`: the landing page (`src/pages/Home.tsx` + `Home.css`, ' +
      "rewritten completely) AND the chrome in `src/chrome/**`. Its play buttons call navigate('/play', { sceneUrl: " +
      'sceneUrlOf(scene) }) for the scenes in `src/config/scenes.ts`. Write your todo list first.\nVerify with ' +
      '`check_game` (no gameMode needed) and keep fixing until it passes. 🔴 THIS STEP IS NOT OPTIONAL on a first build.',
  },
  unity: {
    design:
      'Design the web app around the Unity game before anything is built. Write your todo list first.\n' +
      '1. Write `SPEC.md`: what the game is, its scenes (`src/config/scenes.ts`), and the messages the overlay ' +
      'and the game exchange over `GameManager.EventBus`. There is no game class in this project.\n' +
      '2. Write `DESIGN.md`: the visual direction and the art the front end and overlay need.\n' +
      '3. Generate every image on that list now, one call each; do not wait. Record each returned path in `DESIGN.md`.\n' +
      'Do not write the landing page or the chrome in this step.',
    game:
      'Wire the overlay and the messages to the game frame, as `SPEC.md` describes: the React overlay in ' +
      '`src/chrome/**` listens and posts over `GameManager.EventBus` (never the `bridge:*` names), and the scenes ' +
      'stay listed in `src/config/scenes.ts`. There is no game class — never add a GameMode or engine code. Follow ' +
      '`references/unity-engine-platform.md`. Do NOT touch the landing page. Verify with `check_game` until it passes.',
    frontend:
      'Design the complete front end, following the bt-landing skill (pre-loaded in your Skills), using ' +
      '`DESIGN.md` and the art in `public/assets/generated/`: the landing page (`src/pages/Home.tsx` + `Home.css`, ' +
      "rewritten completely) AND the chrome in `src/chrome/**`. Its play buttons call navigate('/play', { sceneUrl: " +
      'sceneUrlOf(scene) }) for the scenes in `src/config/scenes.ts`. Write your todo list first.\nVerify with ' +
      '`check_game` (no gameMode needed) and keep fixing until it passes. 🔴 THIS STEP IS NOT OPTIONAL on a first build.',
  },
};

/** How a first build's closing line asks for the final check, per platform. */
const FINAL_CHECK_CLAUSE: Record<GamePlatformId, string> = {
  generic: '`check_game`',
  babylonjs: '`check_game` (with the GameMode’s class name)',
  threejs: '`check_game` (with the game mode’s registered name)',
  phaser: '`check_game` (with the game mode’s registered name)',
  unreal: '`check_game`',
  unity: '`check_game`',
};

/**
 * One phase's task for a platform: the table's own task on BabylonJS (and for any phase a platform
 * does not override), the platform's line otherwise.
 * @param id - The phase.
 * @param gamePlatform - The project's game platform; absent means BabylonJS.
 * @returns The task text.
 */
export function phaseTaskFor(id: CreationPhaseId, gamePlatform?: GamePlatformId): string {
  const tableTask = phaseById(id).task;

  if (!gamePlatform || gamePlatform === 'babylonjs') {
    return tableTask;
  }

  return PLATFORM_PHASE_TASKS[gamePlatform][id] ?? tableTask;
}

export const MANAGED_BUILD_OPEN = '[First build — do ALL of these steps in THIS turn, in order]';
export const MANAGED_BUILD_CLOSE = '[End of first build steps]';

/**
 * The guidance block appended to a managed first build's message: every owed phase, in order, with its
 * task — the platform's own task off BabylonJS (`phaseTaskFor`). Empty for no phases. Pure.
 * @param phases - The phases the build still owes, in order.
 * @param gamePlatform - The project's game platform; absent means BabylonJS (today's text exactly).
 * @returns The guidance block, or '' when nothing is owed.
 */
export function managedBuildGuidance(phases: readonly CreationPhaseId[], gamePlatform?: GamePlatformId): string {
  if (phases.length === 0) {
    return '';
  }

  const steps = phases
    .map((id, n) => `## Step ${n + 1} — ${phaseById(id).label}\n${phaseTaskFor(id, gamePlatform)}`)
    .join('\n\n');

  return (
    `${MANAGED_BUILD_OPEN}\n` +
    'This is the project’s FIRST BUILD. The starter project already exists and is installed — do not ' +
    're-create it. Run the steps below one after another in this single turn; do not stop between them ' +
    'or ask for permission to continue. If part of a step is already done (an earlier attempt was ' +
    'interrupted), check the project and carry on from where it stands.\n\n' +
    `${steps}\n\n` +
    `The build is finished only when every step is done and ${FINAL_CHECK_CLAUSE[gamePlatform ?? 'babylonjs']} ` +
    'passes after your last change. Keep your todo list current across all the steps, and START ' +
    'EVERY todo with its step number (`Step 1: …`, `Step 2: …`) — the user’s progress card follows it.\n' +
    MANAGED_BUILD_CLOSE
  );
}

/**
 * Mark the phases a managed first build reported complete (`agentMeta.creationPhasesCompleted`) as done,
 * in plan order, from `plan.next`. Stops at the first phase the turn did not report, so a plan can never
 * skip a step it still owes. Never moves backwards. Pure.
 */
export function advanceCreationPlanTo(
  plan: CreationPlan,
  completed: readonly CreationPhaseId[],
  record: Omit<CreationPhaseRecord, 'id'>,
): CreationPlan {
  let next = plan;

  while (!isCreationPlanComplete(next) && completed.includes(next.phases[next.next])) {
    next = advanceCreationPlan(next, { ...record, id: next.phases[next.next] });
  }

  return next;
}

/** `agentMeta.creationPhasesCompleted`, validated — `null` when absent or malformed (the legacy engine). */
export function parseCreationPhasesCompleted(value: unknown): CreationPhaseId[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const ids = value.map(parseCreationPhaseId).filter((id): id is CreationPhaseId => id !== null);

  return ids.length === value.length ? ids : null;
}
