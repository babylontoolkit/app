/**
 * Entry point of the `codewrx` Edge Function (D34). The only file that touches `Deno`: it reads the
 * function's secrets and hands every request to the router, so every handler also runs under vitest.
 */
import { readEnvironment } from './environment';
import { handleRequest } from './router';

/** The part of the Deno runtime the function uses. */
// eslint-disable-next-line @typescript-eslint/naming-convention -- `Deno` is the runtime's own global name
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

Deno.serve((request) =>
  handleRequest(
    request,
    readEnvironment((name) => Deno.env.get(name)),
  ),
);
