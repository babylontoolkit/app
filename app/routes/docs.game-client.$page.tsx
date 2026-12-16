/**
 * `/docs/game-client/:page` — one page of the Discord Game Client's documentation (supabase-game-backend T11, D41).
 * Public: no account needed. A page the folder does not have answers 404.
 */
import { json, type LoaderFunctionArgs, type MetaFunction } from '@remix-run/cloudflare';
import { useLoaderData } from '@remix-run/react';
import { DocsMarkdown, DocsPage, findDocsPage } from '~/components/docs/DocsPage';
import { brand } from '~/config/brand';

/**
 * Finds the page the address names.
 * @param args - The route arguments.
 * @returns The page's name and title.
 * @throws A 404 response for a page that does not exist.
 */
export function loader({ params }: LoaderFunctionArgs) {
  const page = findDocsPage(params.page ?? '');

  if (!page) {
    throw new Response('Not found', { status: 404 });
  }

  return json({ name: page.name, title: page.title });
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: `${data?.title ?? 'Discord Game Client docs'} — ${brand.productName}` },
];

/**
 * The page. Its Markdown is bundled with the app, so only its name crosses the loader.
 * @returns The rendered page.
 */
export default function GameClientDocsPage() {
  const { name } = useLoaderData<typeof loader>();
  const page = findDocsPage(name);

  return <DocsPage showIndexLink>{page && <DocsMarkdown markdown={page.markdown} />}</DocsPage>;
}
