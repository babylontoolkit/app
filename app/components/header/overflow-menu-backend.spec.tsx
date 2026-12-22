// @vitest-environment jsdom
/**
 * THE ⋯ MENU OPENS THE PROJECT'S OWN BACKEND, NEVER A BROWSER-WIDE ONE (supabase-game-backend T1, D31).
 *
 * The "Game Backend" row used to dispatch `open-supabase-connection`, which the chat's `SupabaseConnection`
 * listened for to open a dialog that kept a Supabase token in `localStorage`. That dialog and its storage are
 * gone: the developer's Supabase access lives in an encrypted HttpOnly cookie, and a backend is set up inside
 * each project. A row left behind would dispatch an event nobody listens for — a button that silently does
 * nothing — so this pins that the row is gone and that nothing still listens for the old event.
 *
 * Since 2026-12-15 the menu has a **Backend** row again, of a different kind: it opens the OPEN project's Game
 * Backend panel (it was a toolbar button until the top bar got crowded), so it is pinned to do exactly that. The
 * workbench's file map is empty here, so the project's gate is not known yet (game-services-gate D3); the row while the
 * gate is off is pinned in `.agents/specs/game-services-gate/tests/panel-gate.spec.tsx`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { atom } from 'nanostores';

vi.mock('~/lib/persistence', () => ({ projectId: atom<string | undefined>(undefined) }));
vi.mock('~/components/chat/NewChatButton.client', () => ({ useStartNewChat: () => vi.fn() }));
vi.mock('~/components/chat/RemixProjectButton.client', () => ({
  useRemixProject: () => ({ remix: vi.fn(), busy: false }),
}));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: { downloadZip: vi.fn(), files: atom({}) } }));

import { projectId as projectIdStore } from '~/lib/persistence';
import { BACKEND_RETURN_FOCUS_ATTRIBUTE, backendPanelStore } from '~/lib/stores/game-backend-panel';
import { OverflowMenu } from './OverflowMenu.client';

const REPO = process.cwd();

/** Comment-stripped, so a rule QUOTED in prose can never be mistaken for the rule being in force. */
const strip = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

afterEach(() => {
  cleanup();
  projectIdStore.set(undefined);
  backendPanelStore.set(null);
});

/** Opens the menu with the keyboard (Radix ignores a scripted click in jsdom). */
function openMenu(): void {
  projectIdStore.set('proj_1');
  render(<OverflowMenu />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Menu' }), { key: 'Enter' });
}

describe("the ⋯ menu's Game Services row", () => {
  it("opens the open project's Game Services panel at its overview", () => {
    openMenu();

    expect(backendPanelStore.get()).toBeNull();

    fireEvent.click(screen.getByRole('menuitem', { name: /^Game Services$/ }));

    expect(backendPanelStore.get()).toEqual({ projectId: 'proj_1', section: 'overview' });
  });

  it('sits in its own group after New chat, before Export as ZIP', () => {
    openMenu();

    const rows = screen.getAllByRole('menuitem').map((row) => row.textContent?.trim());

    expect(rows.indexOf('Game Services')).toBe(rows.indexOf('New chat') + 1);
    expect(rows.indexOf('Export as ZIP')).toBe(rows.indexOf('Game Services') + 1);
  });

  it('the menu button is where the focus goes back to when the panel closes', () => {
    openMenu();

    expect(screen.getByRole('button', { name: 'Menu' }).hasAttribute(BACKEND_RETURN_FOCUS_ATTRIBUTE)).toBe(true);
  });
});

describe('the ⋯ menu offers no dead Game Backend row', () => {
  it('has no Game Backend row', () => {
    openMenu();

    expect(screen.queryByText('Game Backend')).toBeNull();
  });

  /* CONTROL: the menu really opened, so the absence above is not an unopened menu. */
  it('CONTROL — the menu opens and shows its other rows', () => {
    openMenu();

    expect(screen.getByText('Report a bug')).toBeTruthy();
  });

  it('nothing in the menu or the composer dispatches or listens for the old dialog event', () => {
    const menu = strip(readFileSync(join(REPO, 'app/components/header/OverflowMenu.client.tsx'), 'utf-8'));
    const chatBox = strip(readFileSync(join(REPO, 'app/components/chat/ChatBox.tsx'), 'utf-8'));

    expect(menu).not.toContain('open-supabase-connection');
    expect(chatBox).not.toContain('SupabaseConnection');
    expect(existsSync(join(REPO, 'app/components/chat/SupabaseConnection.tsx'))).toBe(false);

    // CONTROL: the stripper leaves ordinary source intact.
    expect(chatBox).toContain('export const ChatBox');
  });
});
