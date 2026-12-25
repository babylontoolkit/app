/**
 * Every address no other route answers, for example a source map a browser's developer tools ask for.
 *
 * Without this route Remix still answers 404, but logs `No route matches URL` with a stack trace as if
 * the server had failed. A thrown `Response` is an answer, not an error, so nothing is logged and the
 * root error boundary shows "Page not found".
 */
export function loader(): never {
  throw notFound();
}

/** The same answer for a POST, PUT, PATCH or DELETE to an address that does not exist. */
export function action(): never {
  throw notFound();
}

/** Never shown: the loader always throws. A route without a component would skip the error boundary. */
export default function NotFound() {
  return null;
}

function notFound(): Response {
  return new Response('Not found', { status: 404, statusText: 'Not Found' });
}
