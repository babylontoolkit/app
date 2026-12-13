/**
 * The question in front of a remix (SPEC §4.8), and the copy that follows a yes.
 *
 * Looking at this page creates nothing. Only a click on *Create my copy* does, once.
 */
import { useRef, useState } from 'react';
import { BootScreen } from '~/components/chat/BootScreen';
import { RepositoryQuestion } from '~/components/git/RepositoryQuestion';
import { goToBuilder, prepareToOpenProject } from '~/lib/local-project/open-project';
import { createRemixCopy, type RemixResult } from '~/lib/share/remix-game';
import { requestSignIn } from '~/lib/stores/auth-gate';
import { endBootPhase } from '~/lib/stores/boot-progress';
import type { RemixableGame } from '~/types/published-game';

/** Shown above the question, which stays: every problem here can be tried again. */
interface Problem {
  title: string;
  message: string;
}

const NOTHING_CREATED = 'Nothing was created.';

/** What to say after an attempt that made no copy. */
function problemOf(result: Exclude<RemixResult, { status: 'done' }>): Problem {
  switch (result.status) {
    case 'sign-in':
      return {
        title: 'Sign in to remix',
        message: 'Remixing makes your own editable copy of this game. Sign in and you will come back to this page.',
      };
    case 'verify':
      return { title: 'Verify your email first', message: result.message };
    case 'cancelled':
      return {
        title: 'Your projects folder is not open',
        message: `A copy needs a folder on this computer to live in. ${NOTHING_CREATED}`,
      };
    case 'busy':
      return {
        title: 'This copy is already being made',
        message: 'It is running in another tab. Give it a moment to finish.',
      };
    default:
      return { title: 'Your copy could not be made', message: `${result.message} ${NOTHING_CREATED}` };
  }
}

export function RemixPage({ game }: { game: RemixableGame }) {
  const [isWorking, setIsWorking] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>();

  // A ref, because a second click can arrive before React has drawn the first one's answer.
  const isRunning = useRef(false);

  const stopWith = (reason: Problem): void => {
    isRunning.current = false;
    endBootPhase();
    setProblem(reason);
    setIsWorking(false);
  };

  const createCopy = async (): Promise<void> => {
    if (isRunning.current) {
      return;
    }

    isRunning.current = true;
    setIsWorking(true);

    const result = await createRemixCopy(game);

    if (result.status !== 'done') {
      stopWith(problemOf(result));

      if (result.status === 'sign-in') {
        requestSignIn({
          reason: 'Sign in to make your own copy of this game.',
          redirectTo: `/remix/${game.shareId}`,
        });
      }

      return;
    }

    const opened = await prepareToOpenProject(result.folderName, 'latest');

    if (opened.status === 'done') {
      goToBuilder(opened.path);
      return;
    }

    stopWith({
      title: 'Your copy was made, but it could not be opened',
      message: `${opened.message} You will find it on your dashboard as "${game.title}".`,
    });
  };

  if (isWorking) {
    return <BootScreen />;
  }

  return (
    <RepositoryQuestion
      intent="remix"
      heading="Remix this game"
      projectName={game.title}
      description={game.description}
      repositoryUrl={game.repositoryUrl}
      note="You get your own copy of the files as they are in that repository now. It is free, and your changes never reach the original."
      problem={problem}
      confirmLabel="Create my copy"
      onConfirm={() => void createCopy()}
      cancel={{ href: '/gallery', label: 'Browse the gallery' }}
    />
  );
}
