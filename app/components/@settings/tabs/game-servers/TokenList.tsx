import { Button } from '~/components/ui/Button';
import type { GameServerTokenSummary } from '~/types/game-server-tokens';
import { DANGER_BUTTON_COLORS } from './button-colors';

/** The list's heading. It takes the keyboard when the row that had it is gone. */
export const TOKEN_LIST_HEADING_ID = 'game-server-token-list';

/** When a game server last used the token, and which version it was. */
function describeLastUse({ lastUsedAt, lastServerVersion }: GameServerTokenSummary): string {
  if (!lastUsedAt) {
    return 'Never used';
  }

  const lastUse = `Last used ${new Date(lastUsedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;

  return lastServerVersion ? `${lastUse} by server ${lastServerVersion}` : lastUse;
}

interface TokenListProps {
  tokens: GameServerTokenSummary[];

  /** Asks before anything is revoked. */
  onRevoke: (token: GameServerTokenSummary) => void;
}

/** The account's active tokens. A token itself is never listed, only its last four characters. */
export function TokenList({ tokens, onRevoke }: TokenListProps) {
  return (
    <section aria-labelledby={TOKEN_LIST_HEADING_ID}>
      <h2
        id={TOKEN_LIST_HEADING_ID}
        tabIndex={-1}
        className="mb-3 text-base font-medium text-bolt-elements-textPrimary focus:outline-none"
      >
        Your tokens
      </h2>
      {tokens.length === 0 ? (
        <p className="text-sm text-bolt-elements-textSecondary">You have no tokens yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex flex-wrap items-center gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3"
            >
              <div className="min-w-48 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="min-w-0 break-words text-sm font-medium text-bolt-elements-textPrimary">
                    {token.name}
                  </span>
                  <span className="font-mono text-xs text-bolt-elements-textSecondary">ends in {token.lastFour}</span>
                </div>
                <div className="mt-1 text-xs text-bolt-elements-textSecondary">
                  Created {new Date(token.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })} ·{' '}
                  {describeLastUse(token)}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={null}
                className={DANGER_BUTTON_COLORS}
                aria-label={`Revoke ${token.name}`}
                onClick={() => onRevoke(token)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
