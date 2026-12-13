/**
 * `/remix/:shareId` — make my own copy of a shared game (SPEC §4.8).
 *
 * The badge on a shared game and *Remix* in the gallery both open this page. Loading it reads the game's public
 * record and nothing else; `RemixPage` asks, and only its button creates something.
 */
import { json, type LoaderFunctionArgs, type MetaFunction } from '@remix-run/cloudflare';
import { useLoaderData } from '@remix-run/react';
import { Header } from '~/components/header/Header';
import { SECONDARY_BUTTON } from '~/components/projects/control-styles';
import { RemixPage } from '~/components/share/RemixPage';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { findRemixableGame, toRemixableGame } from '~/lib/.server/share/remix-source';

const NOT_FOUND = 404;

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data?.status === 'ready' ? `Remix ${data.game.title}` : 'Remix a game' },
];

export async function loader({ params, context }: LoaderFunctionArgs) {
  const lookup = await findRemixableGame(params.shareId ?? '', context);

  if (lookup.status === 'ready') {
    return json({ status: lookup.status, game: toRemixableGame(lookup.game) });
  }

  return json(lookup, { status: lookup.reason === 'no-repository' ? 200 : NOT_FOUND });
}

export default function RemixRoute() {
  const data = useLoaderData<typeof loader>();

  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <main className="flex-1 flex items-center justify-center overflow-auto px-6 py-10">
        {data.status === 'ready' ? (
          <RemixPage key={data.game.shareId} game={data.game} />
        ) : (
          <div className="text-center max-w-md">
            <h1 className="text-xl font-semibold text-bolt-elements-textPrimary">This game cannot be remixed</h1>
            <p className="mt-2 text-bolt-elements-textSecondary">{data.message}</p>
            <a href="/gallery" className={`mt-5 ${SECONDARY_BUTTON}`}>
              Browse the gallery
            </a>
          </div>
        )}
      </main>
    </div>
  );
}
