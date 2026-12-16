/**
 * The public Discord Game Client documentation (supabase-game-backend T11, D41): the layout of its pages and the
 * pages themselves.
 *
 * The pages are the App Builder copy that `npm run docs:sync` writes from `Runtime/CLI/docs` into
 * `app/content/game-client/*.md` (never edited here). They are bundled at build time, so a page needs no account
 * and no request of its own; a link in a page points at `/docs/game-client/<page>`.
 */
import type { ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { rehypePlugins, remarkPlugins } from '~/utils/markdown';

/** The folder's index page: its title names the documentation, its link order orders the list. */
export const INDEX_PAGE_NAME = 'index';

/** The documentation's title when the folder has no index page. */
const DEFAULT_DOCS_TITLE = 'Discord Game Client docs';

/** Where a page's address starts. */
export const DOCS_BASE_PATH = '/docs/game-client';

/** One page of the documentation. */
export interface DocsPageEntry {
  /** The file name without `.md`, which is also the page's address: `/docs/game-client/<name>`. */
  name: string;

  /** The page's first `# ` heading, or its name when it has none. */
  title: string;

  /** The page's Markdown. */
  markdown: string;
}

/** The synced Markdown files, by their path relative to this module. Empty until the docs step has run. */
const PAGE_FILES = import.meta.glob<string>('../../content/game-client/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** A page's first-level heading. */
const TITLE_PATTERN = /^# (.+)$/m;

/** A link to another page of the documentation, inside Markdown. */
const PAGE_LINK_PATTERN = /\]\(\/docs\/game-client\/([\w-]+)\)/g;

/** A line of the index page's list: `- [Title](/docs/game-client/<name>) — what the page covers.` */
const INDEX_LINE_PATTERN = /^- \[[^\]]+\]\(\/docs\/game-client\/([\w-]+)\) — (.+)$/gm;

/**
 * The page name of a file path.
 * @param filePath - E.g. `../../content/game-client/start-here.md`.
 * @returns E.g. `start-here`.
 */
function pageNameOf(filePath: string): string {
  return (filePath.split('/').pop() ?? filePath).replace(/\.md$/, '');
}

/**
 * Builds the page list from the synced files.
 * @param files - Markdown by file path.
 * @returns Every page, unordered.
 */
export function readDocsPages(files: Record<string, string> = PAGE_FILES): DocsPageEntry[] {
  return Object.entries(files).map(([filePath, markdown]) => {
    const name = pageNameOf(filePath);

    return { name, title: TITLE_PATTERN.exec(markdown)?.[1]?.trim() ?? name, markdown };
  });
}

/**
 * The pages the index lists: every page but the index itself, in the order the index page links them, then the
 * rest by name.
 * @param pages - Every page.
 * @returns The listed pages.
 */
export function listedDocsPages(pages: DocsPageEntry[] = readDocsPages()): DocsPageEntry[] {
  const indexMarkdown = pages.find((page) => page.name === INDEX_PAGE_NAME)?.markdown ?? '';
  const linkedOrder = [...indexMarkdown.matchAll(PAGE_LINK_PATTERN)].map((match) => match[1]);
  const rank = (name: string): number => {
    const position = linkedOrder.indexOf(name);
    return position === -1 ? linkedOrder.length : position;
  };

  return pages
    .filter((page) => page.name !== INDEX_PAGE_NAME)
    .sort((first, second) => rank(first.name) - rank(second.name) || first.name.localeCompare(second.name));
}

/**
 * What each page covers, as the index page's list says it, starting with a capital letter.
 * @param pages - Every page.
 * @returns The one-line summary of each listed page, by page name.
 */
export function docsSummaries(pages: DocsPageEntry[] = readDocsPages()): Map<string, string> {
  const indexMarkdown = pages.find((page) => page.name === INDEX_PAGE_NAME)?.markdown ?? '';

  const asSentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

  return new Map(
    [...indexMarkdown.matchAll(INDEX_LINE_PATTERN)].map((match) => [match[1], asSentence(match[2].trim())]),
  );
}

/**
 * The documentation's own title: the index page's heading.
 * @param pages - Every page.
 * @returns The title.
 */
export function docsTitle(pages: DocsPageEntry[] = readDocsPages()): string {
  return pages.find((page) => page.name === INDEX_PAGE_NAME)?.title ?? DEFAULT_DOCS_TITLE;
}

/**
 * One page by its name.
 * @param name - The page's address part.
 * @param pages - Every page.
 * @returns The page, or `undefined` for a name the folder does not have.
 */
export function findDocsPage(name: string, pages: DocsPageEntry[] = readDocsPages()): DocsPageEntry | undefined {
  return pages.find((page) => page.name === name);
}

/** What the layout receives. */
export interface DocsPageProps {
  /** A link back to the index above the article, for a single page. */
  showIndexLink?: boolean;
  children: ReactNode;
}

/**
 * The layout of every documentation page: the header, the background and one readable column (the layout of
 * `help.saving-projects.tsx`).
 * @param props - The article and whether to link back to the index.
 * @returns The page.
 */
export function DocsPage({ showIndexLink = false, children }: DocsPageProps) {
  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <div className="flex-1 overflow-y-auto">
        <article className="max-w-3xl mx-auto px-6 py-10 flex flex-col gap-6">
          {showIndexLink && (
            <a
              href={DOCS_BASE_PATH}
              className="inline-flex items-center gap-1.5 self-start text-sm text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
            >
              <span className="i-ph:arrow-left" aria-hidden="true" />
              All Discord Game Client docs
            </a>
          )}
          {children}
        </article>
      </div>
    </div>
  );
}

/** How each Markdown element of a page is drawn, in the App Builder's colours. */
const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => <h1 className="text-2xl font-bold text-bolt-elements-textPrimary">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-4 text-lg font-semibold text-bolt-elements-textPrimary">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-2 text-base font-semibold text-bolt-elements-textPrimary">{children}</h3>,
  p: ({ children }) => <p className="leading-relaxed text-bolt-elements-textSecondary">{children}</p>,
  a: ({ href, children }) => (
    <a href={href} className="text-bolt-elements-item-contentAccent underline underline-offset-2">
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-6 flex flex-col gap-1 text-bolt-elements-textSecondary">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-6 flex flex-col gap-1 text-bolt-elements-textSecondary">{children}</ol>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3 text-sm leading-relaxed text-bolt-elements-textPrimary">
      {children}
    </pre>
  ),
  code: ({ className, children }) => (
    <code
      className={
        className ??
        'rounded bg-bolt-elements-background-depth-3 px-1 py-0.5 text-[0.9em] text-bolt-elements-textPrimary'
      }
    >
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm text-bolt-elements-textSecondary">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-bolt-elements-borderColor px-2 py-1.5 text-left font-semibold text-bolt-elements-textPrimary">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-b border-bolt-elements-borderColor px-2 py-1.5 align-top">{children}</td>,
};

/**
 * One page's Markdown, drawn with plain Markdown only (no raw HTML).
 * @param props - The page's Markdown.
 * @returns The rendered page.
 */
export function DocsMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="flex flex-col gap-4">
      <ReactMarkdown
        components={MARKDOWN_COMPONENTS}
        remarkPlugins={remarkPlugins(false)}
        rehypePlugins={rehypePlugins(false)}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
