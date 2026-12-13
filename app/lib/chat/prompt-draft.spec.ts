// @vitest-environment jsdom
/** The unsent message stays on the computer: it is never put in a cookie, and the old cookie is retired. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetPromptDraft, keepPromptDraft, PROMPT_DRAFT_KEY, readPromptDraft } from './prompt-draft';

const DRAFT = 'a kart racer on a neon ring road';

describe('the message being typed', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    document.cookie = `${PROMPT_DRAFT_KEY}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });

  it('survives a reload without being put in a cookie', () => {
    keepPromptDraft(`  ${DRAFT}  `);

    expect(readPromptDraft()).toBe(DRAFT);
    expect(document.cookie).not.toContain(PROMPT_DRAFT_KEY);
  });

  it('is taken over from the old cookie once, and the cookie is deleted', () => {
    document.cookie = `${PROMPT_DRAFT_KEY}=${encodeURIComponent(DRAFT)}; path=/`;

    expect(readPromptDraft()).toBe(DRAFT);
    expect(document.cookie).not.toContain(PROMPT_DRAFT_KEY);
    expect(readPromptDraft()).toBe(DRAFT);
  });

  it('is gone once it is sent or cleared', () => {
    keepPromptDraft(DRAFT);
    forgetPromptDraft();
    expect(readPromptDraft()).toBe('');

    keepPromptDraft(DRAFT);
    keepPromptDraft('   ');
    expect(localStorage.getItem(PROMPT_DRAFT_KEY)).toBeNull();
  });

  it('never breaks the chat box when the browser refuses storage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });

    expect(() => keepPromptDraft(DRAFT)).not.toThrow();
    expect(readPromptDraft()).toBe('');
  });
});
