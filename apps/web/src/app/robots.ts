import type { MetadataRoute } from 'next';

/**
 * `/robots.txt`. Tidemark is a signed-in app: the API, the OAuth endpoints, first-run setup and the personal
 * settings and activity pages hold nothing a crawler should fetch. The sign-in page and brand assets stay open.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/', '/oauth/', '/setup', '/settings', '/activity'],
      },
    ],
  };
}
