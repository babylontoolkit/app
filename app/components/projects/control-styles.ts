/** The buttons of the project screens, so a dashboard, a panel and a notice draw one kind of control. */

/** Visible on keyboard focus only, in both themes. */
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500';

export const PRIMARY_BUTTON = `inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white bg-accent-500 hover:bg-bolt-elements-button-primary-backgroundHover transition-colors disabled:opacity-60 focus-visible:ring-offset-2 focus-visible:ring-offset-bolt-elements-background-depth-1 ${FOCUS_RING}`;

export const SECONDARY_BUTTON = `inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm border border-bolt-elements-borderColor text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-3 transition-colors disabled:opacity-60 ${FOCUS_RING}`;

/** One icon of a card's action row. */
export const CARD_ICON_BUTTON = `px-3 py-2.5 text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-3 flex items-center justify-center border-l border-bolt-elements-borderColor focus-visible:ring-inset ${FOCUS_RING}`;

/** A card's main action: the wide button at the left of its action row. */
export const CARD_MAIN_BUTTON = `flex-1 text-center py-2.5 font-medium text-white bg-accent-500 hover:bg-bolt-elements-button-primary-backgroundHover flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white`;

/** A card's frame, shared by every kind of card so the grid reads as one list. */
export const CARD_FRAME =
  'rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 overflow-hidden flex flex-col transition-opacity';

export const CHIP = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full max-w-full';
