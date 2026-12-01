import { describe, expect, it } from 'vitest';
import { LoginInput, RegisterInput, resolveAppEnv, safeRelativePath, toGoogleAuthErrorCode } from '../index';

describe('LoginInput (email or username, legacy { email } compatible)', () => {
  it('accepts an identifier that is an email (lowercased) or a username (case preserved for citext lookup)', () => {
    expect(LoginInput.parse({ identifier: ' Person@Example.COM ', password: 'x' })).toEqual({ identifier: 'person@example.com', password: 'x' });
    expect(LoginInput.parse({ identifier: 'Coach.Ana', password: 'x' })).toEqual({ identifier: 'Coach.Ana', password: 'x' });
  });

  it('keeps legacy { email, password } callers working', () => {
    expect(LoginInput.parse({ email: 'demo@cadence.local', password: 'x' })).toEqual({ identifier: 'demo@cadence.local', password: 'x' });
  });

  it('accepts identifier + email only when they agree', () => {
    expect(LoginInput.parse({ identifier: 'a@b.co', email: 'A@B.co', password: 'x' }).identifier).toBe('a@b.co');
    expect(LoginInput.safeParse({ identifier: 'alice', email: 'a@b.co', password: 'x' }).success).toBe(false);
  });

  it.each([[{ password: 'x' }], [{ identifier: 'ab', password: 'x' }], [{ identifier: 'bad name', password: 'x' }], [{ identifier: 'not@an', password: 'x' }], [{ identifier: '.dot', password: 'x' }], [{ identifier: 'alice', password: '' }]])(
    'rejects %j',
    (raw) => {
      expect(LoginInput.safeParse(raw).success).toBe(false);
    },
  );
});

describe('RegisterInput username', () => {
  it('lowercases valid usernames and rejects invalid ones', () => {
    const base = { email: 'a@b.co', password: 'long-enough-password' };
    expect(RegisterInput.parse({ ...base, username: 'Coach_Ana' }).username).toBe('coach_ana');
    expect(RegisterInput.safeParse({ ...base, username: 'x' }).success).toBe(false);
    expect(RegisterInput.safeParse({ ...base, username: '-leading' }).success).toBe(false);
    expect(RegisterInput.safeParse({ ...base, username: 'a'.repeat(33) }).success).toBe(false);
    expect(RegisterInput.parse(base).username).toBeUndefined();
  });
});

describe('resolveAppEnv', () => {
  it('prefers CADENCE_ENV, then VERCEL_ENV (preview → staging), then NODE_ENV', () => {
    expect(resolveAppEnv({ CADENCE_ENV: 'prod', VERCEL_ENV: 'preview', NODE_ENV: 'development' })).toBe('production');
    expect(resolveAppEnv({ CADENCE_ENV: 'preview' })).toBe('staging');
    expect(resolveAppEnv({ CADENCE_ENV: 'dev', NODE_ENV: 'production' })).toBe('development');
    expect(resolveAppEnv({ VERCEL_ENV: 'preview', NODE_ENV: 'production' })).toBe('staging');
    expect(resolveAppEnv({ VERCEL_ENV: 'production' })).toBe('production');
    expect(resolveAppEnv({ NODE_ENV: 'production' })).toBe('production');
    expect(resolveAppEnv({ NODE_ENV: 'test' })).toBe('development');
  });
});

describe('safeRelativePath (OAuth `next`)', () => {
  it.each([
    ['/today', '/today'],
    ['/oauth/authorize?client_id=x&scope=a%20b', '/oauth/authorize?client_id=x&scope=a%20b'],
    ['/a/../b', '/b'],
    ['https://evil.example/x', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['javascript:alert(1)', '/'],
    ['today', '/'],
    ['/x\ny', '/'],
    ['', '/'],
    [null, '/'],
  ])('%j → %j', (input, expected) => {
    expect(safeRelativePath(input)).toBe(expected);
  });

  it('maps unknown provider error codes to access_denied', () => {
    expect(toGoogleAuthErrorCode('invite_required')).toBe('invite_required');
    expect(toGoogleAuthErrorCode('<script>')).toBe('access_denied');
    expect(toGoogleAuthErrorCode(null)).toBe('access_denied');
  });
});
