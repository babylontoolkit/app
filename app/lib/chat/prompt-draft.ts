/**
 * The message being typed, kept so that a reload does not lose it.
 *
 * 🔴 **On this computer only.** It used to be a cookie, and a cookie travels to the server with every request,
 * so words the user had not sent left the computer anyway. The old cookie is read once and then deleted.
 */
import Cookies from 'js-cookie';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('prompt-draft');

/** Where the draft is kept, and the name of the cookie it was in before. */
export const PROMPT_DRAFT_KEY = 'cachedPrompt';

/** A browser may refuse storage altogether. A draft is never worth an error on the chat box. */
function withStorage<T>(use: (storage: Storage) => T): T | undefined {
  try {
    return use(window.localStorage);
  } catch (error) {
    logger.warn('The draft message could not be kept in this browser', error);

    return undefined;
  }
}

/** Keep what is in the chat box. An empty box keeps nothing. */
export function keepPromptDraft(text: string): void {
  const draft = text.trim();

  withStorage((storage) => (draft ? storage.setItem(PROMPT_DRAFT_KEY, draft) : storage.removeItem(PROMPT_DRAFT_KEY)));
}

export function forgetPromptDraft(): void {
  withStorage((storage) => storage.removeItem(PROMPT_DRAFT_KEY));
  Cookies.remove(PROMPT_DRAFT_KEY);
}

/** The text to start the chat box with, or an empty string. */
export function readPromptDraft(): string {
  const oldDraft = Cookies.get(PROMPT_DRAFT_KEY);

  if (oldDraft !== undefined) {
    Cookies.remove(PROMPT_DRAFT_KEY);
    keepPromptDraft(oldDraft);
  }

  return withStorage((storage) => storage.getItem(PROMPT_DRAFT_KEY)) ?? oldDraft ?? '';
}
