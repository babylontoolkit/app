/**
 * `/docs/game-client` — the list of the Discord Game Client's documentation pages (supabase-game-backend T11, D41).
 * Public: no account needed.
 */
import { json, type MetaFunction } from '@remix-run/cloudflare';
import { DOCS_BASE_PATH, DocsPage, docsSummaries, docsTitle, listedDocsPages } from '~/components/docs/DocsPage';
import { brand } from '~/config/brand';

/** What the index says while the docs step has not copied any page yet. */
export const NO_PAGES_TEXT = 'No pages yet.';

export const meta: MetaFunction = () => [
  { title: `${docsTitle()} — ${brand.productName}` },
  { name: 'description', content: 'How to use the Discord Game Client in your game.' },
];

/** The pages are bundled with the app, so the loader has nothing to read. */
export const loader = () => json({});

/**
 * The index page.
 * @returns The list of pages, or *No pages yet.*
 */
export default function GameClientDocsIndex() {
  const pages = listedDocsPages();
  const summaries = docsSummaries();

  return (
    <DocsPage>
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold text-bolt-elements-textPrimary">{docsTitle()}</h1>
        <p className="text-bolt-elements-textSecondary">
          The Discord Game Client (<code>@codewrx/discord-game-client</code>) connects your game to its Game Backend.
        </p>
      </header>
      {pages.length === 0 ? (
        <p className="text-bolt-elements-textSecondary">{NO_PAGES_TEXT}</p>
      ) : (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3" aria-label="Pages">
          {pages.map((page) => (
            <li key={page.name}>
              <a
                href={`${DOCS_BASE_PATH}/${page.name}`}
                className="flex h-full items-start justify-between gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3 text-bolt-elements-textPrimary transition-colors hover:bg-bolt-elements-background-depth-3"
              >
                <span className="flex flex-col gap-1">
                  <span className="font-medium">{page.title}</span>
                  {summaries.has(page.name) && (
                    <span className="text-sm text-bolt-elements-textSecondary">{summaries.get(page.name)}</span>
                  )}
                </span>
                <span className="i-ph:arrow-right mt-1 shrink-0 text-bolt-elements-textSecondary" aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </DocsPage>
  );
}
