import type { NextConfig } from 'next';

/** Staging / Vercel Preview deployments (including custom staging aliases) must never be indexed. */
const isNonProductionDeployment = process.env.CADENCE_ENV === 'staging' || process.env.VERCEL_ENV === 'preview';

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
          ...(isNonProductionDeployment ? [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] : []),
        ],
      },
    ];
  },
};

export default nextConfig;
