import type { NextConfig } from 'next';

/** Staging / Vercel Preview deployments (including custom staging aliases) must never be indexed. */
const isNonProductionDeployment = process.env.CADENCE_ENV === 'staging' || process.env.VERCEL_ENV === 'preview';
const isProductionBuild = process.env.NODE_ENV === 'production';

/**
 * Baseline Content-Security-Policy for every route except `/oauth/*`. Inline scripts/styles stay allowed for Next.js
 * hydration and the theme bootstrap (`'unsafe-eval'` only in `next dev`, for Fast Refresh); everything else is
 * same-origin, framing is forbidden, and forms may only post to this origin or to Google's OAuth endpoint.
 * `/oauth/authorize` is excluded because it sends its own stricter CSP whose `form-action` must allow the MCP
 * client's redirect URI — two CSP headers would intersect and break the consent redirect.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProductionBuild ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com",
  "object-src 'none'",
].join('; ');

const nextConfig: NextConfig = {
  transpilePackages: [
    '@cadence/domain',
    '@cadence/contracts',
    '@cadence/food-sources',
    '@cadence/agent',
    '@cadence/mcp',
    '@cadence/app',
  ],
  serverExternalPackages: ['@node-rs/argon2', 'pg'],
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'microphone=(self), camera=(self)' },
          { key: 'X-Frame-Options', value: 'DENY' },
          ...(isProductionBuild ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }] : []),
          ...(isNonProductionDeployment ? [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] : []),
        ],
      },
      {
        source: '/((?!oauth/).*)',
        headers: [{ key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY }],
      },
      // Auth entry pages never leak their URL (invite / setup material) via Referer; the later entry wins over the
      // global Referrer-Policy above. `middleware.ts` sets the same header (+ Cache-Control: no-store) at request time.
      ...['/login', '/login/:path*', '/setup', '/setup/:path*'].map((source) => ({
        source,
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      })),
      {
        source: '/mascot/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }],
      },
      {
        source: '/manifest.json',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, stale-while-revalidate=86400' }],
      },
    ];
  },
};

export default nextConfig;
