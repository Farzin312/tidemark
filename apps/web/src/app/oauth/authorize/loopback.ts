/**
 * Vercel's Next.js serverless adapter rewrites the first `127.0.0.1` in incoming request URLs to
 * `localhost` before App Router handlers execute, breaking RFC 8252 §8.3 loopback-IP OAuth clients
 * (since `localhost` is never accepted at client registration). Restoring `http://localhost:<port>/…`
 * back to `http://127.0.0.1:<port>/…` when running on Vercel ensures validation, authorization code
 * binding, and the final 303 redirect strictly remain on the IPv4 loopback literal `127.0.0.1`.
 */
export function restoreVercelLoopbackRedirectUri(
  raw: string | undefined,
  isVercel = Boolean(process.env.VERCEL),
): string | undefined {
  if (!raw || !isVercel) return raw;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' && u.hostname === 'localhost' && !u.username && !u.password && !u.hash) {
      u.hostname = '127.0.0.1';
      return u.toString();
    }
  } catch {
    return raw;
  }
  return raw;
}
