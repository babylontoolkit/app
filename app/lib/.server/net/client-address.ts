/**
 * The network address of the caller, or `null` when no proxy in front of us names one.
 *
 * A caller can write `x-forwarded-for` themselves, so this is a hint (a payment page uses it to guess the
 * country) and never a proof of who is asking.
 */
export function readClientAddress(request: Request): string | null {
  const cloudflareAddress = request.headers.get('cf-connecting-ip')?.trim();

  if (cloudflareAddress) {
    return cloudflareAddress;
  }

  // A list, one entry per proxy. The client is the first.
  const [firstForwarded = ''] = (request.headers.get('x-forwarded-for') ?? '').split(',');

  return firstForwarded.trim() || null;
}
