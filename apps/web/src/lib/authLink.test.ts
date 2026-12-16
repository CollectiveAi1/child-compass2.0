import { describe, expect, it } from 'vitest';
import { parseAuthLink } from './authLink';

describe('parseAuthLink', () => {
  it('reads an invite or reset link from Supabase Auth', () => {
    expect(parseAuthLink('#access_token=abc.def&expires_in=3600&refresh_token=r&token_type=bearer&type=invite')).toEqual({ kind: 'set-password', accessToken: 'abc.def', purpose: 'invite' });
    expect(parseAuthLink('#access_token=xyz&type=recovery')).toEqual({ kind: 'set-password', accessToken: 'xyz', purpose: 'recovery' });
  });

  it('explains an expired link', () => {
    const link = parseAuthLink('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
    expect(link).toMatchObject({ kind: 'error' });
    expect(link?.kind === 'error' && link.message).toMatch(/expired/);
  });

  it('leaves ordinary routes alone', () => {
    expect(parseAuthLink('#/admin')).toBeUndefined();
    expect(parseAuthLink('')).toBeUndefined();
  });
});
