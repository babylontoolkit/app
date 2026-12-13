import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PENDING_CHAT_KEY,
  PENDING_FRESH_CHAT_KEY,
  PENDING_OPEN_KEY,
  hasPendingProjectMount,
  setPendingOpenProject,
  takePendingProjectMount,
} from './pending-remix';

/**
 * The pending-mount baton hands a project id from another page to the builder on its next load. Two
 * properties matter for correctness (§4.1, §4.5.6):
 *   - read-once: a refresh must NOT re-mount over later work;
 *   - the chat slots never go stale: a leftover id silently opens the WRONG conversation, which reads
 *     as data loss to the user while everything is in fact still there.
 */
describe('pending project mount baton', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parks and takes an open id, once', () => {
    setPendingOpenProject('proj-open');

    expect(store.get(PENDING_OPEN_KEY)).toBe('proj-open');
    expect(takePendingProjectMount()).toEqual({ projectId: 'proj-open', serverChatId: undefined, freshChat: false });
    expect(takePendingProjectMount()).toBeNull();
  });

  it('returns null when nothing is parked', () => {
    expect(takePendingProjectMount()).toBeNull();
  });
});

/**
 * The peek decides, on the builder's FIRST render, whether the boot splash shows for a parked
 * open (the consuming read runs in an effect — after that render already chose what to draw).
 * The property that must never regress: peeking CONSUMES NOTHING. Multiple `useChatHistory` instances
 * peek; if peeking ate the baton, the mount effect would find nothing and the project would never open.
 */
describe('hasPendingProjectMount (the splash peek)', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sees a parked open', () => {
    setPendingOpenProject('proj-open');
    expect(hasPendingProjectMount()).toBe(true);
  });

  it('sees nothing when nothing is parked', () => {
    expect(hasPendingProjectMount()).toBe(false);
  });

  it('never consumes: the take still finds the baton after any number of peeks', () => {
    setPendingOpenProject('proj-open');

    expect(hasPendingProjectMount()).toBe(true);
    expect(hasPendingProjectMount()).toBe(true);
    expect(takePendingProjectMount()?.projectId).toBe('proj-open');

    // And after consumption the peek agrees the baton is gone.
    expect(hasPendingProjectMount()).toBe(false);
  });
});

describe('which conversation comes back (§4.5.6)', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to the latest chat — no id, no fresh flag', () => {
    setPendingOpenProject('proj');

    expect(store.has(PENDING_CHAT_KEY)).toBe(false);
    expect(store.has(PENDING_FRESH_CHAT_KEY)).toBe(false);
    expect(takePendingProjectMount()).toEqual({ projectId: 'proj', serverChatId: undefined, freshChat: false });
  });

  it('carries a specific chat id', () => {
    setPendingOpenProject('proj', 'chat-abc');

    expect(takePendingProjectMount()).toEqual({ projectId: 'proj', serverChatId: 'chat-abc', freshChat: false });
  });

  it('carries the fresh-chat intent, with no chat id', () => {
    setPendingOpenProject('proj', 'fresh');

    expect(takePendingProjectMount()).toEqual({ projectId: 'proj', serverChatId: undefined, freshChat: true });
  });

  /**
   * 🔴 The stale-slot bug. Park a specific chat, then open a project normally: without the clear, the
   * second open silently restores the FIRST project's conversation.
   */
  it('clears a previous chat id when the next open does not name one', () => {
    setPendingOpenProject('proj-a', 'chat-abc');
    setPendingOpenProject('proj-b');

    expect(takePendingProjectMount()).toEqual({ projectId: 'proj-b', serverChatId: undefined, freshChat: false });
  });

  it('clears a previous fresh flag when the next open does not want one', () => {
    setPendingOpenProject('proj-a', 'fresh');
    setPendingOpenProject('proj-b');

    expect(takePendingProjectMount()?.freshChat).toBe(false);
  });

  it('clears a previous chat id when the next open is fresh', () => {
    setPendingOpenProject('proj-a', 'chat-abc');
    setPendingOpenProject('proj-b', 'fresh');

    expect(takePendingProjectMount()).toEqual({ projectId: 'proj-b', serverChatId: undefined, freshChat: true });
  });

  it('clears a previous fresh flag when the next open names a chat', () => {
    setPendingOpenProject('proj-a', 'fresh');
    setPendingOpenProject('proj-b', 'chat-xyz');

    expect(takePendingProjectMount()).toEqual({ projectId: 'proj-b', serverChatId: 'chat-xyz', freshChat: false });
  });

  it('consumes the chat slots even when no project is parked, so they cannot leak forward', () => {
    store.set(PENDING_CHAT_KEY, 'chat-abc');
    store.set(PENDING_FRESH_CHAT_KEY, '1');

    expect(takePendingProjectMount()).toBeNull();
    expect(store.has(PENDING_CHAT_KEY)).toBe(false);
    expect(store.has(PENDING_FRESH_CHAT_KEY)).toBe(false);
  });

  it('reads the chat slots once', () => {
    setPendingOpenProject('proj', 'chat-abc');

    expect(takePendingProjectMount()?.serverChatId).toBe('chat-abc');
    expect(store.has(PENDING_CHAT_KEY)).toBe(false);
  });
});
