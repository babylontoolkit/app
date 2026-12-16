/**
 * The EFFORT PILL (`_specs/effort-selector_plan.md` D7) — the always-visible readout of the thinking
 * effort the next turn will ask for, and the trigger for `EffortPanel`.
 *
 * It sits LAST in the composer's right group, just after the model pill (owner, 2026-12-15: *"move the
 * Thinking Effort after the Model Selector … and always use that little graph bar"*), in both composers —
 * the landing page's and an open project's.
 *
 * 🔴 ALWAYS THE METER, AND A FIXED WIDTH (§4.1a — "a right-aligned toolbar must not RESIZE"). The pill is
 * a level meter — one bar per offered level, filled up to the current one (a miniature of the panel's
 * notches) — in a box fixed at four bars' width, so neither a level change nor a deploy switching Max on
 * or off moves any control beside it. The level is named in its tooltip and accessible name. (Until
 * 2026-12-15 the landing composer showed a labelled pill; the open-project row, at ≤40px spare, never had
 * room for one — measured live 2026-10-02.)
 */
import { useStore } from '@nanostores/react';
import { classNames } from '~/utils/classNames';
import { EFFORT_LABELS, baseEffortStore, effortPanelOpen, offeredEffortLevelsStore } from '~/lib/stores/effort';
import { EFFORT_PILL_ATTR } from './EffortPanel';

/**
 * The pill's class string — the primary-button look of the bridge warning's **Set up** button (a light
 * purple fill in the brand colour, owner 2026-12-15) on a plain `<button>` (`IconButton` does not forward
 * ARIA or data attributes), with the model pill's compact `px-1`. Exported so a spec can pin that it does
 * not depend on the selected level.
 */
export const EFFORT_PILL_CLASS =
  'flex items-center gap-1 rounded-md px-1 py-1 transition-all bg-bolt-elements-button-primary-background hover:bg-bolt-elements-button-primary-backgroundHover text-bolt-elements-button-primary-text focus:outline-none';

/** Bar heights (px) for the meter, lowest level first. */
const METER_HEIGHTS = [5, 8, 11, 14];

export function EffortPill() {
  const effort = useStore(baseEffortStore);
  const offered = useStore(offeredEffortLevelsStore);
  const open = useStore(effortPanelOpen);
  const label = EFFORT_LABELS[effort];
  const currentIndex = offered.indexOf(effort);

  return (
    <button
      type="button"
      title={`Thinking effort: ${label}. Click to change.`}
      aria-label={`Thinking effort: ${label}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      className={classNames(EFFORT_PILL_CLASS, { '!bg-bolt-elements-button-primary-backgroundHover': open })}
      onClick={() => effortPanelOpen.set(!effortPanelOpen.get())}
      {...{ [EFFORT_PILL_ATTR]: '' }}
    >
      {/* Fixed at four bars' width whatever is offered; the bars present are centred in it. */}
      <span
        aria-hidden="true"
        data-testid="effort-pill-meter"
        className="flex items-end justify-center gap-[2px] w-[18px] h-[16px]"
      >
        {offered.map((level, index) => (
          <span
            key={level}
            data-filled={index <= currentIndex}
            className={classNames(
              'block w-[3px] rounded-[1px] bg-current',
              index <= currentIndex ? 'opacity-100' : 'opacity-30',
            )}
            style={{ height: METER_HEIGHTS[index] ?? METER_HEIGHTS[METER_HEIGHTS.length - 1] }}
          />
        ))}
      </span>
    </button>
  );
}
