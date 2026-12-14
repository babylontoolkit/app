/**
 * Settings › Game Servers: create, see and revoke the tokens that game servers run with (SPEC §4.19).
 *
 * A new token lives in this component's state and nowhere else: never in storage, a store, a URL, a log or a
 * toast. Leaving the section forgets it. Someone without a plan still sees and revokes the tokens they have.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { ConfirmGameDialog } from '~/components/projects/ConfirmGameDialog';
import { Notice } from '~/components/share/ShareNotices';
import { Button } from '~/components/ui/Button';
import type {
  CreateGameServerTokenResponse,
  GameServerTokenListResponse,
  GameServerTokenSummary,
} from '~/types/game-server-tokens';
import { CreateTokenForm } from './CreateTokenForm';
import { describeTokenProblem, fetchGameServerTokens, revokeGameServerToken } from './game-server-tokens-client';
import { NewTokenCard } from './NewTokenCard';
import { PlansLink } from './PlansLink';
import { RunServerNote } from './RunServerNote';
import { TOKEN_LIST_HEADING_ID, TokenList } from './TokenList';

interface GameServersTabProps {
  /** Closes Settings and opens the plans panel in the header. */
  onViewPlans: () => void;
}

export default function GameServersTab({ onViewPlans }: GameServersTabProps) {
  const [account, setAccount] = useState<GameServerTokenListResponse>();
  const [loadProblem, setLoadProblem] = useState<string>();
  const [isLoading, setIsLoading] = useState(true);
  const [newToken, setNewToken] = useState<CreateGameServerTokenResponse>();
  const [tokenToRevoke, setTokenToRevoke] = useState<GameServerTokenSummary>();

  const load = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setLoadProblem(undefined);

    try {
      setAccount(await fetchGameServerTokens());
    } catch (error) {
      setLoadProblem(describeTokenProblem(error));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => void load(), [load]);

  const changeTokens = (change: (tokens: GameServerTokenSummary[]) => GameServerTokenSummary[]): void => {
    setAccount((current) => current && { ...current, tokens: change(current.tokens) });
  };

  const showCreated = (answer: CreateGameServerTokenResponse): void => {
    setNewToken(answer);
    changeTokens((tokens) => [...tokens, answer.created]);
  };

  const revoke = async ({ id, name }: GameServerTokenSummary): Promise<void> => {
    await revokeGameServerToken(id);
    setTokenToRevoke(undefined);
    setNewToken((current) => (current?.created.id === id ? undefined : current));
    changeTokens((tokens) => tokens.filter((token) => token.id !== id));
    toast.success(`“${name}” was revoked.`);
  };

  const retryButton = (
    <Button type="button" size="sm" variant="outline" disabled={isLoading} onClick={() => void load()}>
      {isLoading ? 'Checking…' : 'Try again'}
    </Button>
  );

  /** What stands at the top: the form, or why there is none. */
  const renderCreateArea = ({ access, limit, tokens }: GameServerTokenListResponse): ReactNode => {
    if (access === 'unavailable') {
      return (
        <Notice tone="warning" title="Your plan could not be checked">
          <span>Something did not answer just now. Your tokens have not changed. Please try again in a moment.</span>
          {retryButton}
        </Notice>
      );
    }

    if (access === 'not_subscribed') {
      return (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-4">
          <p className="text-sm text-bolt-elements-textPrimary">You need an active monthly plan to run game servers.</p>
          <PlansLink onViewPlans={onViewPlans} />
          <p className="text-xs text-bolt-elements-textSecondary">
            Just subscribed? A new plan can take a minute to show.
          </p>
        </div>
      );
    }

    return (
      <CreateTokenForm
        limit={limit}
        isLimitReached={tokens.length >= limit}
        onCreated={showCreated}
        onViewPlans={onViewPlans}
      />
    );
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <p className="text-sm text-bolt-elements-textSecondary">
        Run your own multiplayer server for your games. Each server needs a token from here to start.
      </p>
      {loadProblem && (
        <Notice tone="error" title="Your tokens could not be loaded">
          <span>{loadProblem}</span>
          {retryButton}
        </Notice>
      )}
      {!account && isLoading && (
        <p role="status" className="text-sm text-bolt-elements-textSecondary">
          Loading your tokens…
        </p>
      )}
      {account && (
        <>
          {renderCreateArea(account)}
          {newToken && <NewTokenCard key={newToken.created.id} token={newToken.token} name={newToken.created.name} />}
          <TokenList tokens={account.tokens} onRevoke={setTokenToRevoke} />
        </>
      )}
      <RunServerNote />
      {tokenToRevoke && (
        <ConfirmGameDialog
          title={`Revoke “${tokenToRevoke.name}”?`}
          confirmLabel="Revoke token"
          busyLabel="Revoking…"
          failureTitle="The token was not revoked"
          listHeadingId={TOKEN_LIST_HEADING_ID}
          onConfirm={() => revoke(tokenToRevoke)}
          onClose={() => setTokenToRevoke(undefined)}
        >
          Servers that use this token stop taking new players. They shut down within about an hour, after their matches
          finish. This cannot be undone.
        </ConfirmGameDialog>
      )}
    </div>
  );
}
