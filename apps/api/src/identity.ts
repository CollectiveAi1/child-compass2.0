// Sign-in for real centers, through Supabase Auth (GoTrue) over HTTPS.
//
// Supabase Auth owns passwords and sends the invite and password-reset emails.
// The API asks it whether an email and password are right, or who an invite or
// reset link belongs to, then looks that person up in compass.members to find
// the center and app user they sign in as, and issues its own session token.
// Nothing here runs in the browser: the service key never leaves the API.

export interface AuthUser { id: string; email: string }

/** A Supabase Auth account as an admin sees it: confirmed once its invite link was opened. */
export interface AuthAccount extends AuthUser { confirmed: boolean }

export type SignInResult = { ok: true; user: AuthUser } | { ok: false; reason: 'invalid' | 'unconfirmed' };

export class IdentityError extends Error {
  constructor(message: string, public status: number, public code: string) { super(message); }
}

export interface Identity {
  /** Checks an email and password. */
  signIn(email: string, password: string): Promise<SignInResult>;
  /** The person an invite or reset link's access token belongs to, if it is still valid. */
  userForToken(accessToken: string): Promise<AuthUser | undefined>;
  /** Sets the password of the person an invite or reset link belongs to. */
  setPassword(accessToken: string, password: string): Promise<void>;
  /** Emails a password-reset link. Silent whether or not the email has an account. */
  sendPasswordReset(email: string, redirectTo: string): Promise<void>;
  /**
   * Emails an invite to set a password, creating the person in Supabase Auth if
   * needed, and returns their auth user id. Inviting someone who has not
   * accepted yet sends the invite again; someone who already set a password
   * cannot be invited (IdentityError 409).
   */
  invite(email: string, redirectTo: string, name: string): Promise<string>;
  /** The account with exactly this email (case aside), if there is one. */
  findByEmail(email: string): Promise<AuthAccount | undefined>;
  /**
   * Changes an account's email in place, so its id, password and links stay.
   * No email goes out. confirmed keeps an accepted account confirmed at the new
   * address; an account still waiting on its invite stays unconfirmed.
   * IdentityError 409 when another account has the address.
   */
  changeEmail(authUserId: string, email: string, confirmed: boolean): Promise<void>;
}

interface GoTrueError { code?: string | number; error_code?: string; msg?: string; message?: string; error_description?: string; error?: string }

const errorCode = (body: GoTrueError) => String(body.error_code ?? body.code ?? body.error ?? '');
const errorText = (body: GoTrueError) => String(body.msg ?? body.message ?? body.error_description ?? body.error ?? '');

export function supabaseIdentity(url: string, publishableKey: string, serviceKey: string, fetchImpl: typeof fetch = fetch): Identity {
  async function call(path: string, init: { method?: string; body?: unknown; bearer?: string; service?: boolean }) {
    const key = init.service ? serviceKey : publishableKey;
    const response = await fetchImpl(`${url}/auth/v1${path}`, {
      method: init.method ?? 'GET',
      headers: {
        apikey: key,
        // New-style keys (sb_publishable_…, sb_secret_…) go in apikey alone; a
        // legacy JWT key, or the person's own access token, also as a bearer.
        ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    return { status: response.status, ok: response.ok, body };
  }

  const asUser = (body: Record<string, unknown>): AuthUser | undefined => {
    const user = (body.user ?? body) as { id?: unknown; email?: unknown };
    return typeof user.id === 'string' ? { id: user.id, email: String(user.email ?? '') } : undefined;
  };

  return {
    async signIn(email, password) {
      const result = await call('/token?grant_type=password', { method: 'POST', body: { email, password } });
      if (result.ok) {
        const user = asUser(result.body);
        if (user) return { ok: true, user };
      }
      if (result.status === 400 || result.status === 401 || result.status === 422) {
        const code = errorCode(result.body as GoTrueError);
        return { ok: false, reason: code === 'email_not_confirmed' ? 'unconfirmed' : 'invalid' };
      }
      throw new Error(`Supabase sign-in failed with ${result.status}: ${errorText(result.body as GoTrueError).slice(0, 200)}`);
    },

    async userForToken(accessToken) {
      const result = await call('/user', { bearer: accessToken });
      return result.ok ? asUser(result.body) : undefined;
    },

    async setPassword(accessToken, password) {
      const result = await call('/user', { method: 'PUT', bearer: accessToken, body: { password } });
      if (result.ok) return;
      const body = result.body as GoTrueError;
      if (result.status === 401 || result.status === 403) throw new IdentityError('This link has expired. Ask your center for a new invite, or request a new reset email.', 401, 'link_expired');
      if (result.status === 422 || result.status === 400) throw new IdentityError(errorText(body) || 'Please choose a stronger password.', 422, errorCode(body) || 'weak_password');
      throw new Error(`Supabase password update failed with ${result.status}: ${errorText(body).slice(0, 200)}`);
    },

    async sendPasswordReset(email, redirectTo) {
      const result = await call(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`, { method: 'POST', body: { email } });
      // 429 (too many emails) and unknown addresses stay silent to the caller.
      if (!result.ok && result.status >= 500) throw new Error(`Supabase password reset failed with ${result.status}`);
    },

    async invite(email, redirectTo, name) {
      const result = await call(`/invite?redirect_to=${encodeURIComponent(redirectTo)}`, { method: 'POST', service: true, body: { email, data: { name } } });
      const user = result.ok ? asUser(result.body) : undefined;
      if (user) return user.id;
      const body = result.body as GoTrueError;
      if (result.status === 422 || result.status === 400) {
        const code = errorCode(body);
        if (code === 'email_exists' || /already been registered/i.test(errorText(body))) {
          throw new IdentityError('That email already has a Child Care Compass account.', 409, 'email_exists');
        }
        throw new IdentityError(errorText(body) || 'That email address could not be invited.', 422, code || 'invite_failed');
      }
      if (result.status === 429) throw new IdentityError('Too many emails were sent just now. Please try again in a few minutes.', 429, 'rate_limited');
      throw new Error(`Supabase invite failed with ${result.status}: ${errorText(body).slice(0, 200)}`);
    },

    async findByEmail(email) {
      // The admin list takes a filter (a substring match on email) that narrows
      // it to a page or less. It isn't documented, so the list is paged to its
      // end either way, and only the exact address counts.
      const wanted = email.trim().toLowerCase();
      const perPage = 1000;
      for (let page = 1; page <= 50; page += 1) {
        const result = await call(`/admin/users?page=${page}&per_page=${perPage}&filter=${encodeURIComponent(wanted)}`, { service: true });
        if (!result.ok) throw new Error(`Supabase user lookup failed with ${result.status}: ${errorText(result.body as GoTrueError).slice(0, 200)}`);
        const users = (Array.isArray(result.body.users) ? result.body.users : []) as { id?: unknown; email?: unknown; email_confirmed_at?: unknown; confirmed_at?: unknown }[];
        const match = users.find(user => typeof user.id === 'string' && String(user.email ?? '').toLowerCase() === wanted);
        if (match) return { id: match.id as string, email: String(match.email), confirmed: Boolean(match.email_confirmed_at ?? match.confirmed_at) };
        if (users.length < perPage) return undefined;
      }
      throw new Error('Supabase user lookup gave up after 50 pages.');
    },

    async changeEmail(authUserId, email, confirmed) {
      const result = await call(`/admin/users/${encodeURIComponent(authUserId)}`, { method: 'PUT', service: true, body: { email: email.trim(), ...(confirmed ? { email_confirm: true } : {}) } });
      if (result.ok) return;
      const body = result.body as GoTrueError;
      const code = errorCode(body);
      if (code === 'email_exists' || /already been registered|already exists/i.test(errorText(body))) throw new IdentityError('That email already has a Child Care Compass account.', 409, 'email_exists');
      if (result.status === 400 || result.status === 422) throw new IdentityError(errorText(body) || 'That email address could not be used.', 422, code || 'invalid_email');
      throw new Error(`Supabase email change failed with ${result.status}: ${errorText(body).slice(0, 200)}`);
    },
  };
}

/**
 * Supabase Auth from SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and
 * SUPABASE_SERVICE_ROLE_KEY, or undefined when the service key is not set.
 */
export function createSupabaseIdentity(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Identity | undefined {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceKey) return undefined;
  if (!url || !publishableKey || !/^https:\/\/[^/]+$/.test(url)) {
    throw new Error('Sign-in settings are incomplete: SUPABASE_SERVICE_ROLE_KEY needs SUPABASE_URL (https://…) and SUPABASE_PUBLISHABLE_KEY.');
  }
  return supabaseIdentity(url, publishableKey, serviceKey, fetchImpl);
}
