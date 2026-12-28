import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { createMemoryCenters } from './persistence';
import { resetDemoStore } from './store';
import { createThinkificShop } from './thinkific';
import type { ChargeRequest, ChargeResult, PaymentService } from './square';
import { createSquareConnect, openToken, readSquareConnectConfig, sealToken, type SquareConnectConfig } from './squareConnect';

const KEY_HEX = 'a'.repeat(64);
const config: SquareConnectConfig = { applicationId: 'sandbox-sq0idb-platform', applicationSecret: 'sandbox-sq0csb-secret', environment: 'sandbox', tokenKey: Buffer.from(KEY_HEX, 'hex'), feeBasisPoints: 0 };
const card = { sourceId: 'cnon:card-nonce-ok', idempotencyKey: 'pay-key-0001' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface FakeSquareOptions {
  locations?: { id: string; name: string; status?: string; currency?: string; capabilities?: string[] }[];
  expiresInDays?: number;
  paymentStatus?: number;
}

/** Square's sandbox, as far as Connect Square and card payments use it. */
function fakeSquare(options: FakeSquareOptions = {}) {
  let issued = 0;
  const live = new Set<string>();
  const calls: { path: string; auth: string | null; body: Record<string, unknown> }[] = [];
  const grant = () => {
    issued += 1;
    const token = `EAAAseller-access-${issued}`;
    live.add(token);
    return { access_token: token, refresh_token: `EQAAseller-refresh-${issued}`, token_type: 'bearer', merchant_id: 'MERCHANT_SCOTTS', expires_at: new Date(Date.now() + (options.expiresInDays ?? 30) * 86_400_000).toISOString() };
  };
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    const auth = new Headers(init?.headers).get('Authorization');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path: pathname, auth, body });
    const seller = auth?.replace(/^Bearer /, '') ?? '';
    switch (pathname) {
      case '/oauth2/token':
        if (body.client_secret !== config.applicationSecret) return json({ type: 'unauthorized' }, 401);
        if (body.grant_type === 'authorization_code') return body.code === 'good-code' ? json(grant()) : json({ type: 'invalid_request' }, 400);
        if (body.grant_type === 'refresh_token') return String(body.refresh_token).startsWith('EQAAseller-refresh-') ? json(grant()) : json({ type: 'invalid_grant' }, 400);
        return json({}, 400);
      case '/oauth2/revoke':
        if (auth !== `Client ${config.applicationSecret}`) return json({}, 401);
        live.delete(String(body.access_token));
        return json({ success: true });
      case '/v2/merchants/me':
        return live.has(seller) ? json({ merchant: { id: 'MERCHANT_SCOTTS', business_name: 'Scotts Learning Center' } }) : json({ errors: [{ code: 'UNAUTHORIZED' }] }, 401);
      case '/v2/locations':
        if (!live.has(seller)) return json({ errors: [{ code: 'UNAUTHORIZED' }] }, 401);
        return json({ locations: (options.locations ?? [{ id: 'LOC_SCOTTS', name: 'Scotts Main' }]).map(location => ({ status: 'ACTIVE', currency: 'USD', capabilities: ['CREDIT_CARD_PROCESSING'], ...location })) });
      case '/v2/payments':
        if (options.paymentStatus === 401 || !live.has(seller)) return json({ errors: [{ category: 'AUTHENTICATION_ERROR', code: 'ACCESS_TOKEN_REVOKED' }] }, 401);
        return json({ payment: { id: `PAY-${calls.length}`, status: 'COMPLETED', receipt_url: 'https://squareupsandbox.com/receipt/preview/PAY', card_details: { card: { card_brand: 'VISA', last_4: '1111' } } } });
      default:
        return json({}, 404);
    }
  });
  return { fetchMock, calls, live, revoke: (token: string) => live.delete(token) };
}

function setup(options: FakeSquareOptions & { fee?: number; platform?: PaymentService } = {}) {
  const square = fakeSquare(options);
  const data = createMemoryCenters();
  const connect = createSquareConnect({ ...config, feeBasisPoints: options.fee ?? 0 }, square.fetchMock as unknown as typeof fetch);
  const { app } = createApp(undefined, createThinkificShop({}), { data, squareConnect: connect, payments: options.platform, appUrl: 'https://www.childcarecompass.net' });
  return { app, data, square };
}

async function login(app: ReturnType<typeof setup>['app'], email: string) {
  return (await request(app).post('/api/auth/login').send({ email, password: 'demo123' })).body.token as string;
}

/** Runs Connect Square the way a director's browser does, and answers where Square sent them back. */
async function connectSquare(app: ReturnType<typeof setup>['app'], token: string, code = 'good-code') {
  const ticket = await request(app).post('/api/square/connect').set('Authorization', `Bearer ${token}`);
  expect(ticket.status).toBe(200);
  const start = await request(app).post('/api/square/oauth/start').type('form').send({ ticket: ticket.body.ticket });
  expect(start.status).toBe(303);
  const authorize = new URL(start.headers.location);
  const cookie = String(start.headers['set-cookie']).split(';')[0]!;
  const callback = await request(app).get(`/api/square/oauth/callback?code=${code}&response_type=code&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`).set('Cookie', cookie);
  return { authorize, cookie, callback, outcome: new URL(callback.headers.location).searchParams.get('square') };
}

describe('Connect Square configuration', () => {
  it('stays off until the application secret and token key are both set', () => {
    expect(readSquareConnectConfig({})).toBeNull();
    expect(() => readSquareConnectConfig({ SQUARE_APPLICATION_SECRET: 'x' })).toThrow(/COMPASS_SQUARE_TOKEN_KEY/);
    expect(() => readSquareConnectConfig({ SQUARE_APPLICATION_SECRET: 'x', COMPASS_SQUARE_TOKEN_KEY: 'too-short', SQUARE_APPLICATION_ID: 'sandbox-sq0idb-a' })).toThrow(/32 random bytes/);
  });

  it('reads hex or base64 keys, the shared app ID and an optional platform fee', () => {
    const base = { SQUARE_APPLICATION_SECRET: 'secret', SQUARE_APPLICATION_ID: 'sandbox-sq0idb-a' };
    expect(readSquareConnectConfig({ ...base, COMPASS_SQUARE_TOKEN_KEY: KEY_HEX })).toMatchObject({ applicationId: 'sandbox-sq0idb-a', environment: 'sandbox', feeBasisPoints: 0 });
    expect(readSquareConnectConfig({ ...base, COMPASS_SQUARE_TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'), SQUARE_PLATFORM_FEE_PERCENT: '1.5' })?.feeBasisPoints).toBe(150);
    expect(() => readSquareConnectConfig({ ...base, COMPASS_SQUARE_TOKEN_KEY: KEY_HEX, SQUARE_PLATFORM_FEE_PERCENT: '25' })).toThrow();
    expect(() => readSquareConnectConfig({ ...base, COMPASS_SQUARE_TOKEN_KEY: KEY_HEX, SQUARE_ENVIRONMENT: 'production' })).toThrow();
    // A sandbox OAuth app can be tested beside production subscriptions.
    expect(readSquareConnectConfig({ ...base, SQUARE_APPLICATION_ID: 'sq0idp-live', SQUARE_ENVIRONMENT: 'production', SQUARE_CONNECT_APPLICATION_ID: 'sandbox-sq0idb-test', SQUARE_CONNECT_ENVIRONMENT: 'sandbox', COMPASS_SQUARE_TOKEN_KEY: KEY_HEX })).toMatchObject({ applicationId: 'sandbox-sq0idb-test', environment: 'sandbox' });
  });

  it('encrypts tokens so they only open for the center they belong to', () => {
    const sealed = sealToken(config.tokenKey, 'center-1', 'EAAAsecret');
    expect(sealed).not.toContain('EAAAsecret');
    expect(openToken(config.tokenKey, 'center-1', sealed)).toBe('EAAAsecret');
    expect(() => openToken(config.tokenKey, 'center-2', sealed)).toThrow();
    expect(() => openToken(Buffer.alloc(32, 1), 'center-1', sealed)).toThrow();
    const [v, iv, tag, body] = sealed.split('.');
    expect(() => openToken(config.tokenKey, 'center-1', [v, iv, tag, `${body!.slice(0, -2)}AA`].join('.'))).toThrow();
  });
});

describe('Connect Square', () => {
  beforeEach(() => resetDemoStore());

  it('links the center’s own Square account and charges families into it', async () => {
    const platform: PaymentService = { info: { provider: 'square', environment: 'sandbox', applicationId: config.applicationId, locationId: 'LOC_PLATFORM', currency: 'USD' }, charge: vi.fn(async (_r: ChargeRequest): Promise<ChargeResult> => ({ paymentId: 'WRONG', status: 'COMPLETED' })) };
    const { app, data, square } = setup({ platform });
    const director = await login(app, 'admin@compass.demo');
    const before = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${director}`);
    expect(before.body.squareConnect).toEqual({ environment: 'sandbox' });

    const { authorize, cookie, outcome, callback } = await connectSquare(app, director);
    expect(`${authorize.origin}${authorize.pathname}`).toBe('https://connect.squareupsandbox.com/oauth2/authorize');
    expect(authorize.searchParams.get('client_id')).toBe(config.applicationId);
    expect(authorize.searchParams.get('scope')).toBe('PAYMENTS_WRITE PAYMENTS_READ MERCHANT_PROFILE_READ');
    expect(cookie).toMatch(/^compass_square_oauth=/);
    expect(callback.headers.location).toBe('https://www.childcarecompass.net/?square=connected');
    expect(outcome).toBe('connected');

    // Tokens are stored encrypted and never reach a browser.
    const stored = await data.squareTokens.squareTokens('center-1');
    expect(stored?.merchantId).toBe('MERCHANT_SCOTTS');
    expect(stored?.accessToken).not.toContain('EAAAseller');
    const admin = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${director}`);
    expect(JSON.stringify(admin.body)).not.toMatch(/EAAAseller|EQAAseller|v1\./);
    expect(admin.body.center.squareConnection).toMatchObject({ status: 'connected', businessName: 'Scotts Learning Center', locationId: 'LOC_SCOTTS', locationName: 'Scotts Main', connectedBy: 'Sarah Johnson' });
    expect(admin.body.payments).toEqual({ provider: 'square', environment: 'sandbox', applicationId: config.applicationId, locationId: 'LOC_SCOTTS', currency: 'USD' });

    const parent = await login(app, 'parent@compass.demo');
    const family = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${parent}`);
    expect(family.body.payments.locationId).toBe('LOC_SCOTTS');
    expect(family.body.center.squareConnection).toBeUndefined();
    expect(family.body.squareConnect).toBeUndefined();
    const teacher = await login(app, 'teacher@compass.demo');
    expect((await request(app).get('/api/dashboard').set('Authorization', `Bearer ${teacher}`)).body.center.squareConnection).toBeUndefined();

    const paid = await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card);
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ status: 'paid', method: 'Visa •••• 1111 (Square)' });
    const charge = square.calls.find(call => call.path === '/v2/payments')!;
    expect(charge.auth).toBe('Bearer EAAAseller-access-1');
    expect(charge.body).toMatchObject({ location_id: 'LOC_SCOTTS', amount_money: { amount: 124000, currency: 'USD' } });
    expect(charge.body.app_fee_money).toBeUndefined();
    expect(platform.charge).not.toHaveBeenCalled();
  });

  it('only lets directors start, and refuses a state without its cookie or a stale ticket', async () => {
    const { app, data } = setup();
    for (const email of ['teacher@compass.demo', 'parent@compass.demo']) {
      expect((await request(app).post('/api/square/connect').set('Authorization', `Bearer ${await login(app, email)}`)).status).toBe(403);
    }
    const director = await login(app, 'admin@compass.demo');
    const ticket = (await request(app).post('/api/square/connect').set('Authorization', `Bearer ${director}`)).body.ticket;
    const start = await request(app).post('/api/square/oauth/start').type('form').send({ ticket });
    const state = new URL(start.headers.location).searchParams.get('state')!;
    // Someone else's browser (no cookie, or another cookie) can't finish this director's link.
    const noCookie = await request(app).get(`/api/square/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`);
    expect(noCookie.headers.location).toMatch(/square=expired$/);
    const otherCookie = await request(app).get(`/api/square/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`).set('Cookie', 'compass_square_oauth=someone-else');
    expect(otherCookie.headers.location).toMatch(/square=expired$/);
    expect((await request(app).post('/api/square/oauth/start').type('form').send({ ticket: 'forged' })).headers.location).toMatch(/square=expired$/);
    // A session token is not a ticket.
    expect((await request(app).post('/api/square/oauth/start').type('form').send({ ticket: director })).headers.location).toMatch(/square=expired$/);
    expect(await data.squareTokens.squareTokens('center-1')).toBeUndefined();
  });

  it('comes back without linking when the director says no', async () => {
    const { app, data } = setup();
    const director = await login(app, 'admin@compass.demo');
    const ticket = (await request(app).post('/api/square/connect').set('Authorization', `Bearer ${director}`)).body.ticket;
    const start = await request(app).post('/api/square/oauth/start').type('form').send({ ticket });
    const cookie = String(start.headers['set-cookie']).split(';')[0]!;
    const state = new URL(start.headers.location).searchParams.get('state')!;
    const denied = await request(app).get(`/api/square/oauth/callback?error=access_denied&error_description=user+denied&state=${encodeURIComponent(state)}`).set('Cookie', cookie);
    expect(denied.headers.location).toMatch(/square=denied$/);
    expect(await data.squareTokens.squareTokens('center-1')).toBeUndefined();
    const { outcome } = await connectSquare(app, director, 'bad-code');
    expect(outcome).toBe('error');
    expect(await data.squareTokens.squareTokens('center-1')).toBeUndefined();
  });

  it('asks the director to pick a location when Square has several', async () => {
    const { app } = setup({ locations: [{ id: 'LOC_A', name: 'East' }, { id: 'LOC_B', name: 'West' }, { id: 'LOC_OFF', name: 'Closed', status: 'INACTIVE' }] });
    const director = await login(app, 'admin@compass.demo');
    expect((await connectSquare(app, director)).outcome).toBe('choose_location');
    const waiting = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${director}`);
    expect(waiting.body.center.squareConnection).toMatchObject({ status: 'choose_location', locations: [{ id: 'LOC_A', name: 'East', currency: 'USD' }, { id: 'LOC_B', name: 'West', currency: 'USD' }] });
    expect(waiting.body.payments).toBeUndefined();
    const parent = await login(app, 'parent@compass.demo');
    expect((await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card)).status).toBe(503);

    expect((await request(app).post('/api/square/connection/location').set('Authorization', `Bearer ${director}`).send({ locationId: 'LOC_OFF' })).status).toBe(404);
    const picked = await request(app).post('/api/square/connection/location').set('Authorization', `Bearer ${director}`).send({ locationId: 'LOC_B' });
    expect(picked.body).toMatchObject({ status: 'connected', locationId: 'LOC_B', locationName: 'West' });
    expect((await request(app).get('/api/dashboard').set('Authorization', `Bearer ${parent}`)).body.payments.locationId).toBe('LOC_B');
    expect((await request(app).post('/api/square/connection/location').set('Authorization', `Bearer ${parent}`).send({ locationId: 'LOC_A' })).status).toBe(403);
  });

  it('refreshes a week-old token before charging and keeps the new one', async () => {
    const { app, data, square } = setup({ expiresInDays: 20 });
    const director = await login(app, 'admin@compass.demo');
    await connectSquare(app, director);
    const parent = await login(app, 'parent@compass.demo');
    expect((await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card)).status).toBe(200);
    expect(square.calls.filter(call => call.path === '/oauth2/token').map(call => call.body.grant_type)).toEqual(['authorization_code', 'refresh_token']);
    expect(square.calls.find(call => call.path === '/v2/payments')!.auth).toBe('Bearer EAAAseller-access-2');
    const stored = (await data.squareTokens.squareTokens('center-1'))!;
    expect(openToken(config.tokenKey, 'center-1', stored.accessToken)).toBe('EAAAseller-access-2');
  });

  it('pauses card payments, without using the platform account, when the center revokes the app in Square', async () => {
    const platform: PaymentService = { info: { provider: 'square', environment: 'sandbox', applicationId: config.applicationId, locationId: 'LOC_PLATFORM', currency: 'USD' }, charge: vi.fn(async (): Promise<ChargeResult> => ({ paymentId: 'WRONG', status: 'COMPLETED' })) };
    const { app, square } = setup({ platform });
    const director = await login(app, 'admin@compass.demo');
    await connectSquare(app, director);
    square.revoke('EAAAseller-access-1');
    const parent = await login(app, 'parent@compass.demo');
    const refused = await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card);
    expect(refused.status).toBe(503);
    expect(refused.body.message).toMatch(/Nothing was charged/);
    const admin = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${director}`);
    expect(admin.body.center.squareConnection.status).toBe('needs_reconnect');
    expect(admin.body.payments).toBeUndefined();
    expect(admin.body.invoices.find((item: { id: string }) => item.id === 'invoice-1').status).toBe('due');
    expect((await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card)).status).toBe(503);
    expect(platform.charge).not.toHaveBeenCalled();
    // Reconnecting turns card payments back on.
    expect((await connectSquare(app, director)).outcome).toBe('connected');
    expect((await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card)).status).toBe(200);
  });

  it('disconnects: forgets the tokens and gives the grant back in Square', async () => {
    const { app, data, square } = setup();
    const director = await login(app, 'admin@compass.demo');
    await connectSquare(app, director);
    const removed = await request(app).delete('/api/square/connection').set('Authorization', `Bearer ${director}`);
    expect(removed.status).toBe(200);
    expect(await data.squareTokens.squareTokens('center-1')).toBeUndefined();
    expect(square.calls.find(call => call.path === '/oauth2/revoke')).toMatchObject({ auth: `Client ${config.applicationSecret}`, body: { client_id: config.applicationId, access_token: 'EAAAseller-access-1' } });
    const admin = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${director}`);
    expect(admin.body.center.squareConnection).toBeUndefined();
    expect(admin.body.payments).toBeUndefined();
    expect((await request(app).delete('/api/square/connection').set('Authorization', `Bearer ${await login(app, 'parent@compass.demo')}`)).status).toBe(403);
  });

  it('takes an optional platform fee only from centers that granted it', async () => {
    const { app, square } = setup({ fee: 100 });
    const director = await login(app, 'admin@compass.demo');
    const { authorize } = await connectSquare(app, director);
    expect(authorize.searchParams.get('scope')).toContain('PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS');
    const parent = await login(app, 'parent@compass.demo');
    await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${parent}`).send(card);
    expect(square.calls.find(call => call.path === '/v2/payments')!.body.app_fee_money).toEqual({ amount: 1240, currency: 'USD' });
  });

  it('is off, with no routes, when the server has no Square app secret', async () => {
    const { app } = createApp(undefined, createThinkificShop({}), { squareConnect: undefined });
    const director = await login(app, 'admin@compass.demo');
    expect((await request(app).post('/api/square/connect').set('Authorization', `Bearer ${director}`)).status).toBe(404);
    expect((await request(app).get('/api/dashboard').set('Authorization', `Bearer ${director}`)).body.squareConnect).toBeUndefined();
  });
});
