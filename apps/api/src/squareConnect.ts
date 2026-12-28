import express, { type Express, type Request, type Response } from 'express';

import jwt from 'jsonwebtoken';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Center, CenterSquareConnection, PaymentsInfo, SquareConnectInfo, SquareLocationChoice } from '@compass/shared';
import { allow, authenticate, ticketSecret, type AuthRequest } from './auth';
import { asyncRoute, type AccountContext } from './accounts';
import type { SquareTokenStore, StoredSquareTokens } from './persistence';
import { apiBase, createSquarePayments, SQUARE_VERSION, type PaymentService, type SquareEnvironment } from './square';
import { store } from './store';

// Each center's own Square account, for family card payments.
//
// The platform's Square account (SQUARE_ACCESS_TOKEN) collects center
// subscriptions. Tuition must go to each center instead, so a director links
// the center's own Square account with Square OAuth ("Connect Square" in
// Billing). Parents' card payments are then charged with that center's token
// and location, straight into the center's account.
//
// Flow:
//   1. POST /api/square/connect            (director, signed in) → a 2-minute ticket
//   2. POST /api/square/oauth/start        (the browser submits the ticket as a form) → sets a
//      one-time cookie and sends the browser to Square's permission page with a signed state
//   3. GET  /api/square/oauth/callback     Square sends the director back with a code; the state
//      must be ours, unexpired and match the cookie (so nobody can link their Square account
//      to someone else's center). The code becomes tokens, encrypted and stored per center.
//
// Tokens never reach a browser or the center record: they are AES-256-GCM
// encrypted (COMPASS_SQUARE_TOKEN_KEY, bound to the center id) and kept in
// compass.square_connections. The center record holds only what the director
// sees: business, location and status.
//
// Environment (all server only unless noted):
//   SQUARE_APPLICATION_SECRET      the app's OAuth application secret (Developer → app → OAuth). Turns this on.
//   COMPASS_SQUARE_TOKEN_KEY       32 random bytes, base64 or hex, that encrypt stored tokens. Turns this on.
//   SQUARE_APPLICATION_ID          shared with card payments; public. SQUARE_CONNECT_APPLICATION_ID overrides it.
//   SQUARE_ENVIRONMENT             shared; SQUARE_CONNECT_ENVIRONMENT overrides it.
//   SQUARE_PLATFORM_FEE_PERCENT    optional, default 0 (off). A share of each family payment Square sends
//                                  to the app's own account. Centers that linked before it was set must
//                                  reconnect to grant the extra permission.

const REQUEST_TIMEOUT_MS = 8_000;
const COOKIE = 'compass_square_oauth';
const COOKIE_PATH = '/api/square/oauth';
const STATE_MINUTES = 10;
const DAY = 86_400_000;
/** Square asks for access tokens to be refreshed at least weekly; they last 30 days. */
const REFRESH_WHEN_LEFT_MS = 23 * DAY;
const BASE_SCOPES = ['PAYMENTS_WRITE', 'PAYMENTS_READ', 'MERCHANT_PROFILE_READ'];
const FEE_SCOPE = 'PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS';

type FetchLike = typeof fetch;

export interface SquareConnectConfig {
  applicationId: string;
  applicationSecret: string;
  environment: SquareEnvironment;
  tokenKey: Buffer;
  /** Platform fee in basis points (100 = 1%); 0 is off. */
  feeBasisPoints: number;
}

function parseKey(raw: string): Buffer {
  const text = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  if (key.length !== 32) throw new Error('COMPASS_SQUARE_TOKEN_KEY must be 32 random bytes, written as base64 (44 characters) or hex (64 characters).');
  return key;
}

export function readSquareConnectConfig(env: NodeJS.ProcessEnv = process.env): SquareConnectConfig | null {
  const applicationSecret = env.SQUARE_APPLICATION_SECRET?.trim();
  const tokenKey = env.COMPASS_SQUARE_TOKEN_KEY?.trim();
  if (!applicationSecret && !tokenKey) return null;
  if (!applicationSecret || !tokenKey) throw new Error('Connect Square needs SQUARE_APPLICATION_SECRET and COMPASS_SQUARE_TOKEN_KEY together. It stays off until both are set.');
  const applicationId = (env.SQUARE_CONNECT_APPLICATION_ID ?? env.SQUARE_APPLICATION_ID)?.trim();
  if (!applicationId) throw new Error('Connect Square needs SQUARE_APPLICATION_ID (the app whose OAuth centers authorize).');
  const environment = ((env.SQUARE_CONNECT_ENVIRONMENT ?? env.SQUARE_ENVIRONMENT)?.trim().toLowerCase() || 'sandbox') as SquareEnvironment;
  if (environment !== 'sandbox' && environment !== 'production') throw new Error('SQUARE_ENVIRONMENT must be "sandbox" or "production".');
  if ((environment === 'sandbox') !== applicationId.startsWith('sandbox-')) {
    throw new Error(`The Square application ID does not look like a ${environment} application ID. Use the ${environment} credentials from the Square Developer dashboard.`);
  }
  const feePercent = Number(env.SQUARE_PLATFORM_FEE_PERCENT?.trim() || '0');
  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 10) throw new Error('SQUARE_PLATFORM_FEE_PERCENT must be a number from 0 to 10.');
  return { applicationId, applicationSecret, environment, tokenKey: parseKey(tokenKey), feeBasisPoints: Math.round(feePercent * 100) };
}

// ---- Token encryption ----

const b64url = (buffer: Buffer) => buffer.toString('base64url');

/** AES-256-GCM, bound to the center id so a token can't be moved to another center's row. */
export function sealToken(key: Buffer, centerId: string, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`compass-square:${centerId}`));
  const sealed = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return `v1.${b64url(iv)}.${b64url(cipher.getAuthTag())}.${b64url(sealed)}`;
}

export function openToken(key: Buffer, centerId: string, sealed: string): string {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || body === undefined) throw new Error('Stored Square token is not in a format this server reads.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(`compass-square:${centerId}`));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}

// ---- Square's OAuth, Merchants and Locations APIs ----

export interface TokenGrant { accessToken: string; refreshToken: string; expiresAt: string; merchantId: string }

/** Square refused or could not answer; reconnect says the seller's grant is gone. */
export class SquareConnectError extends Error {
  constructor(message: string, readonly reconnect = false) { super(message); }
}

export interface SquareOAuthClient {
  authorizeUrl(state: string, scopes: string[]): string;
  exchangeCode(code: string): Promise<TokenGrant>;
  refresh(refreshToken: string): Promise<TokenGrant>;
  revoke(accessToken: string): Promise<void>;
  merchant(accessToken: string): Promise<{ id: string; businessName?: string }>;
  /** The seller's active locations that take cards. */
  locations(accessToken: string): Promise<SquareLocationChoice[]>;
}

interface SquareErrors { errors?: { code?: string; detail?: string; category?: string }[]; message?: string; type?: string }

export function createSquareOAuthClient(config: SquareConnectConfig, fetchImpl: FetchLike = fetch): SquareOAuthClient {
  const base = apiBase(config.environment);
  async function call<T>(path: string, init: { method?: string; body?: unknown; token?: string; clientAuth?: boolean }): Promise<T> {
    let response: globalThis.Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          'Square-Version': SQUARE_VERSION, 'Content-Type': 'application/json',
          ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
          ...(init.clientAuth ? { Authorization: `Client ${config.applicationSecret}` } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new SquareConnectError('Square could not be reached. Please try again in a minute.');
    }
    const json = await response.json().catch(() => ({})) as T & SquareErrors;
    if (!response.ok) {
      const status = response.status;
      const code = json.errors?.[0]?.code ?? json.type ?? `http_${status}`;
      // Never log the body: an OAuth answer can carry tokens.
      console.error('Square OAuth call failed', path, status, code);
      const reconnect = status === 401 || ['UNAUTHORIZED', 'ACCESS_TOKEN_REVOKED', 'ACCESS_TOKEN_EXPIRED', 'INSUFFICIENT_SCOPES'].includes(code) || (path === '/oauth2/token' && status === 400);
      throw new SquareConnectError('Square did not accept the request.', reconnect);
    }
    return json;
  }
  const grant = (body: { access_token?: string; refresh_token?: string; expires_at?: string; merchant_id?: string }, refreshToken?: string): TokenGrant => {
    if (!body.access_token || !body.merchant_id) throw new SquareConnectError('Square did not return an access token.');
    return { accessToken: body.access_token, refreshToken: body.refresh_token ?? refreshToken ?? '', expiresAt: body.expires_at ?? '', merchantId: body.merchant_id };
  };
  return {
    authorizeUrl(state, scopes) {
      const query = new URLSearchParams({ client_id: config.applicationId, scope: scopes.join(' '), session: 'false', state });
      return `${base}/oauth2/authorize?${query}`;
    },
    async exchangeCode(code) {
      return grant(await call('/oauth2/token', { method: 'POST', body: { client_id: config.applicationId, client_secret: config.applicationSecret, code, grant_type: 'authorization_code' } }));
    },
    async refresh(refreshToken) {
      return grant(await call('/oauth2/token', { method: 'POST', body: { client_id: config.applicationId, client_secret: config.applicationSecret, refresh_token: refreshToken, grant_type: 'refresh_token' } }), refreshToken);
    },
    async revoke(accessToken) {
      await call('/oauth2/revoke', { method: 'POST', clientAuth: true, body: { client_id: config.applicationId, access_token: accessToken } });
    },
    async merchant(accessToken) {
      const body = await call<{ merchant?: { id?: string; business_name?: string } }>('/v2/merchants/me', { token: accessToken });
      if (!body.merchant?.id) throw new SquareConnectError('Square did not return the business.');
      return { id: body.merchant.id, businessName: body.merchant.business_name || undefined };
    },
    async locations(accessToken) {
      const body = await call<{ locations?: { id?: string; name?: string; status?: string; currency?: string; capabilities?: string[] }[] }>('/v2/locations', { token: accessToken });
      return (body.locations ?? [])
        .filter(location => location.id && location.status === 'ACTIVE' && (location.capabilities ?? []).includes('CREDIT_CARD_PROCESSING'))
        .map(location => ({ id: location.id!, name: location.name || 'Main location', currency: (location.currency || 'USD').toUpperCase() }));
    },
  };
}

// ---- The service the routes and the payment route use ----

export interface SquareConnectService {
  config: SquareConnectConfig;
  client: SquareOAuthClient;
  info: SquareConnectInfo;
  fetchImpl: FetchLike;
}

export function createSquareConnectFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): SquareConnectService | undefined {
  const config = readSquareConnectConfig(env);
  return config ? createSquareConnect(config, fetchImpl) : undefined;
}

export function createSquareConnect(config: SquareConnectConfig, fetchImpl: FetchLike = fetch, client = createSquareOAuthClient(config, fetchImpl)): SquareConnectService {
  return { config, client, info: { environment: config.environment }, fetchImpl };
}

export const scopesFor = (config: SquareConnectConfig) => config.feeBasisPoints > 0 ? [...BASE_SCOPES, FEE_SCOPE] : BASE_SCOPES;

/** What the browser needs to show Square's card form for a connected center, or undefined. */
export function connectedPaymentsInfo(service: SquareConnectService, center: Center): PaymentsInfo | undefined {
  const link = center.squareConnection;
  if (link?.status !== 'connected' || !link.locationId) return undefined;
  return { provider: 'square', environment: service.config.environment, applicationId: service.config.applicationId, locationId: link.locationId, currency: link.currency ?? 'USD' };
}

/** Marks the center in scope as needing to reconnect; card payments stop until the director does. */
function needsReconnect() {
  const link = store().center.squareConnection;
  if (link) link.status = 'needs_reconnect';
}

/**
 * A usable access token for a center: decrypted, and refreshed (and saved)
 * once it is a week old. A refresh Square refuses marks the center as needing
 * to reconnect.
 */
export async function centerAccessToken(service: SquareConnectService, tokens: SquareTokenStore, centerId: string, now = Date.now()): Promise<{ accessToken: string; scopes: string } | undefined> {
  const stored = await tokens.squareTokens(centerId);
  if (!stored) return undefined;
  const key = service.config.tokenKey;
  const accessToken = openToken(key, centerId, stored.accessToken);
  const expires = stored.expiresAt ? Date.parse(stored.expiresAt) : NaN;
  if (Number.isFinite(expires) && expires - now > REFRESH_WHEN_LEFT_MS) return { accessToken, scopes: stored.scopes };
  try {
    const fresh = await service.client.refresh(openToken(key, centerId, stored.refreshToken));
    await tokens.putSquareTokens(centerId, sealGrant(key, centerId, fresh, stored.scopes));
    return { accessToken: fresh.accessToken, scopes: stored.scopes };
  } catch (error) {
    // A token that still works is better than none while Square is briefly unreachable.
    if (!(error instanceof SquareConnectError && error.reconnect) && Number.isFinite(expires) && expires - now > 60 * 60_000) return { accessToken, scopes: stored.scopes };
    throw error;
  }
}

function sealGrant(key: Buffer, centerId: string, grant: TokenGrant, scopes: string): StoredSquareTokens {
  return { merchantId: grant.merchantId, accessToken: sealToken(key, centerId, grant.accessToken), refreshToken: sealToken(key, centerId, grant.refreshToken), expiresAt: grant.expiresAt, scopes };
}

export type CenterPayments = { payments: PaymentService; appFeeCents: (amountCents: number) => number };

/**
 * Card payments into the center-in-scope's own Square account. Undefined when
 * the center has not linked Square, has not picked a location, or must
 * reconnect: never the platform's account.
 */
export async function centerPayments(service: SquareConnectService, tokens: SquareTokenStore): Promise<CenterPayments | undefined> {
  const center = store().center;
  const link = center.squareConnection;
  if (link?.status !== 'connected' || !link.locationId) return undefined;
  let token: Awaited<ReturnType<typeof centerAccessToken>>;
  try {
    token = await centerAccessToken(service, tokens, center.id);
  } catch (error) {
    if (error instanceof SquareConnectError && error.reconnect) { needsReconnect(); return undefined; }
    throw error;
  }
  if (!token) { needsReconnect(); return undefined; }
  const payments = createSquarePayments({ accessToken: token.accessToken, applicationId: service.config.applicationId, locationId: link.locationId, environment: service.config.environment, currency: link.currency ?? 'USD' }, service.fetchImpl);
  const feeAllowed = service.config.feeBasisPoints > 0 && token.scopes.split(/\s+/).includes(FEE_SCOPE);
  return { payments, appFeeCents: amount => feeAllowed ? Math.floor(amount * service.config.feeBasisPoints / 10_000) : 0 };
}

/** Called when Square refused a charge's token: the seller revoked the app or the grant lapsed. */
export const markNeedsReconnect = needsReconnect;

// ---- Routes ----

interface TicketClaims { p: 'square-ticket'; c: string; u: string }
interface StateClaims { p: 'square-state'; c: string; u: string; n: string }

const signingSecret = () => `${ticketSecret()}:square-connect`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return undefined;
}

const sameText = (a: string, b: string) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

function back(res: Response, appUrl: string, outcome: 'connected' | 'choose_location' | 'denied' | 'error' | 'expired' | 'no_locations') {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=${COOKIE_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  return res.redirect(303, `${appUrl}/?square=${outcome}`);
}

/**
 * The two steps a browser reaches without a session header: the form post
 * that leaves for Square, and Square's redirect back. Registered before the
 * center scope.
 */
export function registerSquareConnectPublicRoutes(app: Express, accounts: AccountContext, service: SquareConnectService | undefined) {
  if (!service) return;
  app.post('/api/square/oauth/start', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    const appUrl = accounts.appUrl(req);
    let claims: TicketClaims;
    try {
      claims = jwt.verify(String(req.body?.ticket ?? ''), signingSecret()) as TicketClaims;
      if (claims.p !== 'square-ticket') throw new Error('wrong purpose');
    } catch {
      return back(res, appUrl, 'expired');
    }
    const nonce = randomBytes(24).toString('base64url');
    const state = jwt.sign({ p: 'square-state', c: claims.c, u: claims.u, n: sha256(nonce) } satisfies StateClaims, signingSecret(), { expiresIn: `${STATE_MINUTES}m` });
    res.setHeader('Set-Cookie', `${COOKIE}=${nonce}; Path=${COOKIE_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=${STATE_MINUTES * 60}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.redirect(303, service.client.authorizeUrl(state, scopesFor(service.config)));
  });

  app.get('/api/square/oauth/callback', asyncRoute(async (req, res) => {
    const appUrl = accounts.appUrl(req);
    let claims: StateClaims;
    try {
      claims = jwt.verify(String(req.query.state ?? ''), signingSecret()) as StateClaims;
      const nonce = readCookie(req, COOKIE);
      if (claims.p !== 'square-state' || !nonce || !sameText(sha256(nonce), claims.n)) throw new Error('state mismatch');
    } catch {
      return back(res, appUrl, 'expired');
    }
    if (req.query.error) return back(res, appUrl, req.query.error === 'access_denied' ? 'denied' : 'error');
    const code = String(req.query.code ?? '');
    if (!code) return back(res, appUrl, 'error');
    try {
      const grant = await service.client.exchangeCode(code);
      const [merchant, locations] = await Promise.all([service.client.merchant(grant.accessToken), service.client.locations(grant.accessToken)]);
      const key = service.config.tokenKey;
      const previous = await accounts.data.squareTokens.squareTokens(claims.c);
      const outcome = await accounts.data.withCenter(claims.c, async () => {
        const data = store();
        const director = data.users.find(user => user.id === claims.u && user.role === 'admin');
        if (!director) return 'not_director' as const;
        await accounts.data.squareTokens.putSquareTokens(claims.c, sealGrant(key, claims.c, grant, scopesFor(service.config).join(' ')));
        const only = locations.length === 1 ? locations[0] : undefined;
        const kept = data.center.squareConnection?.merchantId === grant.merchantId ? locations.find(item => item.id === data.center.squareConnection?.locationId) : undefined;
        const chosen = kept ?? only;
        const link: CenterSquareConnection = {
          status: chosen ? 'connected' : 'choose_location', merchantId: grant.merchantId, businessName: merchant.businessName,
          ...(chosen ? { locationId: chosen.id, locationName: chosen.name, currency: chosen.currency } : {}),
          locations, connectedAt: new Date().toISOString(), connectedBy: director.name,
        };
        data.center.squareConnection = link;
        return !locations.length ? 'no_locations' as const : chosen ? 'connected' as const : 'choose_location' as const;
      });
      if (outcome === 'not_director') {
        await service.client.revoke(grant.accessToken).catch(() => undefined);
        return back(res, appUrl, 'error');
      }
      // A different Square account replaced the old one: give the old grant back to its seller.
      if (previous && previous.merchantId !== grant.merchantId) {
        await service.client.revoke(openToken(key, claims.c, previous.accessToken)).catch(() => console.error('Revoking the replaced Square link failed.'));
      }
      return back(res, appUrl, outcome);
    } catch (error) {
      console.error('Connect Square failed:', error instanceof Error ? error.message : 'unknown error');
      return back(res, appUrl, 'error');
    }
  }));
}

const locationSchema = z.object({ locationId: z.string().min(1).max(64) });

/** The director's side: start, pick a location, disconnect. Registered inside the center scope. */
export function registerSquareConnectRoutes(app: Express, accounts: AccountContext, service: SquareConnectService | undefined, broadcast: (event: string, payload: unknown) => void) {
  const off = (res: Response) => res.status(404).json({ error: 'square_connect_off', message: 'Connecting a Square account isn’t set up on this server yet.' });

  app.post('/api/square/connect', authenticate, allow('admin'), (req: AuthRequest, res) => {
    if (!service) return off(res);
    const ticket = jwt.sign({ p: 'square-ticket', c: req.user!.centerId, u: req.user!.id } satisfies TicketClaims, signingSecret(), { expiresIn: '2m' });
    return res.json({ ticket, startUrl: '/api/square/oauth/start' });
  });

  app.post('/api/square/connection/location', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    if (!service) return off(res);
    const parsed = locationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', message: 'Choose one of your Square locations.' });
    const center = store().center;
    const link = center.squareConnection;
    if (!link || link.status === 'needs_reconnect') return res.status(409).json({ error: 'not_connected', message: 'Connect your Square account first.' });
    let locations: SquareLocationChoice[];
    try {
      const token = await centerAccessToken(service, accounts.data.squareTokens, center.id);
      if (!token) { needsReconnect(); return res.status(409).json({ error: 'not_connected', message: 'Please connect your Square account again.' }); }
      locations = await service.client.locations(token.accessToken);
    } catch (error) {
      if (error instanceof SquareConnectError && error.reconnect) {
        needsReconnect();
        broadcast('data:updated', { squareConnection: true });
        return res.status(409).json({ error: 'reconnect', message: 'Square no longer accepts this link. Please connect your Square account again.' });
      }
      if (error instanceof SquareConnectError) return res.status(502).json({ error: 'square_unreachable', message: error.message });
      throw error;
    }
    link.locations = locations;
    const chosen = locations.find(item => item.id === parsed.data.locationId);
    if (!chosen) return res.status(404).json({ error: 'not_found', message: 'That location isn’t active in your Square account or doesn’t take cards.' });
    Object.assign(link, { status: 'connected', locationId: chosen.id, locationName: chosen.name, currency: chosen.currency });
    broadcast('data:updated', { squareConnection: true });
    return res.json(link);
  }));

  app.delete('/api/square/connection', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    if (!service) return off(res);
    const center = store().center;
    const stored = await accounts.data.squareTokens.squareTokens(center.id);
    const removed = await accounts.data.squareTokens.removeSquareTokens(center.id);
    delete center.squareConnection;
    // Give the grant back in Square too, unless another center still uses the same Square account.
    if (stored && removed.sharedWith === 0) {
      try { await service.client.revoke(openToken(service.config.tokenKey, center.id, stored.accessToken)); } catch { console.error('Revoking the Square link failed; it was removed here.'); }
    }
    broadcast('data:updated', { squareConnection: false });
    return res.json({ disconnected: true });
  }));
}
