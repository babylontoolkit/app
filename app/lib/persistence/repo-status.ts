/**
 * Where the project on screen is linked, and where that branch is now (SPEC §4.5.4b, §4.13a).
 *
 * A module of its own, with nothing but `nanostores` and a type in it, because both ends of an import cycle
 * read it: `useChatHistory.ts` sets it and `apply-branch-tree.ts` moves it.
 */
import { atom } from 'nanostores';
import type { RepoStatus } from './projects';

/** The project's repo link, as of the last time we looked. `undefined` = not loaded yet. */
export const repoStatus = atom<RepoStatus | undefined>(undefined);
