/**
 * `/gallery` — the public showcase of shared games (SPEC §4.8), and a signed-in developer's own games.
 *
 * The zero-cost "take a peek" funnel: a grid of admin-approved games anyone can play (free to us — the
 * builds are static on the CDN) and, when the game has a public repository, remix. The loader reads the same
 * projection the API uses (approved only, public fields only), so the page and the API can never disagree about
 * what is public.
 *
 * Above the public grid a signed-in developer sees **Your games**: every game of theirs that is online, Private
 * ones included, each with its state (D15). It is read for the caller only (`listOwnGames`), so nobody else ever
 * sees a private game listed. A visitor who is signed out, or who has no games, sees no section.
 *
 * Each public card has a small **Report** link to `/report/<shareId>`: a shared game opens as itself, with
 * nothing of ours drawn on it, so the Gallery is where anyone reports one, with or without an account.
 */
import { json, type LoaderFunctionArgs, type MetaFunction } from '@remix-run/cloudflare';
import { Link, useLoaderData, useNavigation } from '@remix-run/react';
import { Header } from '~/components/header/Header';
import { CARD_FRAME, CARD_MAIN_BUTTON } from '~/components/projects/control-styles';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { brand } from '~/config/brand';
import { listGallery, listOwnGames, type GalleryEntry, type OwnGalleryEntry } from '~/lib/.server/share/gallery';
import { getUser } from '~/lib/.server/supabase/auth';
import { GALLERY_STATE_LABELS } from '~/lib/share/published-games-client';
import type { GalleryStatus } from '~/types/published-game';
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
  const user = await getUser(request, context);
  const [games, ownGames] = await Promise.all([
    listGallery({ limit: GAMES_PER_PAGE, remixableOnly }, context),
    user ? listOwnGames(user.id, context) : Promise.resolve<OwnGalleryEntry[]>([]),
  ]);

  return json({ games, ownGames, remixableOnly });
}

export default function Gallery() {
  const { games, ownGames, remixableOnly } = useLoaderData<typeof loader>();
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

        <YourGames games={ownGames} />
        {ownGames.length > 0 && (
          <h2 className="mt-10 text-lg font-semibold text-bolt-elements-textPrimary">The public Gallery</h2>
        )}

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
      {remixableOnly ? 'No game in the gallery can be remixed yet.' : 'No games here yet. Build one and share it.'}
    </p>
  );
}

/** The heading id of *Your games*, which labels the section. */
const YOUR_GAMES_HEADING_ID = 'your-games';

/** The colour of each state's chip on *Your games*. */
const STATE_CHIP_TONES: Record<GalleryStatus, string> = {
  none: 'bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary',
  pending: 'bg-yellow-500/10 text-yellow-700 dark:text-yellow-400',
  approved: 'bg-green-500/10 text-green-700 dark:text-green-400',
  rejected: 'bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary',
};

/**
 * *Your games*: the signed-in developer's own games that are online, Private ones included, newest first.
 * Renders nothing when there are none.
 */
function YourGames({ games }: { games: OwnGalleryEntry[] }) {
  if (games.length === 0) {
    return null;
  }

  return (
    <section className="mt-8" aria-labelledby={YOUR_GAMES_HEADING_ID}>
      <h2 id={YOUR_GAMES_HEADING_ID} className="text-lg font-semibold text-bolt-elements-textPrimary">
        Your games
      </h2>
      <p className="mt-1 text-sm text-bolt-elements-textSecondary">
        Only you see this list. A private game is not in the public Gallery, and anyone with its link can still play it.
      </p>
      <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {games.map((game) => (
          <li key={game.shareId} className={CARD_FRAME}>
            <GalleryCard game={game} state={game.galleryStatus} />
          </li>
        ))}
      </ul>
    </section>
  );
}

interface GalleryCardProps {
  game: GalleryEntry;

  /** Shown on *Your games* only: where the game stands in our Gallery. */
  state?: GalleryStatus;
}

/** Where anyone reports a shared game, signed in or not. */
function reportPath(shareId: string): string {
  return `/report/${encodeURIComponent(shareId)}`;
}

/**
 * One game: its title and description, Play, and Remix when it has a public repository. A public card has a
 * small Report link; a card on *Your games* does not, because it is the reader's own game.
 */
function GalleryCard({ game, state }: GalleryCardProps) {
  const { shareId, url, title, description, canRemix } = game;

  return (
    <>
      <div className="p-4 flex-1 min-w-0">
        <h2 className="text-lg font-medium text-bolt-elements-textPrimary truncate" title={title}>
          {title}
        </h2>
        {description && <p className="text-sm text-bolt-elements-textSecondary mt-1 line-clamp-2">{description}</p>}
        {state && (
          <p className="mt-2 flex text-xs">
            <span
              className={classNames(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium',
                STATE_CHIP_TONES[state],
              )}
            >
              {state === 'none' && <span className="i-ph:lock-simple" aria-hidden="true" />}
              {GALLERY_STATE_LABELS[state]}
            </span>
          </p>
        )}
        {!state && (
          <p className="mt-2 text-xs">
            <Link
              to={reportPath(shareId)}
              className="text-bolt-elements-textTertiary hover:text-bolt-elements-textSecondary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 rounded"
              aria-label={`Report ${title}`}
            >
              Report
            </Link>
          </p>
        )}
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
