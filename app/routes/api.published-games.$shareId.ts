/**
 * One published game, for its owner (SPEC §4.8).
 *
 *   PATCH  /api/published-games/:shareId  { title?, description?, repositoryUrl?, submitToGallery? } → { game }
 *   DELETE /api/published-games/:shareId                                                            → { ok: true }
 *
 * `PATCH` changes the card and never needs a new build. An absent field is kept; `repositoryUrl: null` (or an
 * empty one) removes the address. A refused address changes nothing at all, whatever else the request holds.
 *
 * `DELETE` takes the game offline for good: its files and its record go, and the link is not given out again.
 *
 * Somebody else's game is a 404, exactly like one that does not exist.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { keepAlive } from '~/lib/.server/runtime/keep-alive';
import {
  checkCardRepository,
  gameErrorResponse,
  InvalidCardError,
  readCard,
  requireOwnedGame,
  toGameCard,
} from '~/lib/.server/share/game-routes';
import { GameRemovedError, takeGameOffline, updateGameCard } from '~/lib/.server/share/publish';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import type { PublishedGame } from '~/types/published-game';

export async function action({ request, params, context }: ActionFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const game = await requireOwnedGame(user, params.shareId ?? '', context);

    if (request.method === 'DELETE') {
      await keepAlive(context, takeGameOffline(game.shareId, context), 'take a game offline');

      return json({ ok: true });
    }

    if (request.method !== 'PATCH') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const body = await request.json<Record<string, unknown> | null>().catch(() => null);
    const updated = await editCard(game, body, context);

    return json({ game: toGameCard(updated, context) });
  } catch (error) {
    return gameErrorResponse(error);
  }
}

async function editCard(
  game: PublishedGame,
  body: Record<string, unknown> | null,
  context: unknown,
): Promise<PublishedGame> {
  // Before the repository check, which is slow and counts against the caller's limit.
  if (game.removedAt) {
    throw new GameRemovedError();
  }

  const card = readCard(body ?? {});

  if (card.title === '') {
    throw new InvalidCardError('Give your game a title.');
  }

  return updateGameCard(game, await checkCardRepository({ card, userId: game.userId, game }, context), context);
}
