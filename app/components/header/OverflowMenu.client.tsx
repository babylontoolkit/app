/**
 * The header's MAIN MENU — the home for general options, now and as they accumulate (SPEC §4.5.6, §5A).
 *
 * ## Why this exists
 *
 * Every general-purpose action used to be its own top-level button. `Report Bug` and `Debug Log` were
 * accent-filled pills sitting between Deploy and the git controls; `New chat` was pinned to the far
 * right. None of them is wrong to have — they are wrong to have *at the same visual weight as shipping
 * your game*, and a toolbar where everything is primary has no primary.
 *
 * This is where general options live from now on. The rule for what belongs here: **real, but not on
 * the path you walk every session.** Anything needed mid-flow (share, sync, media, the workbench) stays
 * visible; anything a user goes LOOKING for belongs behind the ⋯. New options go here by default — the
 * row is the exception, not the destination.
 *
 * ## The menu is GROUPS, not a list — add to a group, never to the bottom
 *
 * Separators here are structure, not decoration. Each group answers a different question, so a reader
 * scanning the menu can skip two-thirds of it:
 *
 *   1. **Session** — what am I doing with this conversation? (`New chat`)
 *   2. **This game's services** — what runs for this game online? (`Game Services`, the project's Game Services panel)
 *   3. **Take it with you** — how do I get a copy of my game out of this session? (`Export as ZIP`,
 *      `Remix project` — a ZIP on disk, or a new owned clone).
 *   4. **Help & diagnostics** — something is wrong, or I want to tell you about it.
 *
 * A menu that grows by appending becomes an undifferentiated list of a dozen items, which is the same
 * failure the toolbar itself just came back from: enough individually-reasonable additions and the
 * whole reads as noise. **A new item joins the group it belongs to**; if it belongs to none, that is
 * the signal to add a new group with its own separator — not to drop it at the end.
 *
 * Likely future groups, so the shape is obvious rather than guessed: **Project** (settings, rename,
 * delete), **View** (theme, layout), **Connections** (MCP, if it ever leaves its composer-row control). The
 * old Game Backend row that opened a browser-wide Supabase dialog is gone (supabase-game-backend D31); the
 * Backend row in group 2 opens the open project's own panel instead.
 *
 * Export ZIP is in group 3 because it had no header home at all despite being, under repo-primary
 * persistence, one of the few ways to get your game out of the browser — and it is available to ALL
 * users, never Pro-gated (§4.6.1: Pro gates exactly one thing, BYOK).
 */
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { toast } from 'react-toastify';
import { useStore } from '@nanostores/react';
import { useId, useRef } from 'react';
import { workbenchStore } from '~/lib/stores/workbench';
import { projectId as projectIdStore } from '~/lib/persistence';
import { useStartNewChat } from '~/components/chat/NewChatButton.client';
import { useRemixProject } from '~/components/chat/RemixProjectButton.client';
import { classNames } from '~/utils/classNames';
import { brand } from '~/config/brand';
import { TOOLBAR_ICON_BUTTON_FILLED, TOOLBAR_MENU_CONTENT, TOOLBAR_MENU_ITEM } from './toolbar-button';
import { localProjectState, reloadFromDisk } from '~/lib/local-project';
import { BACKEND_RETURN_FOCUS_ATTRIBUTE, openBackendPanel } from '~/lib/stores/game-backend-panel';
import { GAME_SERVICES_OFF_HINT, gameServicesGateStore } from '~/components/game-backend/BackendPanelHost';

/** One definition, so the group boundaries stay identical as groups are added. */
const SEPARATOR = 'h-px bg-bolt-elements-borderColor my-1';

/** What the Game Services row says on hover while the project's game services are on. */
const GAME_SERVICES_ROW_TITLE = "Set up this game's online services";

export function OverflowMenu() {
  const activeProjectId = useStore(projectIdStore);
  const startNewChat = useStartNewChat();
  const { remix: remixProject, busy: remixing } = useRemixProject();
  const diskState = useStore(localProjectState);
  const onDisk = diskState.kind === 'connected' && diskState.project !== undefined;

  /*
   * The gate, `"enabled"` in the project's game-backend.json (game-services-gate D3): a computed store over the file
   * map, so the menu draws itself again only when the answer changes, never for each file written.
   */
  const areGameServicesOff = useStore(gameServicesGateStore) === 'off';
  const gameServicesHintId = useId();

  /*
   * Set when Backend is chosen, so the menu does not take the focus back to its button as it closes: the panel
   * has just taken it, and its dialog must keep it.
   */
  const openingBackend = useRef(false);

  if (!activeProjectId) {
    return null;
  }

  const exportZip = async () => {
    try {
      await workbenchStore.downloadZip();
    } catch (error) {
      // Never fails silently: the user asked for their files and has to know if they did not get them.
      toast.error(`Could not export your project: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  };

  const downloadDebugLog = async () => {
    try {
      const { downloadDebugLog: download } = await import('~/utils/debugLogger');
      await download();
    } catch (error) {
      toast.error(`Could not download the debug log: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  };

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        {/*
         * Filled in the ACCENT, by owner request — the main menu reads as a persistent affordance
         * rather than a bare icon, and fill is reserved for it and the git chip alone (§4.1a). One
         * complete constant, never `classNames(TOOLBAR_ICON_BUTTON, …)`: the base style's quiet hover
         * is emitted later in the stylesheet and would strip the fill on hover.
         */}
        <button
          type="button"
          title="Menu"
          aria-label="Menu"
          className={TOOLBAR_ICON_BUTTON_FILLED}
          {...{ [BACKEND_RETURN_FOCUS_ATTRIBUTE]: '' }}
        >
          <div className="i-ph:dots-three-bold text-sm" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className={classNames(TOOLBAR_MENU_CONTENT, 'min-w-[220px]')}
          onCloseAutoFocus={(event) => {
            if (openingBackend.current) {
              openingBackend.current = false;
              event.preventDefault();
            }
          }}
        >
          {/* ── 1. Session ─────────────────────────────────────────────────────────── */}
          <DropdownMenu.Group>
            <DropdownMenu.Item className={TOOLBAR_MENU_ITEM} onSelect={startNewChat}>
              <div className="i-ph:chat-teardrop-dots" />
              <span>New chat</span>
            </DropdownMenu.Item>
          </DropdownMenu.Group>

          <DropdownMenu.Separator className={SEPARATOR} />

          {/*
           * ── 2. This game's services ──────────────────────────────────────────────
           *
           * Game Services opens the open project's Game Services panel (§4.15; named "Backend" until 2026-12-20, owner). It was a toolbar
           * button beside Media until the top bar got crowded (owner, 2026-12-15); the panel itself is hosted by
           * `BackendPanelHost` in the header, so links into a section still open it. While the project's gate is off
           * (`"enabled": false` in src/config/game-backend.json, game-services-gate D3) the row is disabled and says
           * where the gate is set: an honest pointer, not a dead end.
           */}
          <DropdownMenu.Group>
            <DropdownMenu.Item
              className={classNames(TOOLBAR_MENU_ITEM, areGameServicesOff && 'cursor-not-allowed opacity-60')}
              title={areGameServicesOff ? GAME_SERVICES_OFF_HINT : GAME_SERVICES_ROW_TITLE}
              disabled={areGameServicesOff}
              aria-describedby={areGameServicesOff ? gameServicesHintId : undefined}
              onSelect={() => {
                openingBackend.current = true;
                openBackendPanel(activeProjectId);
              }}
            >
              <div className="i-ph:cloud" />
              {areGameServicesOff ? (
                <span className="flex flex-col">
                  <span>Game Services</span>
                  <span id={gameServicesHintId} className="text-xs text-bolt-elements-textTertiary">
                    {GAME_SERVICES_OFF_HINT}
                  </span>
                </span>
              ) : (
                <span>Game Services</span>
              )}
            </DropdownMenu.Item>
          </DropdownMenu.Group>

          <DropdownMenu.Separator className={SEPARATOR} />

          {/*
           * ── 3. Take it with you ──────────────────────────────────────────────────
           *
           * Both items are ways to get a copy of your game out of this session. Remix Project is the
           * self-remix (§4.8): clone this game into a new owned copy — it moved here from the sidebar
           * chat list (owner, 2026-07-23) because remixing belongs to the PROJECT, not to a row in the
           * conversation list, and it sits AFTER Export as ZIP by owner request. The menu closes on
           * select (like every item here); the double-invoke guard lives in `useRemixProject` (`busy`),
           * so a re-open + re-select cannot mint two clones.
           */}
          <DropdownMenu.Group>
            <DropdownMenu.Item className={TOOLBAR_MENU_ITEM} onSelect={() => void exportZip()}>
              <div className="i-ph:file-zip" />
              <span>Export as ZIP</span>
            </DropdownMenu.Item>

            <DropdownMenu.Item className={TOOLBAR_MENU_ITEM} disabled={remixing} onSelect={() => void remixProject()}>
              <div className="i-ph:copy" />
              <span>Remix project</span>
            </DropdownMenu.Item>

            {/*
             * The disk folder (§4.5.4d) — group 3's question exactly ("how do I get my game out of
             * this session?"), answered permanently: it is already out, in `<folder>/<project>`.
             * Offered ONLY while the open project is mirrored, never as a disabled row (§4.1a: a
             * permanently-disabled item is a dead end). External edits are polled in by themselves;
             * this is the "now, please" for the impatient and the one honest control when the poll
             * is deferred behind a running generation.
             */}
            {onDisk && (
              <DropdownMenu.Item className={TOOLBAR_MENU_ITEM} onSelect={() => void reloadFromDisk()}>
                <div className="i-ph:folder-open" />
                <span>Reload from disk</span>
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Group>

          <DropdownMenu.Separator className={SEPARATOR} />

          {/* ── 4. Help & diagnostics ──────────────────────────────────────────────── */}
          <DropdownMenu.Group>
            <DropdownMenu.Item
              className={TOOLBAR_MENU_ITEM}
              onSelect={() => window.open(`mailto:${brand.support.email}?subject=Bug%20report`, '_blank')}
            >
              <div className="i-ph:bug" />
              <span>Report a bug</span>
            </DropdownMenu.Item>

            <DropdownMenu.Item className={TOOLBAR_MENU_ITEM} onSelect={() => void downloadDebugLog()}>
              <div className="i-ph:download-simple" />
              <span>Download debug log</span>
            </DropdownMenu.Item>
          </DropdownMenu.Group>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
