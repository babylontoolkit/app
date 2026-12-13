/**
 * The user's own words in a render (local-project-creator T7) — where they are stored, and how they leave.
 *
 * A render's prompt is the user's content, so the server holds it only while the render can still go wrong:
 * once the browser has confirmed the file is saved on the user's side, `clearUserWords` takes the words out
 * of the task record and leaves the billing facts (id, price, state, kind, timestamps).
 *
 * Two copies cannot be cleared later, because the ledger is append-only and a `generations` row is history:
 * the ledger note and the stored error text. Those are written without the words in the first place —
 * `pricedOptions` for the note, `withoutUserWords` for anything a provider answered.
 *
 * Pure: no storage, no clock.
 */
import type { MediaTaskRecord } from './store';

type RenderOptions = Record<string, string | number | boolean>;

/** Options a user writes rather than picks, in both the panel's and the gateways' spelling. */
const WRITTEN_OPTIONS: ReadonlySet<string> = new Set([
  'lyrics',
  'title',
  'style',
  'negativeTags',
  'negative_tags',
  'speechStyle',
  'speech_style',
]);

/** A picked value (`16:9`, `2K`, `sonic-3.5`): one short token. Anything else may be a sentence. */
const PICKED_VALUE = /^[\w.:%#+-]{0,32}$/;

/** What replaces the user's words in a stored error. */
const WORDS_REMOVED = '[your text]';

/** Enough of a text to recognise it when a provider quotes only its beginning. */
const RECOGNISABLE_CHARS = 24;

/** Shorter texts than this are not looked for: they match inside ordinary words. */
const SHORTEST_SEARCHED_TEXT = 4;

/** The length `deriveDestPath` cuts a prompt to when it names the file after it. */
const FILE_NAME_SLUG_CHARS = 40;

/** The text a render was asked for with: its prompt and any option the user wrote. */
export interface RenderWords {
  prompt: string;
  options: RenderOptions;
}

/** Turns a text into the lowercase, dash-separated form a generated file name uses. */
export function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, FILE_NAME_SLUG_CHARS);
}

/** The options that were picked from a list — what the price was looked up with — without the written ones. */
export function pricedOptions(options: RenderOptions): RenderOptions {
  return Object.fromEntries(
    Object.entries(options).filter(
      ([key, value]) => !WRITTEN_OPTIONS.has(key) && (typeof value !== 'string' || PICKED_VALUE.test(value)),
    ),
  );
}

/** Every text to look for, also as it appears inside a JSON body, longest first. */
function writtenTexts(words: RenderWords): string[] {
  const picked = pricedOptions(words.options);
  const written = Object.entries(words.options)
    .filter(([key, value]) => typeof value === 'string' && !(key in picked))
    .map(([, value]) => String(value));

  const texts = [words.prompt, ...written].map((text) => text.trim());
  const asJson = texts.map((text) => JSON.stringify(text).slice(1, -1));

  return [...new Set([...texts, ...asJson])]
    .filter((text) => text.length >= SHORTEST_SEARCHED_TEXT)
    .sort((a, b) => b.length - a.length);
}

/** How many characters `message` (from `start`) and `text` have in common. */
function sharedLength(message: string, start: number, text: string): number {
  let length = 0;

  while (length < text.length && message[start + length] === text[length]) {
    length++;
  }

  return length;
}

/** Removes one text from a message, including a copy the provider cut short. */
function withoutText(message: string, text: string): string {
  const beginning = text.slice(0, RECOGNISABLE_CHARS);
  let result = message;
  let start = result.indexOf(beginning);

  while (start !== -1) {
    const length = sharedLength(result, start, text);

    result = result.slice(0, start) + WORDS_REMOVED + result.slice(start + length);
    start = result.indexOf(beginning, start + WORDS_REMOVED.length);
  }

  return result;
}

/**
 * A provider's message without the user's words in it, for anything stored longer than the render itself.
 * @param message - What the provider (or our own error) said.
 * @param words - The render's prompt and options.
 * @returns The same message with each quoted text replaced.
 */
export function withoutUserWords(message: string, words: RenderWords): string {
  return writtenTexts(words).reduce(withoutText, message);
}

/** Was this path or URL named after the prompt? A name the AI or the user chose is not the prompt. */
function repeatsPrompt(address: string, prompt: string): boolean {
  const slug = slugOf(prompt);

  /* A slug holds only letters, digits and dashes, so it needs no escaping. */
  return slug !== '' && new RegExp(`/${slug}(?![a-z0-9])`).test(address.toLowerCase());
}

/** The same folder and file type, named after the task instead of after the prompt. */
function neutralDestPath(record: MediaTaskRecord): string {
  const folder = record.destPath.slice(0, record.destPath.lastIndexOf('/') + 1);
  const extension = record.destPath.slice(record.destPath.lastIndexOf('.'));

  return `${folder}${record.kind}-${record.id}${extension}`;
}

/** Does the record still hold any of the user's words? */
export function holdsUserWords(record: MediaTaskRecord): boolean {
  return record.prompt !== '';
}

/**
 * A task record without the user's words. Ids, price, state, kind, provider and timestamps are untouched, and
 * so is a result URL that does not quote the prompt: it is the only way to fetch a paid render again.
 * Clearing a cleared record returns it unchanged.
 */
export function clearUserWords(record: MediaTaskRecord): MediaTaskRecord {
  if (!holdsUserWords(record)) {
    return record;
  }

  const cleared: MediaTaskRecord = { ...record, prompt: '', options: pricedOptions(record.options) };

  delete cleared.error;

  if (repeatsPrompt(record.destPath, record.prompt)) {
    cleared.destPath = neutralDestPath(record);
  }

  for (const address of ['resultUrl', 'renderUrl'] as const) {
    if (record[address] && repeatsPrompt(record[address], record.prompt)) {
      delete cleared[address];
    }
  }

  return cleared;
}
