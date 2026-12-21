import { describe, expect, it } from 'vitest';
import { restoreVercelLoopbackRedirectUri } from './loopback';

describe('restoreVercelLoopbackRedirectUri', () => {
  it('restores http://localhost loopback callback URIs back to 127.0.0.1 on Vercel', () => {
    expect(
      restoreVercelLoopbackRedirectUri('http://localhost:3140/api/tidemark/oauth/callback', true),
    ).toBe('http://127.0.0.1:3140/api/tidemark/oauth/callback');
  });

  it('leaves redirect_uri untouched off Vercel', () => {
    expect(
      restoreVercelLoopbackRedirectUri('http://localhost:3140/api/tidemark/oauth/callback', false),
    ).toBe('http://localhost:3140/api/tidemark/oauth/callback');
  });

  it('does not touch https, IPv6 loopback, non-localhost hosts, or credentialed URLs', () => {
    expect(restoreVercelLoopbackRedirectUri('https://localhost:3140/cb', true)).toBe('https://localhost:3140/cb');
    expect(restoreVercelLoopbackRedirectUri('http://[::1]:3140/cb', true)).toBe('http://[::1]:3140/cb');
    expect(restoreVercelLoopbackRedirectUri('https://app.example/cb', true)).toBe('https://app.example/cb');
    expect(restoreVercelLoopbackRedirectUri('http://user@localhost:3140/cb', true)).toBe('http://user@localhost:3140/cb');
    expect(restoreVercelLoopbackRedirectUri('http://localhost:3140/cb#frag', true)).toBe('http://localhost:3140/cb#frag');
    expect(restoreVercelLoopbackRedirectUri(undefined, true)).toBeUndefined();
  });
});
