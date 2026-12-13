import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appUrlForRequest, configuredAppUrl } from './platform-urls';

const contextWith = (env: Record<string, string>) => ({ cloudflare: { env } });

beforeEach(() => {
  // `.env.local` reaches `process.env` under vitest, and `env()` falls back to it.
  vi.stubEnv('APP_URL', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the app address', () => {
  it('defaults in production only', () => {
    expect(configuredAppUrl(contextWith({ NODE_ENV: 'production' }))).toBe('https://codewrx.ai');
    expect(configuredAppUrl(contextWith({ NODE_ENV: 'development' }))).toBeUndefined();
  });

  it('APP_URL wins, without its trailing slash', () => {
    const context = contextWith({ NODE_ENV: 'production', APP_URL: ' https://staging.codewrx.ai/ ' });
    expect(configuredAppUrl(context)).toBe('https://staging.codewrx.ai');
  });

  it('return links use the default in production, whatever host the proxy passed on', () => {
    const request = new Request('http://internal-container/api/checkout');
    expect(appUrlForRequest(request, contextWith({ NODE_ENV: 'production' }))).toBe('https://codewrx.ai');
  });

  it('a local run keeps its own address, in development and in a production build', () => {
    const request = new Request('http://localhost:8788/api/checkout');

    expect(appUrlForRequest(request, contextWith({ NODE_ENV: 'development' }))).toBe('http://localhost:8788');
    expect(appUrlForRequest(request, contextWith({ NODE_ENV: 'production' }))).toBe('http://localhost:8788');
  });

  it('an explicit APP_URL wins on a local run too', () => {
    const request = new Request('http://localhost:8788/api/checkout');
    const context = contextWith({ NODE_ENV: 'production', APP_URL: 'https://tunnel.example' });
    expect(appUrlForRequest(request, context)).toBe('https://tunnel.example');
  });
});
