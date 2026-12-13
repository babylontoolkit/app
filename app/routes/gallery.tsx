/**
 * `/gallery` — the public showcase of shared games (SPEC §4.8).
 *
 * The zero-cost "take a peek" funnel: a grid of admin-approved games anyone can play (free to us — the
 * builds are static on the CDN) and, when the game has a public repository, remix. The loader reads the same
 * projection the API uses (approved only, public fields only), so the page and the API can never disagree about
 * what is public.
 */
import { json, type LoaderFunctionArgs, type MetaFunction } from '@remix-run/cloudflare';
import { Link, useLoaderData, useNavigation } from '@remix-run/react';
import { Header } from '~/components/header/Header';
import { CARD_FRAME, CARD_MAIN_BUTTON } from '~/components/projects/control-styles';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { brand } from '~/config/brand';
import { listGallery, type GalleryEntry } from '~/lib/.server/share/gallery';
import { classNames } from '~/utils/classNames';

const GAMES_PER_PAGE = 48;

const ALL_GAMES_PATH = '/gallery';
const REMIXABLE_GAMES_PATH = '/gallery?remix=1';

export const meta: MetaFunction = () => [
  { title: 'Gallery' },
  { name: 'description', content: `Play and remix games made with the ${brand.productName}.` },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const remixableOnly = new URL(request.url).searchParams.get('remix') === '1';
  const games = await listGallery({ limit: GAMES_PER_PAGE, remixableOnly }, context);

  return json({ games, remixableOnly });
}

export default function Gallery() {
  const { games, remixableOnly } = useLoaderData<typeof loader>();
  const isLoading = useNavigation().state === 'loading';
  const hasNoGamesAtAll = games.length === 0 && !remixableOnly;

  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1 overflow-auto">
      <BackgroundRays />
      <Header />
      <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-bolt-elements-textPrimary">Gallery</h1>
            <p className="text-bolt-elements-textSecondary mt-1">
              Games made with the {brand.productName}. Play any of them, or remix one into your own.
            </p>
          </div>
          {!hasNoGamesAtAll && <GalleryFilter remixableOnly={remixableOnly} />}
        </div>

        {games.length === 0 ? (
          <EmptyGallery remixableOnly={remixableOnly} />
        ) : (
          <ul
            className={classNames(
              'mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 transition-opacity',
              isLoading ? 'opacity-60' : '',
            )}
            aria-busy={isLoading}
          >
            {games.map((game) => (
              <li key={game.shareId} className={CARD_FRAME}>
                <GalleryCard game={game} />
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

/** Two links rather than a checkbox, so the choice lives in the address and Back undoes it. */
function GalleryFilter({ remixableOnly }: { remixableOnly: boolean }) {
  const options = [
    { label: 'All games', path: ALL_GAMES_PATH, isChosen: !remixableOnly },
    { label: 'Can be remixed', path: REMIXABLE_GAMES_PATH, isChosen: remixableOnly },
  ];

  return (
    <nav
      aria-label="Filter the gallery"
      className="flex rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-1 text-sm"
    >
      {options.map(({ label, path, isChosen }) => (
        <Link
          key={path}
          to={path}
          preventScrollReset
          aria-current={isChosen ? 'page' : undefined}
          className={classNames(
            'rounded-md px-3 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500',
            isChosen
              ? 'bg-accent-500 font-medium text-white'
              : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function EmptyGallery({ remixableOnly }: { remixableOnly: boolean }) {
  return (
    <p className="mt-16 text-center text-bolt-elements-textSecondary">
      {remixableOnly
        ? 'No game in the gallery can be remixed yet.'
        : 'No games featured yet. Be the first: build one and submit it to the gallery.'}
    </p>
  );
}

function GalleryCard({ game }: { game: GalleryEntry }) {
  const { shareId, url, title, description, canRemix } = game;

  return (
    <>
      <div className="p-4 flex-1 min-w-0">
        <h2 className="text-lg font-medium text-bolt-elements-textPrimary truncate" title={title}>
          {title}
        </h2>
        {description && <p className="text-sm text-bolt-elements-textSecondary mt-1 line-clamp-2">{description}</p>}
      </div>
      <div className="flex border-t border-bolt-elements-borderColor text-sm">
        <a href={url} target="_blank" rel="noreferrer" className={CARD_MAIN_BUTTON} aria-label={`Play ${title}`}>
          <span className="i-ph:play" aria-hidden="true" /> Play
        </a>
        {canRemix && (
          <a
            href={`/remix/${shareId}`}
            className="flex-1 py-2.5 font-medium text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-3 flex items-center justify-center gap-1.5 border-l border-bolt-elements-borderColor focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500"
            aria-label={`Remix ${title}`}
          >
            <span className="i-ph:git-fork" aria-hidden="true" /> Remix
          </a>
        )}
      </div>
    </>
  );
}
