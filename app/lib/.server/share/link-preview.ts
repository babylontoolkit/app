/**
 * The title and description a pasted link shows (SPEC §4.8).
 *
 * A shared game opens as itself, so the only page a chat app or a search engine reads is the game's own
 * `index.html`. The share build writes the game card into that stored copy: the first `<title>` becomes the
 * card's title, and `description`, `og:title`, `og:description` and `og:type` go in before `</head>`. The
 * user's own project file is never touched — only the copy on the share address.
 *
 * **Every value is escaped.** The title and description come from the game's developer, and the page is public:
 * an unescaped `<script>` in a title would be stored XSS on the game's address.
 *
 * Pure: a string in, a string out.
 */
import { escapeHtml } from '~/utils/escapeHtml';

/** The game card fields a link preview shows. */
export interface LinkPreviewCard {
  title: string;
  description?: string;
}

/** The first `<title>…</title>`, whatever its attributes or case. */
const TITLE_ELEMENT = /<title\b[^>]*>[\s\S]*?<\/title\s*>/i;

/** The end of the document's head. */
const HEAD_END = /<\/head\s*>/i;

/**
 * A `<meta>` the preview writes itself. One the game already had is taken out first, so a pasted link shows each
 * value once and shows the card's.
 */
const REPLACED_META =
  /<meta\b[^>]*\b(?:name|property)\s*=\s*["']?(?:description|og:title|og:description|og:type)["'\s>][^>]*>\s*/gi;

/** What a link unfurler calls a page that is not an article or a video. */
const OPEN_GRAPH_TYPE = 'website';

/**
 * One `<meta>` line.
 *
 * @param attribute `name` for the plain description, `property` for Open Graph.
 * @param key The meta name or property.
 * @param value The text, escaped here.
 */
function metaTag(attribute: 'name' | 'property', key: string, value: string): string {
  return `<meta ${attribute}="${key}" content="${escapeHtml(value)}" />`;
}

/**
 * The meta lines for a card. A card with no description gets no description lines.
 *
 * @param card The game card.
 */
function previewTags(card: LinkPreviewCard): string[] {
  const description = card.description?.trim();
  const tags = [metaTag('property', 'og:title', card.title), metaTag('property', 'og:type', OPEN_GRAPH_TYPE)];

  if (description) {
    tags.unshift(metaTag('name', 'description', description));
    tags.push(metaTag('property', 'og:description', description));
  }

  return tags;
}

/**
 * Write the game card into a shared game's entry document.
 *
 * @param entryDocument The built `index.html`, as text.
 * @param card The game card: its title and description.
 * @returns The document with the card's title and preview tags, or the document unchanged when it has no head.
 */
export function addLinkPreview(entryDocument: string, card: LinkPreviewCard): string {
  const headEnd = HEAD_END.exec(entryDocument);

  if (!headEnd) {
    return entryDocument;
  }

  const titleElement = `<title>${escapeHtml(card.title)}</title>`;
  const head = entryDocument.slice(0, headEnd.index).replace(REPLACED_META, '');
  const headWithTitle = TITLE_ELEMENT.test(head)
    ? head.replace(TITLE_ELEMENT, () => titleElement)
    : `${head}${titleElement}\n`;
  const tags = previewTags(card).join('\n');

  return `${headWithTitle}${tags}\n${entryDocument.slice(headEnd.index)}`;
}
