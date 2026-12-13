import { motion, type Variants } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { ThemeSwitch } from '~/components/ui/ThemeSwitch';
import { ControlPanel } from '~/components/@settings/core/ControlPanel';
import { SettingsButton, HelpButton } from '~/components/ui/SettingsButton';
import { cubicEasingFn } from '~/utils/easings';
import { watchProjectLibrary } from '~/lib/local-project/project-library';
import { onAccountLink } from './account-link';
import { ChatList } from './ChatList';
import { classNames } from '~/utils/classNames';
import { useStore } from '@nanostores/react';
import {
  sidebarDockableStore,
  sidebarDockedEffective,
  sidebarOverlayOpen,
  setSidebarOverlayOpen,
  startSidebarViewportSync,
} from '~/lib/stores/sidebar';
import { brand } from '~/config/brand';
import { useDisplayIdentity } from '~/lib/hooks/useSession';

const menuVariants = {
  closed: {
    opacity: 0,
    visibility: 'hidden',
    left: '-340px',
    transition: {
      duration: 0.2,
      ease: cubicEasingFn,
    },
  },
  open: {
    opacity: 1,
    visibility: 'initial',
    left: 0,
    transition: {
      duration: 0.2,
      ease: cubicEasingFn,
    },
  },
} satisfies Variants;

function CurrentDateTime() {
  const [dateTime, setDateTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setDateTime(new Date());
    }, 60000);

    return () => clearInterval(timer);
  }, []);

  /*
   * Lives in the FOOTER (2026-08-02), centred, in the slot the wordmark vacated. It used to sit
   * directly under the top strip, which put a clock immediately above the chat list — the panel's
   * actual job — and pushed everything down a row. It carries no border of its own: the footer it
   * now sits in already has a `border-t`, and a second rule 1px away reads as a mistake.
   *
   * ── NO CLOCK GLYPH (owner, 2026-08-02) ────────────────────────────────────────────────────────
   * It had one in the old full-width row, where the icon was the row's left anchor and the text ran
   * away from it. Centred between two ICON buttons (settings, theme) it stopped being a label and
   * became a third icon in the row — one that is not a control, sitting between two that are. A date
   * and a time need no glyph to be recognised as a date and a time.
   */
  return (
    <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400 whitespace-nowrap">
      <span>{dateTime.toLocaleDateString()}</span>
      <span>{dateTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
    </div>
  );
}

/**
 * The sidebar's user bar (2026-08-02): the ROW the date/time used to occupy, directly under the
 * gradient strip — same container, same border — now dedicated to who you are. Name left, avatar
 * right; the clock moved to the footer's centre slot. It moves WITH the sidebar, so unlike the
 * header-pinned identity it replaced there is no animation seam for it to flash on.
 *
 * `identity.name` is EMPTY while `/api/me` is in flight, deliberately (`~/lib/identity`): asserting a
 * name we have not been told and swapping it a moment later is the defect that module exists to
 * remove. The avatar well renders regardless, so the row does not reflow when the name arrives.
 */
function SidebarIdentity() {
  const identity = useDisplayIdentity();

  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-gray-100 dark:border-gray-800/50">
      <div className="flex flex-col min-w-0">
        <span className="font-medium text-sm truncate text-gray-900 dark:text-gray-100">{identity.name}</span>
        {identity.secondary && (
          <span className="text-[11px] truncate text-gray-500 dark:text-gray-500">{identity.secondary}</span>
        )}
      </div>

      <div className="flex items-center justify-center w-8 h-8 overflow-hidden bg-gray-100 dark:bg-gray-800 rounded-full shrink-0">
        {identity.avatar ? (
          <img
            src={identity.avatar}
            alt={identity.name || 'User'}
            className="w-full h-full object-cover"
            loading="eager"
            decoding="sync"
          />
        ) : (
          <div className="i-ph:user-fill text-base text-gray-500 dark:text-gray-400" />
        )}
      </div>
    </div>
  );
}

export const Menu = () => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  /*
   * 🔴 The EFFECTIVE dock, never the raw preference (`~/lib/stores/sidebar`). Below
   * `SIDEBAR_DOCK_MIN_WIDTH` a stored `docked: true` must not pin the drawer: measured at a 500px
   * viewport it sat over the content at 340px — 68% of the screen — because the body's dock offset is
   * suppressed there and the drawer's width was not. Reading `sidebarDockedStore` here is that bug.
   */
  const docked = useStore(sidebarDockedEffective);
  const dockable = useStore(sidebarDockableStore);

  // One listener for the tab; idempotent, so mounting the Menu twice is harmless.
  useEffect(() => startSidebarViewportSync(), []);

  /*
   * Three ways the drawer can be showing, and the narrow one is not hover-driven: a touch device
   * fires no `mousemove`, so without the header button summoning `overlayOpen` the sidebar would be
   * unreachable on exactly the screens this change is about.
   */
  const overlayOpen = useStore(sidebarOverlayOpen);
  const isOpen = open || docked || overlayOpen;

  // The folder is read while the list can be seen; the dashboard shares the same reading.
  useEffect(() => (isOpen ? watchProjectLibrary() : undefined), [isOpen]);

  useEffect(() => onAccountLink(() => setIsSettingsOpen(true)), []);

  /*
   * Reserve a column on <body> while docked so page content reflows beside the sidebar instead of
   * being overlapped. Only runs where the Menu is mounted, and cleans up on unmount / undock.
   */
  useEffect(() => {
    if (docked) {
      document.body.classList.add('sidebar-docked');
    } else {
      document.body.classList.remove('sidebar-docked');
    }

    return () => document.body.classList.remove('sidebar-docked');
  }, [docked]);

  /*
   * The overlay is a NARROW-viewport affordance, so widening past the breakpoint must retire it —
   * otherwise a desktop window that was briefly narrow keeps a floating drawer over a layout that now
   * has a docked column reserved for it, i.e. the sidebar twice.
   */
  useEffect(() => {
    if (dockable && overlayOpen) {
      setSidebarOverlayOpen(false);
    }
  }, [dockable, overlayOpen]);

  useEffect(() => {
    // When docked, the sidebar is pinned open — the edge-hover auto-slide is disabled entirely.
    if (docked) {
      return undefined;
    }

    const enterThreshold = 20;
    const exitThreshold = 20;

    function onMouseMove(event: MouseEvent) {
      if (isSettingsOpen) {
        return;
      }

      if (event.pageX < enterThreshold) {
        setOpen(true);
      }

      if (menuRef.current && event.clientX > menuRef.current.getBoundingClientRect().right + exitThreshold) {
        setOpen(false);
      }
    }

    window.addEventListener('mousemove', onMouseMove);

    return () => {
      window.removeEventListener('mousemove', onMouseMove);
    };
  }, [isSettingsOpen, docked]);

  const handleSettingsClick = () => {
    setIsSettingsOpen(true);
    setOpen(false);
  };

  const handleSettingsClose = () => {
    setIsSettingsOpen(false);
  };

  return (
    <>
      {/*
       * The sidebar is ALWAYS dark chrome, regardless of the app's light/dark theme. `data-theme="dark"`
       * on a display:contents wrapper re-scopes both the `dark:` variants and the `--bolt-elements-*`
       * tokens for its subtree (variables.scss), without a layout box that would disturb the fixed
       * drawer. The settings ControlPanel below stays OUTSIDE this wrapper so it follows the app theme.
       */}
      <div className="contents" data-theme="dark">
        {/*
         * The overlay's dismiss surface — narrow viewports only, and only while summoned.
         *
         * On a wide screen the drawer closes when the pointer leaves it (the `mousemove` handler
         * above). A touch device fires no `mousemove` at all, so without this the drawer opens and
         * can never be put away — the same dead end as the pinned sidebar this change is fixing, one
         * gesture later. It is deliberately NOT rendered when docked or dockable: a scrim over a
         * pinned column would grey out the app the user chose to keep beside their work.
         */}
        {overlayOpen && !dockable && (
          <div
            className="fixed inset-0 z-sidebar-scrim bg-black/50"
            onClick={() => setSidebarOverlayOpen(false)}
            aria-hidden="true"
          />
        )}

        {/*
         * `initial={isOpen...}`: mount already in the current open/closed state so a docked sidebar does
         * NOT replay its slide-in on every route change (each view mounts its own Menu). Only genuine
         * open/close transitions animate; navigating while docked is seamless.
         *
         * The `min()` width keeps the drawer narrower than the screen it floats over. Docked it is
         * always the flat 340px the body offset reserves (docking only exists at >=1024px, where 85vw
         * is far larger), so this changes nothing there — it bounds the narrow overlay only, and the
         * 15% gutter leaves the page visible behind it rather than reading as a full-screen page.
         */}
        <motion.div
          ref={menuRef}
          initial={isOpen ? 'open' : 'closed'}
          animate={isOpen ? 'open' : 'closed'}
          variants={menuVariants}
          style={{ width: 'min(var(--sidebar-dock-width, 340px), 85vw)' }}
          className={classNames(
            'flex selection-accent flex-col side-menu fixed top-0 h-full',
            'bg-white dark:bg-gray-950 border-r border-bolt-elements-borderColor text-sm',

            // Docked reads as an attached column (square edge, no float); undocked floats as a drawer.
            docked ? '' : 'rounded-r-2xl shadow-sm',
            isSettingsOpen ? 'z-40' : 'z-sidebar',
          )}
        >
          <div
            style={{ background: 'var(--chrome-gradient)' }}
            className={classNames(
              'h-[var(--header-height)] flex items-center justify-between px-4 border-b border-gray-100 dark:border-gray-800/50',
              docked ? '' : 'rounded-tr-2xl',
            )}
          >
            {/*
             * Deliberately EMPTY. When the sidebar is docked this strip sits beside the header at the
             * same height with the same gradient, so the chrome band reads as one continuous bar
             * across the top of the screen — that continuity is its whole job. The user bar is the
             * ROW BELOW (`SidebarIdentity`, where the date/time used to be), not this strip.
             */}
            {/*
             * Hidden (hide-don't-delete, the Deploy "Coming Soon" precedent — §4.1a). Documentation
             * is not orphaned: it is one click away in the avatar dropdown's "Help & Documentation"
             * item and in the ⋯ main menu's Help & diagnostics group.
             */}
            {false && <HelpButton onClick={() => window.open(brand.urls.docs, '_blank')} />}
          </div>
          <SidebarIdentity />
          <div className="flex-1 flex flex-col h-full w-full overflow-hidden">
            <div className="p-4 pb-3">
              <a
                href="/dashboard"
                className="flex gap-2 items-center bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-lg px-4 py-2 transition-colors border border-gray-200 dark:border-gray-700"
              >
                <span className="inline-block i-ph:squares-four h-4 w-4" aria-hidden="true" />
                <span className="text-sm font-medium">Dashboard</span>
              </a>
            </div>
            <ChatList />
            {/*
             * The footer's centre slot holds the CLOCK (2026-08-02; it held the wordmark for a few
             * hours, which went back to the page header where it started). The date/time used to be a
             * full-width row directly under the top strip — a clock sitting above the chat list, which
             * is the panel's actual job.
             *
             * **A 3-column grid, not `justify-between`.** With three children `justify-between`
             * centres the middle one only while the two side controls happen to be the same width.
             * They are today (both `IconButton size="xl"`), which is exactly what makes it a trap:
             * the left slot is a flex row built to hold more than one button, and the day a second
             * one lands there the centre slides off with nothing to explain why. `1fr auto 1fr`
             * centres it by construction.
             */}
            <div className="grid grid-cols-[1fr_auto_1fr] items-center border-t border-gray-200 dark:border-gray-800 px-4 py-3">
              <div className="flex items-center gap-3 justify-self-start">
                <SettingsButton onClick={handleSettingsClick} />
              </div>

              <div className="justify-self-center">
                <CurrentDateTime />
              </div>

              <div className="justify-self-end">
                <ThemeSwitch />
              </div>
            </div>
          </div>
        </motion.div>
      </div>

      <ControlPanel open={isSettingsOpen} onClose={handleSettingsClose} />
    </>
  );
};
