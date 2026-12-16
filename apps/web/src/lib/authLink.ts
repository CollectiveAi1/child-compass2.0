// Invite and password-reset emails from Supabase Auth link back to the app
// with the result in the URL hash, e.g.
//   https://app/#access_token=…&type=invite   or   #error=access_denied&error_description=…
// The app uses a hash router, so this has to be read (and cleared) before the
// router sees it.

export type AuthLink =
  | { kind: 'set-password'; accessToken: string; purpose: 'invite' | 'recovery' }
  | { kind: 'error'; message: string };

export function parseAuthLink(hash: string): AuthLink | undefined {
  const raw = hash.replace(/^#\/?/, '');
  if (!/(^|&)(access_token|error)=/.test(raw)) return undefined;
  const params = new URLSearchParams(raw);
  const error = params.get('error');
  if (error) {
    const code = params.get('error_code');
    const message = code === 'otp_expired'
      ? 'This link has expired or was already used. Ask your center for a new invite, or request a new reset email.'
      : params.get('error_description')?.replace(/\+/g, ' ') || 'This link could not be used. Please ask for a new one.';
    return { kind: 'error', message };
  }
  const accessToken = params.get('access_token');
  const type = params.get('type');
  if (!accessToken) return undefined;
  // Magic links and email changes are not used by Child Care Compass.
  if (type !== 'invite' && type !== 'recovery' && type !== 'signup') return { kind: 'error', message: 'This link could not be used. Please ask for a new one.' };
  return { kind: 'set-password', accessToken, purpose: type === 'recovery' ? 'recovery' : 'invite' };
}

/** Reads the link once at startup and removes it from the address bar and history. */
export function takeAuthLink(): AuthLink | undefined {
  if (typeof window === 'undefined') return undefined;
  const link = parseAuthLink(window.location.hash);
  if (link) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/`);
  return link;
}
