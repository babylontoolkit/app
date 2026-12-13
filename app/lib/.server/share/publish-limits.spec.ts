/**
 * How the publish caps relate to each other (SPEC §5, §4.8).
 *
 * Each cap refuses correctly on its own; what can go wrong is the RELATIONSHIP between them. A publish carries
 * the build and nothing else, so the body cap follows the build cap alone: a body cap below it would refuse a
 * build that is allowed, naming a limit the operator never touched.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUILD_MAX_MB, maxBuildBytes, maxPublishBodyBytes } from './publish';

/*
 * ⚠️ `env()` falls back to `process.env`, and vitest loads `.env.local` — so a developer who has set any
 * of these locally would otherwise be testing their own machine's configuration rather than the
 * defaults. Same trap as `oauth.spec.ts`. Every default assertion stubs the variable away first.
 */
function withNoOverrides() {
  vi.stubEnv('BUILD_MAX_MB', undefined as unknown as string);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the body cap follows the build cap', () => {
  it('clears a build at the limit once it is base64 text', () => {
    withNoOverrides();
    expect(maxPublishBodyBytes()).toBeGreaterThan((maxBuildBytes() * 4) / 3);
  });

  it('rises with BUILD_MAX_MB, the one number an operator sets', () => {
    withNoOverrides();

    const before = maxPublishBodyBytes();

    vi.stubEnv('BUILD_MAX_MB', String(DEFAULT_BUILD_MAX_MB * 4));
    expect(maxPublishBodyBytes()).toBeGreaterThan(before * 3.9);
  });
});
