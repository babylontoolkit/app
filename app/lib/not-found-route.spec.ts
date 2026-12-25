import { createRequestHandler, type ServerBuild } from '@remix-run/cloudflare';
import { describe, expect, it, vi } from 'vitest';
import * as notFoundRoute from '~/routes/$';

/** Remix's own request handler over a root, a home page and, unless left out, the catch-all route. */
function serverWith(options: { catchAll: boolean }) {
  const handleError = vi.fn();
  const page = { default: () => null };
  const routes: Record<string, unknown> = {
    root: { id: 'root', path: '', module: page },
    home: { id: 'home', parentId: 'root', index: true, module: page },
  };

  if (options.catchAll) {
    routes.notFound = { id: 'notFound', parentId: 'root', path: '*', module: notFoundRoute };
  }

  const build = {
    entry: { module: { default: (_request: Request, status: number) => new Response(null, { status }), handleError } },
    routes,
    assets: { entry: { imports: [], module: '' }, routes: {}, url: '', version: '' },
    publicPath: '/',
    assetsBuildDirectory: '',
    future: {},
    isSpaMode: false,
  } as unknown as ServerBuild;

  return { handle: createRequestHandler(build, 'production'), handleError };
}

const SOURCE_MAP = 'http://localhost/scripts/babylon.ktx2decoder.js.map';

describe('the catch-all route', () => {
  it.each([
    ['GET', SOURCE_MAP],
    ['GET', 'http://localhost/no/such/page'],
    ['POST', 'http://localhost/api/no-such-endpoint'],
  ])('answers %s %s with 404 and logs no error', async (method, url) => {
    const { handle, handleError } = serverWith({ catchAll: true });

    expect((await handle(new Request(url, { method }))).status).toBe(404);
    expect(handleError).not.toHaveBeenCalled();
  });

  it('is what keeps the error out of the log', async () => {
    const { handle, handleError } = serverWith({ catchAll: false });

    expect((await handle(new Request(SOURCE_MAP))).status).toBe(404);
    expect(handleError).toHaveBeenCalledOnce();
  });

  it('leaves real pages alone', async () => {
    expect((await serverWith({ catchAll: true }).handle(new Request('http://localhost/'))).status).toBe(200);
  });
});
