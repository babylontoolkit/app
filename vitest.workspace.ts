/**
 * What `pnpm test` runs: the App Builder's own suite, plus every feature under `.agents/specs/` that brings its own
 * `vitest.config.ts` because its specs need other module copies than the App Builder's (the starters' React, for one).
 *
 * The folder sits outside this repository, so a clone without it simply runs the App Builder's suite.
 */
import { defineWorkspace } from 'vitest/config';

export default defineWorkspace(['./vite.config.ts', '../.agents/specs/*/tests/vitest.config.ts']);
