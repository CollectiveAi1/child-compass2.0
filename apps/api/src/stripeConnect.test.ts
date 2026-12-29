import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { createMemoryCenters } from './persistence';
import type { ChargeRequest, ChargeResult, PaymentService } from './square';
import { createSquareConnect } from './squareConnect';
import { resetDemoStore, store } from './store';
import { applyIntent, cardRouting, createStripeConnect, logSafe, readStripeConnectConfig, verifyStripeSignature, type StripeConnectConfig } from './stripeConnect';
import { createThinkificShop } from './thinkific';

const config: StripeConnectConfig = { secretKey: 'sk_test_platform', publishableKey: 'pk_test_platform', mode: 'test', webhookSecret: 'whsec_test', feeBasisPoints: 0 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface FakeAccount { id: string; charges_enabled: boolean; payouts_enabled: boolean; details_submitted: boolean; default_currency: string; business_profile: { name?: string }; metadata: Record<string, string>; requirements: { disabled_reason: string | null } }
interface FakeIntent { id: string; status: string; amount: number; amount_received: number; currency: string; client_secret: string; metadata: Record<string, string>; account: string; application_fee_amount?: number }

/** The JSON body of an Accounts v2 request, as far as these tests read it. */
interface FakeBody { display_name?: string; dashboard?: string; metadata?: Record<string, string>; [key: string]: unknown }

/** Stripe's test mode, as far as Add Stripe and family payments use it. */
function fakeStripe() {
  const accounts = new Map<string, FakeAccount>();
  const intents = new Map<string, FakeIntent>();
  const idempotent = new Map<string, unknown>();
  const revoked = new Set<string>();
  /** The platform hasn't finished signing up for Connect: Stripe refuses new accounts. */
  const platform = { connectReady: true };
  const calls: { method: string; path: string; account: string | null; idempotencyKey: string | null; version: string | null; form: URLSearchParams; body: FakeBody }[] = [];
  let next = 0;
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const address = new URL(String(url));
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const isJson = headers.get('Content-Type') === 'application/json';
    const form = new URLSearchParams(init?.body && !isJson ? String(init.body) : '');
    const body: FakeBody = isJson && init?.body ? JSON.parse(String(init.body)) as FakeBody : {};
    const account = headers.get('Stripe-Account');
    const idempotencyKey = headers.get('Idempotency-Key');
    calls.push({ method, path: address.pathname, account, idempotencyKey, version: headers.get('Stripe-Version'), form, body });
    if (headers.get('Authorization') !== `Bearer ${config.secretKey}`) return json({ error: { type: 'invalid_request_error', message: 'Invalid API Key' } }, 401);
    if (idempotencyKey && idempotent.has(idempotencyKey)) return json(idempotent.get(idempotencyKey));
    const remember = (body: unknown) => { if (idempotencyKey) idempotent.set(idempotencyKey, body); return json(body); };
    const noAccess = (id: string | null) => id && revoked.has(id) ? json({ error: { type: 'invalid_request_error', code: 'account_invalid', message: 'The provided key does not have access to account' } }, 403) : undefined;
    const path = address.pathname;
    // New platforms can't create accounts with Accounts v1 any more (Stripe's answer on Dec 29, 2026).
    if (path === '/v1/accounts' && method === 'POST') return json({ error: { type: 'invalid_request_error', message: 'Stripe no longer recommends Accounts v1 for new Connect integrations. Use POST /v2/core/accounts instead.' } }, 400);
    if (path === '/v2/core/accounts' && method === 'POST') {
      if (!platform.connectReady) return json({ error: { type: 'invalid_request_error', code: 'connect_profile_not_submitted', message: 'Platform has not completed platform questionnaire and cannot create connected accounts.' } }, 400);
      if (!String(headers.get('Stripe-Version')).match(/^\d{4}-\d{2}-\d{2}\.\w+$/)) return json({ error: { type: 'invalid_request_error', message: 'Stripe-Version is required' } }, 400);
      next += 1;
      const created: FakeAccount = { id: `acct_center${next}`, charges_enabled: false, payouts_enabled: false, details_submitted: false, default_currency: 'usd', business_profile: { name: body.display_name }, metadata: { compass_center_id: body.metadata?.compass_center_id ?? '' }, requirements: { disabled_reason: 'requirements.past_due' } };
      accounts.set(created.id, created);
      // Accounts v2 answers in its own shape; v1 endpoints read the same account in the v1 shape.
      return remember({ id: created.id, object: 'v2.core.account', display_name: body.display_name, dashboard: body.dashboard, livemode: false });
    }
    const accountMatch = path.match(/^\/v1\/accounts\/(acct_\w+)$/);
    if (accountMatch) return noAccess(accountMatch[1]!) ?? (accounts.has(accountMatch[1]!) ? json(accounts.get(accountMatch[1]!)) : json({ error: { code: 'resource_missing' } }, 404));
    if (path === '/v1/account_links') return noAccess(form.get('account')) ?? json({ url: `https://connect.stripe.com/setup/s/${form.get('account')}?return=${encodeURIComponent(form.get('return_url') ?? '')}` });
    if (path === '/v1/payment_intents' && method === 'POST') {
      const denied = noAccess(account);
      if (denied) return denied;
      next += 1;
      const intent: FakeIntent = { id: `pi_${next}`, status: 'requires_payment_method', amount: Number(form.get('amount')), amount_received: 0, currency: form.get('currency') ?? '', client_secret: `pi_${next}_secret_abc`, metadata: { compass_center_id: form.get('metadata[compass_center_id]') ?? '', compass_invoice_id: form.get('metadata[compass_invoice_id]') ?? '' }, account: account ?? '', ...(form.get('application_fee_amount') ? { application_fee_amount: Number(form.get('application_fee_amount')) } : {}) };
      intents.set(intent.id, intent);
      return remember(intent);
    }
    const intentMatch = path.match(/^\/v1\/payment_intents\/(pi_\w+)$/);
    if (intentMatch) {
      const denied = noAccess(account);
      if (denied) return denied;
      const intent = intents.get(intentMatch[1]!);
      // A PaymentIntent lives on its connected account only.
      if (!intent || intent.account !== account) return json({ error: { code: 'resource_missing' } }, 404);
      if (method === 'POST' && form.get('amount')) intent.amount = Number(form.get('amount'));
      const charge = intent.status === 'succeeded' ? { id: `ch_${intent.id}`, receipt_url: `https://pay.stripe.com/receipts/${intent.id}`, payment_method_details: { card: { brand: 'visa', last4: '4242' } } } : null;
      return json({ ...intent, latest_charge: address.searchParams.get('expand[]') === 'latest_charge' ? charge : charge?.id ?? null });
    }
    return json({ error: { code: 'not_found' } }, 404);
  });
  return {
    fetchMock, calls, accounts, intents, revoked, platform,
    /** The director finished Stripe's setup and Stripe turned on charges. */
    finishSetup(id: string) { Object.assign(accounts.get(id)!, { charges_enabled: true, payouts_enabled: true, details_submitted: true, business_profile: { name: 'Scotts Learning Center' }, requirements: { disabled_reason: null } }); },
    /** Stripe.js confirmed the card in the family's browser. */
    succeed(id: string) { const intent = intents.get(id)!; Object.assign(intent, { status: 'succeeded', amount_received: intent.amount }); },
  };
}

function setup(options: { /** basis points */ fee?: number; platform?: PaymentService; withSquare?: boolean } = {}) {
  const stripe = fakeStripe();
  const data = createMemoryCenters();
  const stripeConnect = createStripeConnect({ ...config, feeBasisPoints: options.fee ?? 0 }, stripe.fetchMock as unknown as typeof fetch);
  const squareConnect = options.withSquare ? createSquareConnect({ applicationId: 'sandbox-sq0idb-platform', applicationSecret: 'secret', environment: 'sandbox', tokenKey: Buffer.alloc(32, 3), feeBasisPoints: 0 }, vi.fn() as unknown as typeof fetch) : undefined;
  const { app } = createApp(undefined, createThinkificShop({}), { data, stripeConnect, squareConnect, payments: options.platform, appUrl: 'https://www.childcarecompass.net' });
  return { app, data, stripe };
}

async function login(app: ReturnType<typeof setup>['app'], email: string) {
  return (await request(app).post('/api/auth/login').send({ email, password: 'demo123' })).body.token as string;
}

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A director adds Stripe and finishes Stripe's setup; answers the new account's ID. */
async function addStripe(context: ReturnType<typeof setup>, director: string) {
  const started = await request(context.app).post('/api/stripe/connect').set(as(director));
  expect(started.status).toBe(200);
  const accountId = [...context.stripe.accounts.keys()].at(-1)!;
  context.stripe.finishSetup(accountId);
  const refreshed = await request(context.app).post('/api/stripe/connection/refresh').set(as(director));
  expect(refreshed.body.status).toBe('connected');
  return accountId;
}

function signed(body: unknown, secret = config.webhookSecret!, at = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  return { raw, header: `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${raw}`).digest('hex')}` };
}

describe('Add Stripe configuration', () => {
  it('stays off until both keys are set, and both keys must be the same mode', () => {
    expect(readStripeConnectConfig({})).toBeNull();
    expect(() => readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a' })).toThrow(/STRIPE_PUBLISHABLE_KEY/);
    expect(() => readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_live_b' })).toThrow(/pk_test_/);
    expect(() => readStripeConnectConfig({ STRIPE_SECRET_KEY: 'pk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_test_b' })).toThrow(/secret key/);
    expect(() => readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_test_b', STRIPE_WEBHOOK_SECRET: 'nope' })).toThrow(/whsec_/);
    expect(() => readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_test_b', STRIPE_PLATFORM_FEE_PERCENT: '20' })).toThrow();
    expect(readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_test_b' })).toMatchObject({ mode: 'test', feeBasisPoints: 0, webhookSecret: undefined, accountCountry: 'US' });
    expect(readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_test_b', STRIPE_ACCOUNT_COUNTRY: 'ca' })?.accountCountry).toBe('CA');
    expect(() => readStripeConnectConfig({ STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PUBLISHABLE_KEY: 'pk_test_b', STRIPE_ACCOUNT_COUNTRY: 'Canada' })).toThrow(/two-letter/);
    expect(readStripeConnectConfig({ STRIPE_SECRET_KEY: 'rk_live_a', STRIPE_PUBLISHABLE_KEY: 'pk_live_b', STRIPE_PLATFORM_FEE_PERCENT: '1.5', STRIPE_WEBHOOK_SECRET: 'whsec_x' })).toMatchObject({ mode: 'live', feeBasisPoints: 150, webhookSecret: 'whsec_x' });
  });

  it('is hidden from the dashboard and its routes answer 404 while off', async () => {
    resetDemoStore();
    const { app } = createApp(undefined, createThinkificShop({}), { data: createMemoryCenters(), stripeConnect: undefined, squareConnect: undefined, payments: undefined });
    const director = await login(app, 'admin@compass.demo');
    expect((await request(app).get('/api/dashboard').set(as(director))).body.stripeConnect).toBeUndefined();
    expect((await request(app).post('/api/stripe/connect').set(as(director))).status).toBe(404);
    // No webhook either: the request falls through to the signed-in routes.
    expect((await request(app).post('/api/stripe/webhook').send('{}')).status).toBe(401);
  });

  it('blanks out IDs and keys in Stripe’s messages before logging them', () => {
    expect(logSafe('No such account: acct_1AbC; key sk_test_51xyz and pi_3Q')).toBe('No such account: acct_…; key sk_… and pi_…');
  });

  it('checks Stripe webhook signatures, with a five-minute window', () => {
    const { raw, header } = signed({ id: 'evt_1' });
    expect(verifyStripeSignature(Buffer.from(raw), header, 'whsec_test')).toBe(true);
    expect(verifyStripeSignature(Buffer.from(raw), header, 'whsec_other')).toBe(false);
    expect(verifyStripeSignature(Buffer.from(`${raw} `), header, 'whsec_test')).toBe(false);
    expect(verifyStripeSignature(Buffer.from(raw), signed({ id: 'evt_1' }, 'whsec_test', Math.floor(Date.now() / 1000) - 600).header, 'whsec_test')).toBe(false);
    expect(verifyStripeSignature(Buffer.from(raw), undefined, 'whsec_test')).toBe(false);
  });
});

describe('Add Stripe', () => {
  beforeEach(() => resetDemoStore());

  it('creates the center’s own Stripe account, and families pay straight into it', async () => {
    const platform: PaymentService = { info: { provider: 'square', environment: 'sandbox', applicationId: 'sandbox-sq0idb-platform', locationId: 'LOC_PLATFORM', currency: 'USD' }, charge: vi.fn(async (_r: ChargeRequest): Promise<ChargeResult> => ({ paymentId: 'WRONG', status: 'COMPLETED' })) };
    const context = setup({ platform });
    const { app, stripe } = context;
    const director = await login(app, 'admin@compass.demo');
    expect((await request(app).get('/api/dashboard').set(as(director))).body.stripeConnect).toEqual({ mode: 'test' });

    const started = await request(app).post('/api/stripe/connect').set(as(director));
    expect(started.status).toBe(200);
    expect(started.body.url).toMatch(/^https:\/\/connect\.stripe\.com\/setup\/s\/acct_center1/);
    expect(stripe.calls.some(call => call.path === '/v1/accounts' && call.method === 'POST')).toBe(false);
    const create = stripe.calls.find(call => call.path === '/v2/core/accounts')!;
    // Stripe handles pricing: Stripe collects its fees from the center and owns losses, and the center has the full Stripe Dashboard.
    expect(create.body).toEqual({
      display_name: 'Bright Path Learning Center', dashboard: 'full', identity: { country: 'US' },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
      metadata: { compass_center_id: 'center-1' },
    });
    expect(create.version).toMatch(/^2026-12-16\./);
    const link = stripe.calls.find(call => call.path === '/v1/account_links')!;
    expect(Object.fromEntries(link.form)).toMatchObject({ account: 'acct_center1', type: 'account_onboarding', return_url: 'https://www.childcarecompass.net/?stripe=return', refresh_url: 'https://www.childcarecompass.net/?stripe=refresh' });

    // Setup not finished: no card payments yet, and never into the platform's account.
    const waiting = await request(app).get('/api/dashboard').set(as(director));
    expect(waiting.body.center.stripeConnection).toMatchObject({ status: 'onboarding', accountId: 'acct_center1', mode: 'test', createdBy: 'Sarah Johnson', businessName: 'Bright Path Learning Center' });
    expect(waiting.body.payments).toBeUndefined();
    // Pressing again goes back to setup with the same account.
    await request(app).post('/api/stripe/connect').set(as(director));
    expect(stripe.accounts.size).toBe(1);

    stripe.finishSetup('acct_center1');
    const refreshed = await request(app).post('/api/stripe/connection/refresh').set(as(director));
    expect(refreshed.body).toMatchObject({ status: 'connected', businessName: 'Scotts Learning Center', currency: 'USD', payoutsEnabled: true });
    expect(refreshed.body.disabledReason).toBeUndefined();

    const parent = await login(app, 'parent@compass.demo');
    const family = await request(app).get('/api/dashboard').set(as(parent));
    expect(family.body.payments).toEqual({ provider: 'stripe', mode: 'test', publishableKey: 'pk_test_platform', accountId: 'acct_center1', currency: 'USD' });
    expect(family.body.center.stripeConnection).toBeUndefined();
    expect(family.body.stripeConnect).toBeUndefined();
    const teacher = await login(app, 'teacher@compass.demo');
    const staffView = (await request(app).get('/api/dashboard').set(as(teacher))).body;
    expect(staffView.center.stripeConnection).toBeUndefined();
    expect(staffView.payments).toBeUndefined();
    expect(JSON.stringify(family.body)).not.toContain('sk_test');

    const intent = await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' });
    expect(intent.status).toBe(200);
    expect(intent.body).toMatchObject({ clientSecret: 'pi_2_secret_abc', paymentIntentId: 'pi_2', amount: 124000 });
    const made = stripe.calls.find(call => call.path === '/v1/payment_intents')!;
    expect(made.account).toBe('acct_center1');
    expect(Object.fromEntries(made.form)).toMatchObject({ amount: '124000', currency: 'usd', 'payment_method_types[]': 'card', 'metadata[compass_invoice_id]': 'invoice-1', 'metadata[compass_center_id]': 'center-1' });
    expect(made.form.get('application_fee_amount')).toBeNull();

    // Opening the form again picks the same payment back up: one invoice, one charge.
    const again = await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0002' });
    expect(again.body.paymentIntentId).toBe('pi_2');
    expect(stripe.calls.filter(call => call.path === '/v1/payment_intents' && call.method === 'POST')).toHaveLength(1);

    // Until Stripe says it succeeded, the invoice isn't paid.
    const early = await request(app).post('/api/invoices/invoice-1/stripe/confirm').set(as(parent)).send({ paymentIntentId: 'pi_2' });
    expect(early.status).toBe(402);
    stripe.succeed('pi_2');
    const paid = await request(app).post('/api/invoices/invoice-1/stripe/confirm').set(as(parent)).send({ paymentIntentId: 'pi_2' });
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ status: 'paid', method: 'Visa •••• 4242 (Stripe)', reference: 'pi_2', receiptUrl: 'https://pay.stripe.com/receipts/pi_2' });
    expect((await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0003' })).status).toBe(409);
    expect(platform.charge).not.toHaveBeenCalled();
    // The Square route won't charge a Stripe center's invoice into the platform account.
    expect((await request(app).post('/api/invoices/invoice-5/pay').set(as(director)).send({ sourceId: 'cnon:ok', idempotencyKey: 'pay-key-0001' })).status).toBe(409);
  });

  it('says Stripe turned the setup down (not that it was unreachable) and logs Stripe’s reason', async () => {
    const context = setup();
    context.stripe.platform.connectReady = false;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const director = await login(context.app, 'admin@compass.demo');
    const refused = await request(context.app).post('/api/stripe/connect').set(as(director));
    expect(refused.status).toBe(502);
    expect(refused.body.error).toBe('stripe_refused');
    expect(refused.body.message).toMatch(/turned down/);
    expect(logged.mock.calls.flat().join(' ')).toMatch(/connect_profile_not_submitted.*platform questionnaire/);
    logged.mockRestore();
    expect((await request(context.app).get('/api/dashboard').set(as(director))).body.center.stripeConnection).toBeUndefined();
  });

  it('only lets directors add Stripe, and checks the payment belongs to the invoice', async () => {
    const context = setup();
    const { app, stripe } = context;
    for (const email of ['teacher@compass.demo', 'parent@compass.demo']) {
      expect((await request(app).post('/api/stripe/connect').set(as(await login(app, email)))).status).toBe(403);
    }
    const director = await login(app, 'admin@compass.demo');
    await addStripe(context, director);
    const teacher = await login(app, 'teacher@compass.demo');
    expect((await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(teacher)).send({ idempotencyKey: 'form-key-0001' })).status).toBe(403);
    const parent = await login(app, 'parent@compass.demo');
    // Another family's invoice isn't theirs to pay.
    expect((await request(app).post('/api/invoices/invoice-3/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' })).status).toBe(404);
    await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' });
    expect((await request(app).post('/api/invoices/invoice-1/stripe/confirm').set(as(parent)).send({ paymentIntentId: 'pi_other' })).status).toBe(404);
    // A succeeded payment for another invoice can't pay this one.
    const intent = [...stripe.intents.values()][0]!;
    expect(applyIntent({ ...store().invoices[0]!, id: 'invoice-x', stripePayment: { intentId: intent.id, accountId: 'acct_center1' } }, 'acct_center1', { ...intent, status: 'succeeded', amount_received: intent.amount })).toBe('mismatch');
  });

  it('adds the platform fee only when it is set', async () => {
    const context = setup({ fee: 100 });
    const director = await login(context.app, 'admin@compass.demo');
    await addStripe(context, director);
    const parent = await login(context.app, 'parent@compass.demo');
    await request(context.app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' });
    expect(context.stripe.calls.find(call => call.path === '/v1/payment_intents')!.form.get('application_fee_amount')).toBe('1240');
  });

  it('marks invoices paid from Stripe’s signed webhook, and keeps the account’s status current', async () => {
    const context = setup();
    const { app, stripe } = context;
    const director = await login(app, 'admin@compass.demo');
    const accountId = await addStripe(context, director);
    const parent = await login(app, 'parent@compass.demo');
    const { body } = await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' });
    stripe.succeed(body.paymentIntentId);

    const event = { id: 'evt_1', type: 'payment_intent.succeeded', account: accountId, livemode: false, data: { object: { id: body.paymentIntentId, metadata: { compass_center_id: 'center-1', compass_invoice_id: 'invoice-1' } } } };
    const unsigned = await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').send(JSON.stringify(event));
    expect(unsigned.status).toBe(400);
    const otherMode = signed({ ...event, livemode: true });
    expect((await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', otherMode.header).send(otherMode.raw)).body.result).toBe('other_mode');
    // An event naming another account can't pay this center's invoice.
    const wrongAccount = signed({ ...event, account: 'acct_someone_else' });
    expect((await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', wrongAccount.header).send(wrongAccount.raw)).body.result).toBe('ignored');
    const good = signed(event);
    const delivered = await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', good.header).send(good.raw);
    expect(delivered.body).toEqual({ received: true, result: 'paid' });
    const invoices = (await request(app).get('/api/dashboard').set(as(director))).body.invoices;
    expect(invoices.find((item: { id: string }) => item.id === 'invoice-1')).toMatchObject({ status: 'paid', method: 'Visa •••• 4242 (Stripe)' });
    // Stripe retries: a second delivery changes nothing.
    expect((await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', good.header).send(good.raw)).body.result).toBe('already_paid');

    const update = signed({ id: 'evt_2', type: 'account.updated', account: accountId, livemode: false, data: { object: { id: accountId, charges_enabled: false, details_submitted: true, metadata: { compass_center_id: 'center-1' }, requirements: { disabled_reason: 'requirements.past_due' } } } });
    expect((await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', update.header).send(update.raw)).body.result).toBe('updated');
    const after = (await request(app).get('/api/dashboard').set(as(director))).body;
    expect(after.center.stripeConnection).toMatchObject({ status: 'pending', disabledReason: 'requirements.past_due' });
    expect(after.payments).toBeUndefined();
  });

  it('turns off and back on with the same account, and replaces one Stripe no longer allows', async () => {
    const context = setup();
    const { app, stripe } = context;
    const director = await login(app, 'admin@compass.demo');
    const accountId = await addStripe(context, director);
    expect((await request(app).delete('/api/stripe/connection').set(as(director))).status).toBe(200);
    const off = (await request(app).get('/api/dashboard').set(as(director))).body;
    expect(off.center.stripeConnection.status).toBe('off');
    expect(off.payments).toBeUndefined();
    // On again: the same account, already able to take cards, so no setup pages.
    const on = await request(app).post('/api/stripe/connect').set(as(director));
    expect(on.body).toMatchObject({ connected: true, connection: { status: 'connected', accountId } });
    expect(stripe.accounts.size).toBe(1);

    // The center disconnected Child Care Compass in Stripe: a family payment finds out and pauses Stripe.
    stripe.revoked.add(accountId);
    const parent = await login(app, 'parent@compass.demo');
    const paused = await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' });
    expect(paused.status).toBe(503);
    expect((await request(app).get('/api/dashboard').set(as(director))).body.center.stripeConnection.status).toBe('needs_reconnect');
    const replaced = await request(app).post('/api/stripe/connect').set(as(director));
    expect(replaced.body.url).toContain('acct_center2');
    expect(stripe.accounts.size).toBe(2);
    const keys = stripe.calls.filter(call => call.path === '/v2/core/accounts').map(call => call.idempotencyKey);
    expect(keys).toEqual(['compass-account-center-1-test-first', `compass-account-center-1-test-${accountId}`]);
  });

  it('lets a center with both Square and Stripe choose where families pay', async () => {
    const context = setup({ withSquare: true });
    const { app, data } = context;
    const director = await login(app, 'admin@compass.demo');
    await data.withCenter('center-1', () => {
      store().center.squareConnection = { status: 'connected', merchantId: 'MERCHANT', businessName: 'Scotts', locationId: 'LOC_SCOTTS', locationName: 'Main', currency: 'USD', locations: [], connectedAt: '2026-12-01T00:00:00.000Z', connectedBy: 'Sarah Johnson' };
    });
    expect((await request(app).put('/api/payments/provider').set(as(director)).send({ provider: 'stripe' })).status).toBe(409);
    await addStripe(context, director);
    // Square was connected first, so families keep paying through Square until the director switches.
    const parent = await login(app, 'parent@compass.demo');
    expect((await request(app).get('/api/dashboard').set(as(parent))).body.payments.provider).toBe('square');
    expect((await request(app).post('/api/invoices/invoice-1/stripe/intent').set(as(parent)).send({ idempotencyKey: 'form-key-0001' })).status).toBe(503);
    expect((await request(app).put('/api/payments/provider').set(as(parent)).send({ provider: 'stripe' })).status).toBe(403);
    expect((await request(app).put('/api/payments/provider').set(as(director)).send({ provider: 'stripe' })).body).toEqual({ provider: 'stripe' });
    expect((await request(app).get('/api/dashboard').set(as(parent))).body.payments.provider).toBe('stripe');
    expect((await request(app).post('/api/invoices/invoice-1/pay').set(as(parent)).send({ sourceId: 'cnon:ok', idempotencyKey: 'pay-key-0001' })).body.error).toBe('use_stripe');
    // Stripe turned off: back to the center's Square.
    await request(app).delete('/api/stripe/connection').set(as(director));
    expect((await request(app).get('/api/dashboard').set(as(parent))).body.payments.provider).toBe('square');
  });
});

describe('cardRouting', () => {
  const stripe = createStripeConnect(config, vi.fn() as unknown as typeof fetch);
  const center = { id: 'c', name: 'C', address: '', phone: '', license: '', capacity: 1, autoWeeklyBilling: false };
  const square = { status: 'connected' as const, merchantId: 'M', locationId: 'L', locations: [], connectedAt: '2026-12-02T00:00:00Z', connectedBy: 'D' };
  const stripeLink = { status: 'connected' as const, accountId: 'acct_1', mode: 'test' as const, createdAt: '2026-12-01T00:00:00Z', createdBy: 'D', connectedAt: '2026-12-01T00:00:00Z' };

  it('uses the one connected first, the director’s choice, and falls back to the center’s other account', () => {
    expect(cardRouting(center, true, stripe)).toEqual({ provider: undefined, ownLink: false, both: false });
    expect(cardRouting({ ...center, squareConnection: square, stripeConnection: stripeLink }, true, stripe)).toEqual({ provider: 'stripe', ownLink: true, both: true });
    expect(cardRouting({ ...center, squareConnection: square, stripeConnection: stripeLink, cardProvider: 'square' }, true, stripe).provider).toBe('square');
    expect(cardRouting({ ...center, squareConnection: { ...square, status: 'needs_reconnect' }, stripeConnection: stripeLink, cardProvider: 'square' }, true, stripe)).toEqual({ provider: 'stripe', ownLink: true, both: false });
    // A test account means nothing to a live server, and a turned-off one isn't the center's link any more.
    const live = createStripeConnect({ ...config, secretKey: 'sk_live_x', publishableKey: 'pk_live_x', mode: 'live' }, vi.fn() as unknown as typeof fetch);
    expect(cardRouting({ ...center, stripeConnection: stripeLink }, false, live)).toEqual({ provider: undefined, ownLink: false, both: false });
    expect(cardRouting({ ...center, stripeConnection: { ...stripeLink, status: 'off' } }, false, stripe)).toEqual({ provider: undefined, ownLink: false, both: false });
  });
});
