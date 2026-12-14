import { useState, type FormEvent } from 'react';
import { Notice } from '~/components/share/ShareNotices';
import { Button } from '~/components/ui/Button';
import { MAX_GAME_SERVER_TOKEN_NAME_LENGTH, type CreateGameServerTokenResponse } from '~/types/game-server-tokens';
import { PRIMARY_BUTTON_COLORS } from './button-colors';
import { createGameServerToken, describeTokenProblem, GameServerTokenRequestError } from './game-server-tokens-client';
import { PlansLink } from './PlansLink';

const NAME_FIELD_ID = 'game-server-token-name';
const NAME_HINT_ID = 'game-server-token-name-hint';

interface CreateTokenFormProps {
  /** The most tokens the account may hold. */
  limit: number;

  /** Whether the account already holds that many. */
  isLimitReached: boolean;
  onCreated: (answer: CreateGameServerTokenResponse) => void;
  onViewPlans: () => void;
}

/** Names and creates a token. A refusal keeps the typed name. */
export function CreateTokenForm({ limit, isLimitReached, onCreated, onViewPlans }: CreateTokenFormProps) {
  const [name, setName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [problem, setProblem] = useState<unknown>();

  const create = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setProblem(undefined);
    setIsCreating(true);

    try {
      onCreated(await createGameServerToken(name.trim()));
      setName('');
    } catch (error) {
      setProblem(error);
    } finally {
      setIsCreating(false);
    }
  };

  const needsSubscription = problem instanceof GameServerTokenRequestError && problem.needsSubscription;

  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => void create(event)}>
      <label htmlFor={NAME_FIELD_ID} className="text-sm text-bolt-elements-textSecondary">
        Token name
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={NAME_FIELD_ID}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={MAX_GAME_SERVER_TOKEN_NAME_LENGTH}
          placeholder="For example: My live server"
          autoComplete="off"
          aria-describedby={NAME_HINT_ID}
          className="h-9 min-w-48 flex-1 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 text-sm text-bolt-elements-textPrimary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        />
        <Button
          type="submit"
          variant={null}
          className={PRIMARY_BUTTON_COLORS}
          disabled={isCreating || isLimitReached || name.trim() === ''}
        >
          {isCreating ? 'Creating…' : 'Create token'}
        </Button>
      </div>
      <p id={NAME_HINT_ID} className="text-xs text-bolt-elements-textSecondary">
        {isLimitReached
          ? `You have ${limit} tokens, which is the most you can have. Revoke one to create another.`
          : 'Name it after the server that will use it. One token can run several servers.'}
      </p>
      {problem !== undefined && (
        <Notice tone="error" title="The token was not created">
          <span>{describeTokenProblem(problem)}</span>
          {needsSubscription && (
            <>
              <span>If you just subscribed, a new plan can take a minute to show.</span>
              <PlansLink onViewPlans={onViewPlans} />
            </>
          )}
        </Notice>
      )}
    </form>
  );
}
