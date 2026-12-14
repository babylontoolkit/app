import type { ReactNode } from 'react';

const HEADING_ID = 'run-a-game-server';

/** A setting, command or package name inside a sentence. */
function Term({ children }: { children: ReactNode }) {
  return <code className="break-words text-xs text-bolt-elements-textPrimary">{children}</code>;
}

/** Where the token goes, and where it must never go. */
export function RunServerNote() {
  return (
    <section aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} className="mb-3 text-base font-medium text-bolt-elements-textPrimary">
        How to run a server
      </h2>
      <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-bolt-elements-textSecondary">
        <li>
          Set <Term>GAME_SERVER_TOKEN</Term> in the server&apos;s environment, or in your host&apos;s secrets. Then
          start the server.
        </li>
        <li>
          <Term>@codewrx/discord-game-server</Term> needs a token from version 2.0.0 on.
        </li>
        <li>Keep the token out of your game&apos;s code and out of Git. Anyone who has it can use it.</li>
        <li>
          It is not <Term>GAME_SERVER_ADMIN_TOKEN</Term>. That one is the password of the server&apos;s admin console.
        </li>
      </ul>
    </section>
  );
}
