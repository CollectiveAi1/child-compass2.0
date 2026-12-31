import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { ADVANCED_REPORT_LIST, buildAdvancedReport, subscriptionLock, type CenterSubscription } from '@compass/shared';
import type { AdminAlerts, AlertMessage } from './alerts';
import { createApp } from './app';
import { createMemoryCenters } from './persistence';
import {
  createSquareSubscriptionsClient, readSubscriptionConfig, reconcileSubscription, verifySquareSignature,
  type SquareCard, type SquareCustomer, type SquareInvoice, type SquareSubscription, type SquareSubscriptionsClient,
} from './squareSubscriptions';
import { subscriptionIdOf } from './subscriptionRoutes';
import { resetDemoStore, store } from './store';
import { fakeIdentity } from './testing';
import { createThinkificShop } from './thinkific';

const shop = createThinkificShop({});
const WEBHOOK_URL = 'https://compass.test/api/square/webhook';
const SIGNATURE_KEY = 'test-signature-key';

const env = {
  SQUARE_ACCESS_TOKEN: 'sandbox-token', SQUARE_LOCATION_ID: 'LOC1', SQUARE_ENVIRONMENT: 'sandbox',
  SQUARE_WEBHOOK_SIGNATURE_KEY: SIGNATURE_KEY, SQUARE_WEBHOOK_URL: WEBHOOK_URL,
  SQUARE_PLAN_ESSENTIALS_ID: 'VAR_ESS, VAR_ESS_OLD', SQUARE_PLAN_PROFESSIONAL_ID: 'VAR_PRO',
  SQUARE_CHECKOUT_ESSENTIALS_URL: 'https://square.link/u/essentials', COMPASS_OPS_KEY: 'ops-key',
} as NodeJS.ProcessEnv;

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Square as a few maps: enough to drive every route the app calls. */
function fakeSquare() {
  const subscriptions = new Map<string, SquareSubscription>();
  const invoices = new Map<string, SquareInvoice>();
  const customers = new Map<string, SquareCustomer>();
  const cards = new Map<string, SquareCard>();
  const calls: string[] = [];
  let next = 1;
  const id = (prefix: string) => `${prefix}_${next++}`;
  const sub = (subscriptionId: string) => {
    const found = subscriptions.get(subscriptionId);
    if (!found) throw new Error(`no subscription ${subscriptionId}`);
    return found;
  };
  const client: SquareSubscriptionsClient = {
    async getSubscription(subscriptionId) { return subscriptions.get(subscriptionId) && structuredClone(subscriptions.get(subscriptionId)); },
    async getInvoice(invoiceId) { return invoices.get(invoiceId); },
    async getCustomer(customerId) { return customers.get(customerId); },
    async getCard(cardId) { return cards.get(cardId); },
    async listSubscriptions() { return [...subscriptions.values()]; },
    async swapPlan(subscriptionId, variationId) {
      calls.push(`swap ${subscriptionId} ${variationId}`);
      const found = sub(subscriptionId);
      found.actions = [...(found.actions ?? []), { id: id('action'), type: 'SWAP_PLAN', effective_date: found.charged_through_date, new_plan_variation_id: variationId }];
      return found;
    },
    async cancel(subscriptionId) {
      calls.push(`cancel ${subscriptionId}`);
      const found = sub(subscriptionId);
      found.canceled_date = found.charged_through_date;
      found.actions = [...(found.actions ?? []), { id: id('action'), type: 'CANCEL', effective_date: found.charged_through_date }];
      return found;
    },
    async deleteAction(subscriptionId, actionId) {
      calls.push(`delete-action ${subscriptionId} ${actionId}`);
      const found = sub(subscriptionId);
      const action = found.actions?.find(item => item.id === actionId);
      if (action?.type === 'CANCEL') delete found.canceled_date;
      found.actions = found.actions?.filter(item => item.id !== actionId);
      return found;
    },
    async replaceCard(subscription, sourceId) {
      calls.push(`card ${subscription.id} ${sourceId}`);
      const card = { id: id('card'), card_brand: 'MASTERCARD', last_4: '4444' };
      cards.set(card.id, card);
      sub(subscription.id).card_id = card.id;
      return card;
    },
    async checkoutLink(variationId, _plan, email, _idempotencyKey, redirectUrl) {
      calls.push(`checkout ${variationId} ${email}${redirectUrl ? ` then ${redirectUrl}` : ''}`);
      return `https://sandbox.square.link/u/${variationId}`;
    },
  };

  /** A subscriber who paid (or didn't) on Square's checkout. */
  function subscribe(options: { email: string; variation?: string; invoice?: string; company?: string; dueDate?: string }) {
    const customer: SquareCustomer = { id: id('customer'), email_address: options.email, given_name: 'Ada', family_name: 'Lane', ...(options.company ? { company_name: options.company } : {}) };
    customers.set(customer.id, customer);
    const card = { id: id('card'), card_brand: 'VISA', last_4: '1111' };
    cards.set(card.id, card);
    const invoice: SquareInvoice = { id: id('invoice'), status: options.invoice ?? 'PAID', public_url: 'https://squareup.test/pay-invoice/1', payment_requests: [{ due_date: options.dueDate ?? day(0) }] };
    invoices.set(invoice.id, invoice);
    const subscription: SquareSubscription = {
      id: id('sub'), location_id: 'LOC1', plan_variation_id: options.variation ?? 'VAR_ESS', customer_id: customer.id,
      start_date: day(0), charged_through_date: day(30), status: 'ACTIVE', invoice_ids: [invoice.id], card_id: card.id,
    };
    subscriptions.set(subscription.id, subscription);
    return { subscription, invoice, customer };
  }

  return { client, subscriptions, invoices, customers, calls, subscribe };
}

function setup(alerts?: AdminAlerts) {
  const auth = fakeIdentity();
  const data = createMemoryCenters();
  const square = fakeSquare();
  const config = readSubscriptionConfig(env)!;
  const events: { event: string; centerId: string }[] = [];
  const { app } = createApp((event, _payload, centerId) => { events.push({ event, centerId }); }, shop, {
    data, identity: auth.identity, demoLogin: false, openSignup: true, appUrl: 'https://compass.test', subscriptions: { config, client: square.client }, alerts,
  });
  return { app, data, square, config, events, ...auth };
}

const sign = (body: string, key = SIGNATURE_KEY) => createHmac('sha256', key).update(WEBHOOK_URL).update(body).digest('base64');
const event = (type: string, object: Record<string, unknown>) => JSON.stringify({ merchant_id: 'M1', type, event_id: `evt-${Math.random()}`, data: { type: type.split('.')[0], object } });

async function deliver(ctx: ReturnType<typeof setup>, body: string, signature = sign(body)) {
  return request(ctx.app).post('/api/square/webhook').set('Content-Type', 'application/json').set('x-square-hmacsha256-signature', signature).send(body);
}

const subscriptionEvent = (subscription: SquareSubscription, type = 'subscription.created') => event(type, { subscription: { id: subscription.id } });

/** The director of a center Square opened sets a password and signs in. */
async function signInDirector(ctx: ReturnType<typeof setup>, email: string) {
  const accepted = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor(email), password: 'correct horse battery' });
  expect(accepted.status).toBe(200);
  return accepted.body as { token: string; user: { id: string; centerId: string; role: string } };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function centerSubscription(ctx: ReturnType<typeof setup>, centerId: string): Promise<CenterSubscription | undefined> {
  return ctx.data.withCenter(centerId, () => store().center.subscription && { ...store().center.subscription! });
}

describe('subscription settings', () => {
  it('stays off with nothing set and names what a half setup is missing', () => {
    expect(readSubscriptionConfig({})).toBeNull();
    expect(() => readSubscriptionConfig({ SQUARE_WEBHOOK_SIGNATURE_KEY: 'k' })).toThrow(/SQUARE_ACCESS_TOKEN.*SQUARE_WEBHOOK_URL.*SQUARE_PLAN_ESSENTIALS_ID/);
    expect(() => readSubscriptionConfig({ ...env, SQUARE_WEBHOOK_URL: 'http://insecure.test/hook' })).toThrow(/https/);
    expect(() => readSubscriptionConfig({ ...env, SQUARE_PLAN_PROFESSIONAL_ID: 'VAR_ESS' })).toThrow(/both plans/);
  });

  it('reads every plan variation and the checkout links', () => {
    const config = readSubscriptionConfig(env)!;
    expect(config.variations.get('VAR_ESS_OLD')).toBe('essentials');
    expect(config.variations.get('VAR_PRO')).toBe('professional');
    expect(config.planVariation).toEqual({ essentials: 'VAR_ESS', professional: 'VAR_PRO' });
    expect(config.checkoutUrls).toEqual({ essentials: 'https://square.link/u/essentials' });
    expect(config.environment).toBe('sandbox');
  });
});

describe('Square webhook signature', () => {
  it('accepts Square’s signature and nothing else', () => {
    const body = '{"type":"subscription.created"}';
    expect(verifySquareSignature(body, sign(body), SIGNATURE_KEY, WEBHOOK_URL)).toBe(true);
    expect(verifySquareSignature(body, sign(body, 'other-key'), SIGNATURE_KEY, WEBHOOK_URL)).toBe(false);
    expect(verifySquareSignature(`${body} `, sign(body), SIGNATURE_KEY, WEBHOOK_URL)).toBe(false);
    expect(verifySquareSignature(body, undefined, SIGNATURE_KEY, WEBHOOK_URL)).toBe(false);
    expect(verifySquareSignature(body, sign(body), SIGNATURE_KEY, 'https://elsewhere.test/hook')).toBe(false);
  });

  it('finds the subscription in subscription and invoice events', () => {
    expect(subscriptionIdOf({ data: { object: { subscription: { id: 'sub_1' } } } })).toBe('sub_1');
    expect(subscriptionIdOf({ data: { object: { invoice: { id: 'inv_1', subscription_id: 'sub_2' } } } })).toBe('sub_2');
    expect(subscriptionIdOf({ data: { object: { invoice: { id: 'inv_1' } } } })).toBeUndefined();
    expect(subscriptionIdOf({})).toBeUndefined();
  });
});

describe('reading a subscription from Square', () => {
  const config = readSubscriptionConfig(env)!;
  const base: SquareSubscription = { id: 'sub_1', plan_variation_id: 'VAR_PRO', customer_id: 'c1', status: 'ACTIVE', charged_through_date: day(20) };

  it('ignores subscriptions to other Square products', () => {
    expect(reconcileSubscription(config, { ...base, plan_variation_id: 'SOMETHING_ELSE' }, undefined, undefined, undefined)).toEqual({ paid: false });
  });

  it('counts a paid invoice as verified payment', () => {
    const { subscription, paid } = reconcileSubscription(config, base, { id: 'i', status: 'PAID' }, { id: 'card', card_brand: 'VISA', last_4: '4242' }, undefined);
    expect(paid).toBe(true);
    expect(subscription).toMatchObject({ plan: 'professional', status: 'active', paidThrough: day(20), card: 'Visa •••• 4242' });
  });

  it('does not count an invoice that is still waiting for its charge', () => {
    expect(reconcileSubscription(config, base, { id: 'i', status: 'PAYMENT_PENDING', payment_requests: [{ due_date: day(0) }] }, undefined, undefined)).toMatchObject({ paid: false, subscription: { status: 'active' } });
    expect(reconcileSubscription(config, base, { id: 'i', status: 'SCHEDULED' }, undefined, undefined).subscription!.status).toBe('active');
  });

  it('marks a failed or overdue invoice past due with Square’s pay link', () => {
    const failed = reconcileSubscription(config, base, { id: 'i', status: 'FAILED', public_url: 'https://pay.test/i', payment_requests: [{ due_date: day(-3) }] }, undefined, undefined).subscription!;
    expect(failed).toMatchObject({ status: 'past_due', pastDueSince: day(-3), openInvoiceUrl: 'https://pay.test/i' });
    const overdue = reconcileSubscription(config, base, { id: 'i', status: 'UNPAID', payment_requests: [{ due_date: day(-1) }] }, undefined, undefined).subscription!;
    expect(overdue.status).toBe('past_due');
    const notYetDue = reconcileSubscription(config, base, { id: 'i', status: 'UNPAID', payment_requests: [{ due_date: day(2) }] }, undefined, undefined).subscription!;
    expect(notYetDue.status).toBe('active');
  });

  it('follows Square’s cancel, pause and scheduled changes', () => {
    expect(reconcileSubscription(config, { ...base, status: 'CANCELED' }, undefined, undefined, undefined).subscription!.status).toBe('canceled');
    expect(reconcileSubscription(config, { ...base, status: 'DEACTIVATED' }, undefined, undefined, undefined).subscription!.status).toBe('canceled');
    expect(reconcileSubscription(config, { ...base, status: 'PAUSED' }, undefined, undefined, undefined).subscription!.status).toBe('paused');
    const scheduled = reconcileSubscription(config, { ...base, canceled_date: day(20), actions: [{ id: 'a', type: 'SWAP_PLAN', effective_date: day(20), new_plan_variation_id: 'VAR_ESS' }] }, undefined, undefined, undefined).subscription!;
    expect(scheduled).toMatchObject({ status: 'active', cancelsOn: day(20), pendingPlan: 'essentials', pendingPlanOn: day(20) });
  });

  it('locks a past-due center only after the grace period', () => {
    const sub = (since: string): CenterSubscription => ({ plan: 'essentials', status: 'past_due', pastDueSince: since, squareSubscriptionId: 's', squareCustomerId: 'c', squareStatus: 'ACTIVE', updatedAt: '' });
    expect(subscriptionLock(sub(day(-5)))).toBeUndefined();
    expect(subscriptionLock(sub(day(-15)))).toBe('past_due');
    expect(subscriptionLock({ ...sub(day(0)), status: 'canceled' })).toBe('canceled');
    expect(subscriptionLock({ ...sub(day(0)), status: 'active' })).toBeUndefined();
  });
});

describe('Square HTTP client', () => {
  it('sends a subscription checkout with the plan variation and the director’s email', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ payment_link: { url: 'https://sandbox.square.link/u/x' } }), { status: 200 }));
    const client = createSquareSubscriptionsClient({ accessToken: 'tok', environment: 'sandbox', locationId: 'LOC1' }, fetchMock as unknown as typeof fetch);
    expect(await client.checkoutLink('VAR_PRO', { name: 'Professional', monthlyPrice: 14900 }, 'rae@oak.test', 'idem-123456', 'https://compass.test/?subscribed=1')).toBe('https://sandbox.square.link/u/x');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://connect.squareupsandbox.com/v2/online-checkout/payment-links');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body as string)).toMatchObject({
      quick_pay: { price_money: { amount: 14900, currency: 'USD' }, location_id: 'LOC1' },
      checkout_options: { subscription_plan_id: 'VAR_PRO', redirect_url: 'https://compass.test/?subscribed=1' }, pre_populated_data: { buyer_email: 'rae@oak.test' },
    });
  });

  it('turns Square errors into a message a director can read', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'CARD_DECLINED' }] }), { status: 400 }));
    const client = createSquareSubscriptionsClient({ accessToken: 'tok', environment: 'production', locationId: 'LOC1' }, fetchMock as unknown as typeof fetch);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(client.replaceCard({ id: 's', customer_id: 'c' }, 'cnon:x', 'idem-123456')).rejects.toMatchObject({ status: 402, code: 'CARD_DECLINED' });
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://connect.squareup.com/v2/cards');
  });

  it('reads a missing subscription as none', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }));
    const client = createSquareSubscriptionsClient({ accessToken: 'tok', environment: 'sandbox', locationId: 'LOC1' }, fetchMock as unknown as typeof fetch);
    expect(await client.getSubscription('nope')).toBeUndefined();
  });
});

describe('center subscriptions', () => {
  const previousSecret = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-that-is-not-the-demo-one'; });
  afterAll(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  beforeEach(() => resetDemoStore());

  it('turns away a webhook without Square’s signature', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    const body = subscriptionEvent(subscription);
    expect((await deliver(ctx, body, sign(body, 'wrong-key'))).status).toBe(401);
    expect((await deliver(ctx, body, '')).status).toBe(401);
    expect(ctx.events).toHaveLength(0);
  });

  it('opens a center on the paid plan and emails the director a login, once', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test', company: 'Sunny Days Learning', variation: 'VAR_PRO' });
    const first = await deliver(ctx, subscriptionEvent(subscription));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ok: true, result: 'opened' });
    // Exactly one login email, sent to the subscriber.
    expect(ctx.sent.filter(item => item.kind === 'invite')).toEqual([{ kind: 'invite', email: 'ada@sunny.test', redirectTo: 'https://compass.test/' }]);

    // Square sends several events for one checkout; none opens a second center or sends a second email.
    const again = await deliver(ctx, event('invoice.payment_made', { invoice: { id: subscription.invoice_ids![0], subscription_id: subscription.id } }));
    expect(again.body).toMatchObject({ result: 'updated', centerId: first.body.centerId });
    expect(ctx.sent.filter(item => item.kind === 'invite')).toHaveLength(1);

    const session = await signInDirector(ctx, 'ada@sunny.test');
    expect(session.user).toMatchObject({ role: 'admin', centerId: first.body.centerId });
    const view = await request(ctx.app).get('/api/subscription').set(auth(session.token));
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ available: true, enrolled: 0, limit: 200, subscription: { plan: 'professional', status: 'active', card: 'Visa •••• 1111', openedBySquare: true } });
    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(dashboard.body.center.name).toBe('Sunny Days Learning');
  });

  it('waits for payment before opening a center', async () => {
    const ctx = setup();
    const { subscription, invoice } = ctx.square.subscribe({ email: 'ada@sunny.test', invoice: 'PAYMENT_PENDING' });
    const waiting = await deliver(ctx, subscriptionEvent(subscription));
    expect(waiting.body).toMatchObject({ result: 'waiting_for_payment' });
    expect(ctx.sent).toHaveLength(0);
    invoice.status = 'PAID';
    const paid = await deliver(ctx, event('invoice.payment_made', { invoice: { id: invoice.id, subscription_id: subscription.id } }));
    expect(paid.body).toMatchObject({ result: 'opened' });
  });

  it('skips events that are not about a Compass plan', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test', variation: 'COFFEE_CLUB' });
    expect((await deliver(ctx, subscriptionEvent(subscription))).body).toMatchObject({ result: 'not_ours' });
    expect((await deliver(ctx, event('payment.created', { payment: { id: 'p1' } }))).body).toMatchObject({ result: 'ignored' });
  });

  it('keeps a subscriber whose email already has an account from taking it over', async () => {
    const ctx = setup();
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'ada@sunny.test' });
    await signInDirector(ctx, 'ada@sunny.test');
    const { subscription } = ctx.square.subscribe({ email: 'someone-else@sunny.test' });
    // A second, unrelated subscriber is fine…
    expect((await deliver(ctx, subscriptionEvent(subscription))).body.result).toBe('opened');
    // …and one whose email already signs in somewhere gets a center with a note for support, not a login.
    const taken = ctx.square.subscribe({ email: 'ada@sunny.test' });
    const outcome = await deliver(ctx, subscriptionEvent(taken.subscription));
    expect(outcome.body.result).toBe('opened');
    const sub = await centerSubscription(ctx, outcome.body.centerId);
    expect(sub?.setupIssue).toMatch(/already signs in/);
    expect(sub?.welcomeSentAt).toBeUndefined();
  });

  it('joins a checkout started in the app to the director’s own center', async () => {
    const ctx = setup();
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak Tree', name: 'Rae', email: 'rae@oak.test' });
    const session = await signInDirector(ctx, 'rae@oak.test');
    const checkout = await request(ctx.app).post('/api/subscription/checkout').set(auth(session.token)).send({ plan: 'essentials' });
    expect(checkout.status).toBe(200);
    expect(checkout.body).toEqual({ url: 'https://sandbox.square.link/u/VAR_ESS', email: 'rae@oak.test' });
    expect(ctx.square.calls).toContain('checkout VAR_ESS rae@oak.test');

    const { subscription } = ctx.square.subscribe({ email: 'RAE@oak.test' });
    const outcome = await deliver(ctx, subscriptionEvent(subscription));
    expect(outcome.body).toMatchObject({ result: 'linked', centerId: session.user.centerId });
    const view = await request(ctx.app).get('/api/subscription').set(auth(session.token));
    expect(view.body.subscription).toMatchObject({ plan: 'essentials', status: 'active' });
    expect(view.body.subscription.openedBySquare).toBeUndefined();
    // A center that already pays can't start a second subscription.
    expect((await request(ctx.app).post('/api/subscription/checkout').set(auth(session.token)).send({ plan: 'professional' })).status).toBe(409);
  });

  it('holds enrollment to the plan’s limit until the director upgrades', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    const opened = await deliver(ctx, subscriptionEvent(subscription));
    const centerId = opened.body.centerId as string;
    const session = await signInDirector(ctx, 'ada@sunny.test');
    await ctx.data.withCenter(centerId, () => {
      store().classrooms.push({ id: 'room-1', centerId, name: 'Bluebirds', ageGroup: 'Preschool', capacity: 200, ratio: '1:10', teacherIds: [], color: '#000', rates: { registrationFee: 0 } } as never);
      for (let i = 0; i < 75; i += 1) store().children.push({ id: `kid-${i}`, centerId, classroomId: 'room-1', firstName: 'Kid', lastName: String(i) } as never);
    });
    const child = { firstName: 'One', lastName: 'More', birthday: '2022-01-01', classroomId: 'room-1' };
    const blocked = await request(ctx.app).post('/api/children').set(auth(session.token)).send(child);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/Essentials plan covers up to 75/);

    // A downgrade below what's enrolled is refused; an upgrade raises the limit right away.
    const upgrade = await request(ctx.app).post('/api/subscription/plan').set(auth(session.token)).send({ plan: 'professional' });
    expect(upgrade.status).toBe(200);
    expect(ctx.square.calls).toContain(`swap ${subscription.id} VAR_PRO`);
    expect(upgrade.body).toMatchObject({ limit: 200, subscription: { plan: 'essentials', pendingPlan: 'professional' } });
    expect((await request(ctx.app).post('/api/children').set(auth(session.token)).send(child)).status).toBe(201);
    expect((await request(ctx.app).post('/api/subscription/plan').set(auth(session.token)).send({ plan: 'essentials' })).status).toBe(409);
  });

  it('cancels at the end of the paid month and takes a cancellation back', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    await deliver(ctx, subscriptionEvent(subscription));
    const session = await signInDirector(ctx, 'ada@sunny.test');
    const canceled = await request(ctx.app).post('/api/subscription/cancel').set(auth(session.token));
    expect(canceled.status).toBe(200);
    expect(canceled.body.subscription).toMatchObject({ status: 'active', cancelsOn: day(30) });
    const resumed = await request(ctx.app).post('/api/subscription/resume').set(auth(session.token));
    expect(resumed.status).toBe(200);
    expect(resumed.body.subscription.cancelsOn).toBeUndefined();
    expect(ctx.square.calls.filter(call => call.startsWith('cancel') || call.startsWith('delete-action'))).toHaveLength(2);
  });

  it('saves a new card for the monthly charge', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    await deliver(ctx, subscriptionEvent(subscription));
    const session = await signInDirector(ctx, 'ada@sunny.test');
    const response = await request(ctx.app).post('/api/subscription/card').set(auth(session.token)).send({ sourceId: 'cnon:card-nonce-ok', idempotencyKey: 'idem-12345678' });
    expect(response.status).toBe(200);
    expect(response.body.subscription.card).toBe('Mastercard •••• 4444');
  });

  it('pauses a center whose payment failed after the grace period, except for its director’s billing', async () => {
    const ctx = setup();
    const { subscription, invoice } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    const opened = await deliver(ctx, subscriptionEvent(subscription));
    const session = await signInDirector(ctx, 'ada@sunny.test');

    // Square's monthly charge fails: still usable during the grace period.
    invoice.status = 'FAILED';
    invoice.payment_requests = [{ due_date: day(-3) }];
    await deliver(ctx, event('invoice.scheduled_charge_failed', { invoice: { id: invoice.id, subscription_id: subscription.id } }));
    let view = await request(ctx.app).get('/api/subscription').set(auth(session.token));
    expect(view.body.subscription).toMatchObject({ status: 'past_due', openInvoiceUrl: 'https://squareup.test/pay-invoice/1' });
    expect(view.body.lock).toBeUndefined();

    // Past the grace period: changes stop, reading and billing still work for the director.
    invoice.payment_requests = [{ due_date: day(-20) }];
    await deliver(ctx, event('invoice.updated', { invoice: { id: invoice.id, subscription_id: subscription.id } }));
    view = await request(ctx.app).get('/api/subscription').set(auth(session.token));
    expect(view.body.lock).toBe('past_due');
    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.lock).toBe('past_due');
    const blocked = await request(ctx.app).post('/api/children').set(auth(session.token)).send({ firstName: 'A', lastName: 'B', birthday: '2022-01-01', classroomId: 'x' });
    expect(blocked.status).toBe(402);
    expect(blocked.body.error).toBe('subscription_inactive');

    // Paying Square's invoice brings the center straight back.
    invoice.status = 'PAID';
    await deliver(ctx, event('invoice.payment_made', { invoice: { id: invoice.id, subscription_id: subscription.id } }));
    view = await request(ctx.app).get('/api/subscription').set(auth(session.token));
    expect(view.body.lock).toBeUndefined();
    expect(view.body.subscription.status).toBe('active');
    expect(opened.body.centerId).toBe(session.user.centerId);
  });

  it('keeps billing to directors', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    await deliver(ctx, subscriptionEvent(subscription));
    const director = await signInDirector(ctx, 'ada@sunny.test');
    expect((await request(ctx.app).post('/api/staff').set(auth(director.token)).send({ name: 'Tess Park', email: 'tess@sunny.test' })).status).toBe(201);
    const teacher = await signInDirector(ctx, 'tess@sunny.test');
    expect((await request(ctx.app).get('/api/subscription').set(auth(teacher.token))).status).toBe(403);
    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(teacher.token));
    expect(dashboard.body.center.subscription).toBeUndefined();
  });

  it('re-reads every subscription with the ops key, and hides the route without it', async () => {
    const ctx = setup();
    ctx.square.subscribe({ email: 'one@sunny.test' });
    ctx.square.subscribe({ email: 'two@sunny.test', invoice: 'PAYMENT_PENDING' });
    expect((await request(ctx.app).post('/api/square/sync')).status).toBe(404);
    expect((await request(ctx.app).post('/api/square/sync').set('x-compass-ops-key', 'wrong')).status).toBe(404);
    const synced = await request(ctx.app).post('/api/square/sync').set('x-compass-ops-key', 'ops-key');
    expect(synced.status).toBe(200);
    expect(synced.body).toEqual({ checked: 2, results: { opened: 1, waiting_for_payment: 1 } });
    const again = await request(ctx.app).post('/api/square/sync').set('x-compass-ops-key', 'ops-key');
    expect(again.body.results).toEqual({ updated: 1, waiting_for_payment: 1 });
  });

  it('offers the plans on the sign-in page and closes free sign-up', async () => {
    const auth = fakeIdentity();
    const { app } = createApp(undefined, shop, { data: createMemoryCenters(), identity: auth.identity, demoLogin: false, appUrl: 'https://compass.test', subscriptions: { config: readSubscriptionConfig(env)!, client: fakeSquare().client } });
    const config = await request(app).get('/api/auth/config');
    expect(config.body.signup).toBe(false);
    expect(config.body.plans).toEqual([expect.objectContaining({ id: 'essentials', monthlyPrice: 9900, childLimit: 75, checkoutUrl: 'https://square.link/u/essentials' })]);
    expect(config.body.subscribe).toEqual([
      expect.objectContaining({ id: 'essentials', monthlyPrice: 9900, childLimit: 75 }),
      expect.objectContaining({ id: 'professional', monthlyPrice: 17900, childLimit: 200 }),
    ]);
  });

  it('signs up a new center from the sign-in page and opens it, named as typed, only once Square says it paid', async () => {
    const ctx = setup();
    const signup = await request(ctx.app).post('/api/auth/subscribe').send({ plan: 'professional', centerName: '  Sunny Days Learning ', name: 'Ada Lane', email: 'ada@sunny.test' });
    expect(signup.status).toBe(200);
    expect(signup.body).toEqual({ url: 'https://sandbox.square.link/u/VAR_PRO' });
    expect(ctx.square.calls).toContain('checkout VAR_PRO ada@sunny.test then https://compass.test/?subscribed=1');
    // Nothing opens and no email goes out before the payment.
    expect(ctx.sent).toHaveLength(0);

    // Square's checkout collected other names; the center keeps the ones typed on the sign-in page.
    const { subscription, invoice } = ctx.square.subscribe({ email: 'Ada@Sunny.test', variation: 'VAR_PRO', invoice: 'PAYMENT_PENDING', company: 'Lane Holdings LLC' });
    expect((await deliver(ctx, subscriptionEvent(subscription))).body).toMatchObject({ result: 'waiting_for_payment' });
    expect(ctx.sent).toHaveLength(0);
    invoice.status = 'PAID';
    const opened = await deliver(ctx, event('invoice.payment_made', { invoice: { id: invoice.id, subscription_id: subscription.id } }));
    expect(opened.body).toMatchObject({ result: 'opened' });
    expect(ctx.sent.filter(item => item.kind === 'invite')).toEqual([{ kind: 'invite', email: 'Ada@Sunny.test', redirectTo: 'https://compass.test/' }]);

    const session = await signInDirector(ctx, 'Ada@Sunny.test');
    expect(session.user).toMatchObject({ role: 'admin', centerId: opened.body.centerId });
    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(dashboard.body.center.name).toBe('Sunny Days Learning');
    const view = await request(ctx.app).get('/api/subscription').set(auth(session.token));
    expect(view.body.subscription).toMatchObject({ plan: 'professional', status: 'active' });
    const director = await ctx.data.withCenter(opened.body.centerId, () => store().users.find(user => user.role === 'admin'));
    expect(director?.name).toBe('Ada Lane');
  });

  it('turns away a sign-up whose email already signs in, before any checkout', async () => {
    const ctx = setup();
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' });
    await signInDirector(ctx, 'rae@oak.test');
    const taken = await request(ctx.app).post('/api/auth/subscribe').send({ plan: 'essentials', centerName: 'Second Oak', name: 'Rae', email: 'RAE@oak.test' });
    expect(taken.status).toBe(409);
    expect(taken.body.message).toMatch(/already has a Child Care Compass account/);
    expect(ctx.square.calls.filter(call => call.startsWith('checkout'))).toHaveLength(0);
  });

  it('checks the sign-up form, and says plainly when signing up online isn’t open', async () => {
    const ctx = setup();
    const bad = await request(ctx.app).post('/api/auth/subscribe').send({ plan: 'gold', centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' });
    expect(bad.status).toBe(400);
    expect((await request(ctx.app).post('/api/auth/subscribe').send({ plan: 'essentials', centerName: 'Oak', name: 'Rae', email: 'not-an-email' })).body.message).toMatch(/valid email/);
    expect(ctx.square.calls.filter(call => call.startsWith('checkout'))).toHaveLength(0);

    const auth = fakeIdentity();
    const { app } = createApp(undefined, shop, { data: createMemoryCenters(), identity: auth.identity, demoLogin: false, openSignup: false, appUrl: 'https://compass.test', subscriptions: undefined });
    const closed = await request(app).post('/api/auth/subscribe').send({ plan: 'essentials', centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' });
    expect(closed.status).toBe(503);
    expect((await request(app).get('/api/auth/config')).body.subscribe).toBeUndefined();
  });

  it('says plainly when subscriptions aren’t set up', async () => {
    const auth = fakeIdentity();
    const { app } = createApp(undefined, shop, { data: createMemoryCenters(), identity: auth.identity, demoLogin: false, openSignup: true, appUrl: 'https://compass.test', subscriptions: undefined });
    expect((await request(app).post('/api/square/webhook').send('{}')).status).toBe(503);
  });

  it('keeps family card payments off once centers subscribe, unless turned on', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { SQUARE_APPLICATION_ID: 'sandbox-sq0idb-test', SQUARE_ACCESS_TOKEN: 'sandbox-token', SQUARE_LOCATION_ID: 'LOC1', SQUARE_ENVIRONMENT: 'sandbox' });
    try {
      const make = () => {
        const id = fakeIdentity();
        const config = readSubscriptionConfig({ ...env, SQUARE_APPLICATION_ID: 'sandbox-sq0idb-test' })!;
        const square = fakeSquare();
        const { app } = createApp(undefined, shop, { data: createMemoryCenters(), identity: id.identity, demoLogin: false, appUrl: 'https://compass.test', subscriptions: { config, client: square.client } });
        return { app, square, linkFor: id.linkFor };
      };
      const ctx = make();
      const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
      expect((await deliver(ctx as never, subscriptionEvent(subscription))).body.result).toBe('opened');
      const session = (await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('ada@sunny.test'), password: 'correct horse battery' })).body;
      expect((await request(ctx.app).get('/api/dashboard').set(auth(session.token))).body.payments).toBeUndefined();
      // The director can still save a subscription card with Square's form.
      expect((await request(ctx.app).get('/api/subscription').set(auth(session.token))).body.cardForm).toMatchObject({ applicationId: 'sandbox-sq0idb-test', locationId: 'LOC1' });

      process.env.SQUARE_FAMILY_PAYMENTS = 'on';
      const on = make();
      const second = on.square.subscribe({ email: 'bo@sunny.test' });
      expect((await deliver(on as never, subscriptionEvent(second.subscription))).body.result).toBe('opened');
      const other = (await request(on.app).post('/api/auth/accept').send({ accessToken: on.linkFor('bo@sunny.test'), password: 'correct horse battery' })).body;
      expect((await request(on.app).get('/api/dashboard').set(auth(other.token))).body.payments).toMatchObject({ provider: 'square' });
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});

/** Alerts kept in a list; `fail` makes every send throw. */
function fakeAlerts(fail = false) {
  const sent: AlertMessage[] = [];
  const alerts: AdminAlerts = {
    recipients: ['owner@compass.test'],
    async send(message) {
      if (fail) throw new Error('SMTP is down');
      sent.push(message);
    },
  };
  return { alerts, sent };
}

describe('new-center alerts', () => {
  const previousSecret = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-that-is-not-the-demo-one'; });
  afterAll(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  beforeEach(() => resetDemoStore());

  it('emails the admins once when a subscription opens a new center', async () => {
    const { alerts, sent } = fakeAlerts();
    const ctx = setup(alerts);
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test', company: 'Sunny Days Learning', variation: 'VAR_PRO' });
    expect((await deliver(ctx, subscriptionEvent(subscription))).body.result).toBe('opened');
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('New center: Sunny Days Learning (Professional)');
    expect(sent[0].text).toContain('Center: Sunny Days Learning');
    expect(sent[0].text).toContain('Plan: Professional ($179/month)');
    expect(sent[0].text).toContain('Director: Ada Lane');
    expect(sent[0].text).toContain('Director email: ada@sunny.test');
    expect(sent[0].text).toMatch(/Signed up: [A-Z][a-z]+ \d+, 20\d\d at \d+:\d\d [AP]M E[SD]T/);
    expect(sent[0].text).toContain('has been emailed a link to set a password');

    // Square's later events for the same checkout don't alert again.
    await deliver(ctx, event('invoice.payment_made', { invoice: { id: subscription.invoice_ids![0], subscription_id: subscription.id } }));
    await deliver(ctx, subscriptionEvent(subscription, 'subscription.updated'));
    expect(sent).toHaveLength(1);
  });

  it('opens the center and sends the welcome email even when the alert fails', async () => {
    const { alerts } = fakeAlerts(true);
    const ctx = setup(alerts);
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    const outcome = await deliver(ctx, subscriptionEvent(subscription));
    expect(outcome.status).toBe(200);
    expect(outcome.body.result).toBe('opened');
    expect(ctx.sent.filter(item => item.kind === 'invite')).toHaveLength(1);
    expect((await centerSubscription(ctx, outcome.body.centerId))?.welcomeSentAt).toBeTruthy();
  });

  it('says in the alert when the director’s login could not be sent', async () => {
    const { alerts, sent } = fakeAlerts();
    const ctx = setup(alerts);
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'ada@sunny.test' });
    await signInDirector(ctx, 'ada@sunny.test');
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    expect((await deliver(ctx, subscriptionEvent(subscription))).body.result).toBe('opened');
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/login email has not gone out yet\. .*already signs in to another/);
  });

  it('alerts when an existing center subscribes from the app', async () => {
    const { alerts, sent } = fakeAlerts();
    const ctx = setup(alerts);
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak Tree', name: 'Rae Moss', email: 'rae@oak.test' });
    const session = await signInDirector(ctx, 'rae@oak.test');
    await request(ctx.app).post('/api/subscription/checkout').set(auth(session.token)).send({ plan: 'essentials' });
    const { subscription } = ctx.square.subscribe({ email: 'rae@oak.test' });
    expect((await deliver(ctx, subscriptionEvent(subscription))).body.result).toBe('linked');
    expect(sent.map(item => item.subject)).toEqual(['Center subscribed: Oak Tree (Essentials)']);
    expect(sent[0].text).toContain('Director: Rae Moss');
  });

  it('alerts once per payment that could not open a center', async () => {
    const { alerts, sent } = fakeAlerts();
    const ctx = setup(alerts);
    const { subscription, customer } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    delete customer.email_address;
    expect((await deliver(ctx, subscriptionEvent(subscription))).body.result).toBe('no_email');
    expect(sent).toHaveLength(0);
    const paid = await deliver(ctx, event('invoice.payment_made', { invoice: { id: subscription.invoice_ids![0], subscription_id: subscription.id } }));
    expect(paid.body.result).toBe('no_email');
    expect(sent.map(item => item.subject)).toEqual(['Action needed: Square payment received, no center opened']);
    expect(sent[0].text).toContain(`Square subscription: ${subscription.id}`);
    expect(sent[0].text).toContain('has no email address');
  });

  it('sends a test alert only to the test address, and only with the ops key', async () => {
    const sentTo: string[][] = [];
    const alerts: AdminAlerts = { recipients: ['owner@compass.test'], async send(_message, to) { sentTo.push(to ?? this.recipients); } };
    const ctx = setup(alerts);
    const previous = process.env.COMPASS_ALERT_TEST_EMAIL;
    try {
      expect((await request(ctx.app).post('/api/ops/test-alert')).status).toBe(404);
      expect((await request(ctx.app).post('/api/ops/test-alert').set('x-compass-ops-key', 'wrong')).status).toBe(404);
      delete process.env.COMPASS_ALERT_TEST_EMAIL;
      expect((await request(ctx.app).post('/api/ops/test-alert').set('x-compass-ops-key', 'ops-key')).status).toBe(409);
      process.env.COMPASS_ALERT_TEST_EMAIL = 'me@compass.test';
      const sent = await request(ctx.app).post('/api/ops/test-alert').set('x-compass-ops-key', 'ops-key');
      expect(sent.status).toBe(200);
      expect(sent.body).toEqual({ sent: true, to: 'me@compass.test' });
      expect(sentTo).toEqual([['me@compass.test']]);
    } finally {
      if (previous === undefined) delete process.env.COMPASS_ALERT_TEST_EMAIL; else process.env.COMPASS_ALERT_TEST_EMAIL = previous;
    }
  });

  it('says why a test alert failed', async () => {
    const { alerts } = fakeAlerts(true);
    const ctx = setup(alerts);
    process.env.COMPASS_ALERT_TEST_EMAIL = 'me@compass.test';
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failed = await request(ctx.app).post('/api/ops/test-alert').set('x-compass-ops-key', 'ops-key');
      expect(failed.status).toBe(502);
      expect(failed.body).toEqual({ sent: false, error: 'SMTP is down', to: 'me@compass.test' });
    } finally {
      delete process.env.COMPASS_ALERT_TEST_EMAIL;
      error.mockRestore();
    }
  });

  it('sends nothing for a subscription still waiting for payment', async () => {
    const { alerts, sent } = fakeAlerts();
    const ctx = setup(alerts);
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test', invoice: 'PAYMENT_PENDING' });
    expect((await deliver(ctx, subscriptionEvent(subscription))).body.result).toBe('waiting_for_payment');
    expect(sent).toHaveLength(0);
  });
});

describe('plan features', () => {
  const previousSecret = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-that-is-not-the-demo-one'; });
  afterAll(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  beforeEach(() => resetDemoStore());

  it('keeps Professional’s reports, training and priority support from Essentials, on the server', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    await deliver(ctx, subscriptionEvent(subscription));
    const session = await signInDirector(ctx, 'ada@sunny.test');
    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(dashboard.body.access).toEqual({ plan: 'essentials', childLimit: 75, features: [] });
    expect(dashboard.body.support).toMatchObject({ priority: false });
    const report = await request(ctx.app).get('/api/reports/financial-performance').set(auth(session.token));
    expect(report.status).toBe(403);
    expect(report.body).toMatchObject({ error: 'plan_required', feature: 'advanced_reports' });
    expect((await request(ctx.app).get('/api/training').set(auth(session.token))).status).toBe(403);
    expect((await request(ctx.app).get('/api/reports/no-such-report').set(auth(session.token))).status).toBe(404);

    // An upgrade opens them right away, before Square bills the new price.
    const upgrade = await request(ctx.app).post('/api/subscription/plan').set(auth(session.token)).send({ plan: 'professional' });
    expect(upgrade.status, JSON.stringify(upgrade.body)).toBe(200);
    const upgraded = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(upgraded.body.access).toMatchObject({ plan: 'professional', childLimit: 200 });
    expect(upgraded.body.support.priority).toBe(true);
    for (const { id } of ADVANCED_REPORT_LIST) {
      const built = await request(ctx.app).get(`/api/reports/${id}`).set(auth(session.token));
      expect(built.status, id).toBe(200);
      expect(built.body.columns.length, id).toBeGreaterThan(0);
    }
    // This test app has no file storage, so there is nothing to download yet.
    expect((await request(ctx.app).get('/api/training').set(auth(session.token))).body).toEqual({ storage: false, resources: [] });
  });

  it('leaves centers without a plan unlimited unless COMPASS_UNSUBSCRIBED_PLAN=essentials', async () => {
    const ctx = setup();
    const opened = await request(ctx.app).post('/api/centers').send({ centerName: 'Oak Tree', name: 'Rae Oak', email: 'rae@oak.test' });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const session = await signInDirector(ctx, 'rae@oak.test');
    const centerId = session.user.centerId;
    await ctx.data.withCenter(centerId, () => {
      store().classrooms.push({ id: 'room-1', centerId, name: 'Bluebirds', ageRange: '3-4', capacity: 200, ratioLimit: 10, teacherIds: [], color: '#000', rates: { registrationFee: 0 } } as never);
      for (let i = 0; i < 75; i += 1) store().children.push({ id: `kid-${i}`, centerId, classroomId: 'room-1', firstName: 'Kid', lastName: String(i) } as never);
    });
    const child = { firstName: 'One', lastName: 'More', birthday: '2022-01-01', classroomId: 'room-1' };
    const before = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(before.body.access).toEqual({ features: ['advanced_reports', 'training', 'priority_support'] });
    expect((await request(ctx.app).post('/api/children').set(auth(session.token)).send(child)).status).toBe(201);

    process.env.COMPASS_UNSUBSCRIBED_PLAN = 'essentials';
    try {
      const blocked = await request(ctx.app).post('/api/children').set(auth(session.token)).send(child);
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toMatch(/without a plan can enroll up to 75/);
      expect((await request(ctx.app).get('/api/reports/enrollment-trends').set(auth(session.token))).status).toBe(403);

      // A test center listed in COMPASS_FULL_ACCESS_CENTERS keeps everything.
      process.env.COMPASS_FULL_ACCESS_CENTERS = ` other-center , ${centerId}`;
      expect((await request(ctx.app).post('/api/children').set(auth(session.token)).send(child)).status).toBe(201);
      expect((await request(ctx.app).get('/api/reports/enrollment-trends').set(auth(session.token))).status).toBe(200);
      expect((await request(ctx.app).get('/api/dashboard').set(auth(session.token))).body.access).toEqual({ features: ['advanced_reports', 'training', 'priority_support'] });
    } finally {
      delete process.env.COMPASS_UNSUBSCRIBED_PLAN;
      delete process.env.COMPASS_FULL_ACCESS_CENTERS;
    }
  });

  it('holds a listed test center to its plan once it subscribes', async () => {
    const ctx = setup();
    const { subscription } = ctx.square.subscribe({ email: 'ada@sunny.test' });
    const opened = await deliver(ctx, subscriptionEvent(subscription));
    const session = await signInDirector(ctx, 'ada@sunny.test');
    process.env.COMPASS_UNSUBSCRIBED_PLAN = 'essentials';
    process.env.COMPASS_FULL_ACCESS_CENTERS = String(opened.body.centerId);
    try {
      expect((await request(ctx.app).get('/api/dashboard').set(auth(session.token))).body.access).toEqual({ plan: 'essentials', childLimit: 75, features: [] });
      expect((await request(ctx.app).get('/api/reports/enrollment-trends').set(auth(session.token))).status).toBe(403);
    } finally {
      delete process.env.COMPASS_UNSUBSCRIBED_PLAN;
      delete process.env.COMPASS_FULL_ACCESS_CENTERS;
    }
  });

  it('builds every advanced report from the demo center with one cell per column', () => {
    const demo = resetDemoStore();
    for (const { id } of ADVANCED_REPORT_LIST) {
      const table = buildAdvancedReport(id, { ...demo, staff: demo.users.filter(user => user.role !== 'parent') });
      expect(table.title, id).toBeTruthy();
      for (const row of table.rows) expect(row, id).toHaveLength(table.columns.length);
    }
  });
});
