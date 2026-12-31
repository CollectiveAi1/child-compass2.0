import express, { type Express, type Request, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { CenterSubscription, PlanId, PlanOffer, SubscriptionView, User } from '@compass/shared';
import { PLAN_ORDER, PLANS, subscriptionLock } from '@compass/shared';
import { currentAccess } from './planAccess';
import { newCenterAlert, sendAlert, testAlert, trySendAlert, unopenedPaymentAlert } from './alerts';
import { allow, authenticate, hasPrivateSecret, type AuthRequest } from './auth';
import { asyncRoute, initials, rateLimit, uid, type AccountContext } from './accounts';
import { IdentityError } from './identity';
import { CenterNotFound } from './persistence';
import { createCenterStore, store, today } from './store';
import {
  centerNameFor, createSquareSubscriptionsClient, directorNameFor, readSubscriptionConfig, reconcileSubscription, SubscriptionError, verifySquareSignature,
  type SquareSubscription, type SquareSubscriptionsClient, type SubscriptionConfig,
} from './squareSubscriptions';

// Center subscriptions: the Square webhook that opens and updates centers, the
// sync that re-reads every subscription, and the director's Subscription page.

export interface SubscriptionService {
  config: SubscriptionConfig;
  client: SquareSubscriptionsClient;
}

export function createSubscriptionsFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): SubscriptionService | undefined {
  const config = readSubscriptionConfig(env);
  return config ? { config, client: createSquareSubscriptionsClient(config, fetchImpl) } : undefined;
}

/** Plans as the sign-in page and the Subscription page offer them. */
export const planOffers = (service: SubscriptionService | undefined): PlanOffer[] =>
  PLAN_ORDER.map(id => ({ ...PLANS[id], ...(service?.config.checkoutUrls[id] ? { checkoutUrl: service.config.checkoutUrls[id] } : {}) }));

type Send = (event: string, payload: unknown, centerId: string) => void;

export type SyncOutcome =
  | { result: 'updated' | 'opened' | 'linked'; centerId: string }
  | { result: 'waiting_for_payment' | 'not_ours' | 'not_found' | 'no_email' };

interface SquareState { square: SquareSubscription; invoice?: Awaited<ReturnType<SquareSubscriptionsClient['getInvoice']>>; card?: Awaited<ReturnType<SquareSubscriptionsClient['getCard']>> }

async function readSquareState(client: SquareSubscriptionsClient, subscriptionId: string): Promise<SquareState | undefined> {
  const square = await client.getSubscription(subscriptionId);
  if (!square) return undefined;
  const [invoice, card] = await Promise.all([
    square.invoice_ids?.[0] ? client.getInvoice(square.invoice_ids[0]) : undefined,
    square.card_id ? client.getCard(square.card_id) : undefined,
  ]);
  return { square, invoice, card };
}

/** Sets the center-in-scope's subscription from Square's state. */
function applyState(service: SubscriptionService, state: SquareState) {
  const center = store().center;
  const { subscription } = reconcileSubscription(service.config, state.square, state.invoice, state.card, center.subscription);
  if (subscription) center.subscription = subscription;
  return center.subscription;
}

/**
 * Sends the director of a center Square opened the email to set a password
 * and sign in, once. Runs inside the center's scope; never throws for an
 * account problem, which is kept on the subscription for the director's page
 * and for support instead.
 */
async function welcomeDirector(accounts: AccountContext, appUrl: string, email: string) {
  const subscription = store().center.subscription;
  if (!subscription?.openedBySquare || subscription.welcomeSentAt) return;
  const director = store().users.find(user => user.role === 'admin' && user.email.toLowerCase() === email.toLowerCase()) ?? store().users.find(user => user.role === 'admin');
  if (!director) return;
  if (!accounts.identity) {
    subscription.setupIssue = 'Sign-in emails are not set up on the server, so the director has not been sent a login yet.';
    return;
  }
  try {
    const authUserId = await accounts.identity.invite(director.email, `${appUrl}/`, director.name);
    const linked = await accounts.data.putMember({ authUserId, centerId: director.centerId, userId: director.id });
    if (!linked) throw new IdentityError('That email already has a Child Care Compass account.', 409, 'email_exists');
    subscription.welcomeSentAt = new Date().toISOString();
    delete subscription.setupIssue;
  } catch (error) {
    if (error instanceof IdentityError && error.code === 'email_exists') {
      subscription.setupIssue = `${director.email} already signs in to another Child Care Compass center, so this center has no login yet. Contact support to move the subscription.`;
      return;
    }
    // Anything else (Supabase down, rate limit): let Square retry the webhook.
    throw error;
  }
}

/**
 * Brings one Square subscription into the app: updates the center it pays
 * for, or, the first time a paid subscription is seen, joins it to the
 * director's existing center (started from the app) or opens a new center
 * and emails its director a login. Safe to run any number of times.
 */
export interface SyncOptions {
  /** Alert the admins when a paid subscription can't open a center. Set for one event per payment, so retries don't repeat it. */
  alertUnopened?: boolean;
}

export async function syncSubscription(service: SubscriptionService, accounts: AccountContext, appUrl: string, subscriptionId: string, send: Send = () => undefined, options: SyncOptions = {}): Promise<SyncOutcome> {
  const state = await readSquareState(service.client, subscriptionId);
  if (!state) return { result: 'not_found' };
  const first = reconcileSubscription(service.config, state.square, state.invoice, state.card, undefined);
  if (!first.subscription) return { result: 'not_ours' };
  const { data } = accounts;

  const known = await data.subscriptions.subscriptionCenter(subscriptionId);
  if (known) {
    try {
      await data.withCenter(known, async () => {
        applyState(service, state);
        const subscription = store().center.subscription!;
        // A center opened earlier whose login email didn't go out yet: try again.
        if (subscription.openedBySquare && !subscription.welcomeSentAt && !subscription.setupIssue) {
          const customer = state.square.customer_id ? await service.client.getCustomer(state.square.customer_id) : undefined;
          if (customer?.email_address) await welcomeDirector(accounts, appUrl, customer.email_address);
        }
      });
      send('data:updated', { type: 'center', id: known }, known);
      return { result: 'updated', centerId: known };
    } catch (error) {
      if (!(error instanceof CenterNotFound)) throw error;
      // Claimed but never opened (a run stopped in between): open it below.
    }
  }

  // A center is opened only once payment is verified, and never for a subscription already over.
  if (!first.paid || first.subscription.status === 'canceled') return { result: 'waiting_for_payment' };
  const customer = state.square.customer_id ? await service.client.getCustomer(state.square.customer_id) : undefined;
  const email = customer?.email_address?.trim();
  if (!customer || !email || !z.string().email().safeParse(email).success) {
    console.error('Square subscription has no customer email; no center opened', subscriptionId);
    if (options.alertUnopened) {
      await sendAlert(accounts.alerts, unopenedPaymentAlert({
        squareSubscriptionId: subscriptionId, squareCustomerId: state.square.customer_id, at: new Date(), timeZone: accounts.alertTimeZone,
        reason: !customer ? 'Square has no customer on this subscription.' : email ? `The customer's email address in Square (${email}) is not a valid address.` : 'The customer in Square has no email address, so there is no one to make the director.',
      }));
    }
    return { result: 'no_email' };
  }

  const requested = known ? undefined : await data.subscriptions.checkoutCenter(email);
  const centerId = await data.subscriptions.claimSubscription(subscriptionId, known ?? requested ?? uid('center'), customer.id);

  // An existing center whose director started the checkout from the app.
  const joined = await data.withCenter(centerId, () => {
    applyState(service, state);
    const director = store().users.find(user => user.role === 'admin' && user.email.toLowerCase() === email.toLowerCase());
    return { centerName: store().center.name, directorName: director?.name ?? directorNameFor(customer) };
  }).catch(error => {
    if (error instanceof CenterNotFound) return undefined;
    throw error;
  });
  if (joined) {
    send('data:updated', { type: 'center', id: centerId }, centerId);
    await sendAlert(accounts.alerts, newCenterAlert({
      ...joined, plan: first.subscription.plan, directorEmail: email, at: new Date(), timeZone: accounts.alertTimeZone, existingCenter: true, login: { sent: true }, appUrl,
    }));
    return { result: 'linked', centerId };
  }

  // A brand-new center, with the subscriber as its director, named as they
  // typed it if they signed up on the sign-in page.
  const signup = await data.subscriptions.signupFor(email);
  const name = signup?.directorName ?? directorNameFor(customer);
  const admin: User = { id: uid('user'), centerId, name, email, role: 'admin', avatar: initials(name), classroomIds: [], childIds: [], title: 'Director', hiredOn: today(), credentials: [] };
  const opening: CenterSubscription = { ...first.subscription, openedBySquare: true };
  const centerName = signup?.centerName ?? centerNameFor(customer);
  const created = await data.createCenter(createCenterStore({ id: centerId, name: centerName, address: '', phone: '', license: '', capacity: 0, autoWeeklyBilling: false, subscription: opening }, admin));
  let after: CenterSubscription | undefined;
  try {
    await data.withCenter(centerId, async () => {
      if (!created) applyState(service, state); // another run opened it first
      try { await welcomeDirector(accounts, appUrl, email); } finally { after = store().center.subscription; }
    });
  } finally {
    // Only the run that opened the center alerts, once, even if the login email
    // failed and Square will retry. The alert can't stop the center opening.
    if (created) {
      await sendAlert(accounts.alerts, newCenterAlert({
        centerName, plan: after?.plan ?? opening.plan, directorName: name, directorEmail: email, at: new Date(), timeZone: accounts.alertTimeZone,
        login: after?.welcomeSentAt ? { sent: true } : { sent: false, ...(after?.setupIssue ? { issue: after.setupIssue } : {}) }, appUrl,
      }));
    }
  }
  return { result: 'opened', centerId };
}

/** Which subscription a Square webhook event is about, if any. */
export function subscriptionIdOf(event: unknown): string | undefined {
  const object = (event as { data?: { object?: Record<string, { id?: unknown; subscription_id?: unknown }> } })?.data?.object;
  if (!object) return undefined;
  const id = object.subscription?.id ?? object.invoice?.subscription_id;
  return typeof id === 'string' && id ? id : undefined;
}

const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Routes that need no session: Square's webhook (signed) and the sync (ops
 * key). Register before the JSON body parser: the signature covers the raw body.
 */
export function registerSquareRoutes(app: Express, accounts: AccountContext, service: SubscriptionService | undefined, send: Send) {
  app.post('/api/square/webhook', express.raw({ type: () => true, limit: '1mb' }), asyncRoute(async (req: Request, res: Response) => {
    if (!service) return res.status(503).json({ error: 'subscriptions_unavailable', message: 'Square subscriptions are not set up on this server.' });
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
    if (!verifySquareSignature(raw, req.get('x-square-hmacsha256-signature'), service.config.signatureKey, service.config.notificationUrl)) {
      return res.status(401).json({ error: 'bad_signature', message: 'Signature check failed.' });
    }
    let event: unknown;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'invalid_request', message: 'Body is not JSON.' }); }
    const subscriptionId = subscriptionIdOf(event);
    // Events about anything else (other invoices, test pings) are acknowledged and skipped.
    if (!subscriptionId) return res.json({ ok: true, result: 'ignored' });
    // One alert per payment that couldn't open a center: invoice.payment_made comes once per paid invoice.
    const type = (event as { type?: unknown }).type;
    const outcome = await syncSubscription(service, accounts, accounts.appUrl(req), subscriptionId, send, { alertUnopened: type === 'invoice.payment_made' });
    return res.json({ ok: true, ...outcome });
  }));

  // Re-reads every subscription at the Square location: for subscriptions
  // that came in before the webhook was set up, or after an outage.
  app.post('/api/square/sync', asyncRoute(async (req: Request, res: Response) => {
    const key = req.get('x-compass-ops-key') ?? '';
    if (!service?.config.opsKey || !key || !safeEqual(key, service.config.opsKey)) return res.status(404).json({ error: 'not_found', message: 'That route does not exist.' });
    const all = await service.client.listSubscriptions();
    const results: Record<string, number> = {};
    for (const subscription of all) {
      const outcome = await syncSubscription(service, accounts, accounts.appUrl(req), subscription.id, send);
      results[outcome.result] = (results[outcome.result] ?? 0) + 1;
    }
    return res.json({ checked: all.length, results });
  }));

  // Sends one sample alert, marked TEST, to COMPASS_ALERT_TEST_EMAIL only (never
  // the real recipients), to check the email settings. Hidden without the ops key.
  app.post('/api/ops/test-alert', asyncRoute(async (req: Request, res: Response) => {
    const key = req.get('x-compass-ops-key') ?? '';
    if (!service?.config.opsKey || !key || !safeEqual(key, service.config.opsKey)) return res.status(404).json({ error: 'not_found', message: 'That route does not exist.' });
    const to = (process.env.COMPASS_ALERT_TEST_EMAIL ?? '').trim();
    if (!z.string().email().safeParse(to).success) return res.status(409).json({ error: 'no_test_address', message: 'Set COMPASS_ALERT_TEST_EMAIL to one email address first.' });
    const outcome = await trySendAlert(accounts.alerts, testAlert(accounts.appUrl(req), accounts.alertTimeZone), [to], 8000);
    return res.status(outcome.sent ? 200 : 502).json({ ...outcome, to });
  }));
}

const planSchema = z.object({ plan: z.enum(['essentials', 'professional']) });
const signupSchema = z.object({
  plan: z.enum(['essentials', 'professional'], { message: 'Choose Essentials or Professional.' }),
  centerName: z.string().trim().min(2, 'Enter your center’s name.').max(100),
  name: z.string().trim().min(1, 'Enter your name.').max(80),
  email: z.string().trim().email('Enter a valid email address.').max(120),
});

/**
 * Sign-up from the sign-in page: a new director enters the center's name,
 * their own name and email, picks a plan, and is sent to Square's checkout.
 * Nothing opens here. The center opens when Square confirms the payment (the
 * webhook above), named as the director typed it, and the director is emailed
 * a link to set a password. Needs no session.
 */
export function registerSignupRoutes(app: Express, accounts: AccountContext, service: SubscriptionService | undefined) {
  const limited = rateLimit(5, 60_000);
  app.post('/api/auth/subscribe', limited, asyncRoute(async (req: Request, res: Response) => {
    if (!service || !accounts.identity || !hasPrivateSecret()) {
      return res.status(503).json({ error: 'signup_unavailable', message: 'Signing up online isn’t open yet. Please check back soon.' });
    }
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Please check the form and try again.' });
    const { plan: planId, centerName, name, email } = parsed.data;
    // Someone who already signs in to a center would pay for a center they can't open.
    const existing = await accounts.identity.findByEmail(email);
    if (existing && await accounts.data.member(existing.id)) {
      return res.status(409).json({ error: 'email_exists', message: 'That email already has a Child Care Compass account. Sign in instead, or sign up with another email.' });
    }
    const plan = PLANS[planId];
    await accounts.data.subscriptions.putSignup(email, { centerName, directorName: name });
    try {
      const url = await service.client.checkoutLink(service.config.planVariation[planId], plan, email, uid('signup').slice(0, 45), `${accounts.appUrl(req)}/?subscribed=1`);
      return res.json({ url });
    } catch (error) { return subscriptionErrors(error, res); }
  }));
}
const cardSchema = z.object({ sourceId: z.string().min(1).max(512), idempotencyKey: z.string().min(8).max(45), verificationToken: z.string().max(2048).optional() });

function subscriptionErrors(error: unknown, res: Response) {
  if (error instanceof SubscriptionError) return res.status(error.status).json({ error: 'subscription_failed', code: error.code, message: error.message });
  throw error;
}

/** The director's Subscription page. Runs inside the signed-in center's scope. */
export function registerSubscriptionRoutes(app: Express, accounts: AccountContext, service: SubscriptionService | undefined, broadcast: (event: string, payload: unknown) => void) {
  const view = (): SubscriptionView => {
    const center = store().center;
    const limit = currentAccess().childLimit;
    const lock = subscriptionLock(center.subscription);
    return {
      available: Boolean(service), plans: planOffers(service), enrolled: store().children.length,
      ...(center.subscription ? { subscription: center.subscription } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(lock ? { lock } : {}),
      ...(service?.config.cardForm ? { cardForm: service.config.cardForm } : {}),
    };
  };
  const unavailable = (res: Response) => res.status(503).json({ error: 'subscriptions_unavailable', message: 'Subscriptions through Square aren’t set up on this server yet.' });
  /** The live subscription, re-read from Square, or an answer already sent. */
  async function live(res: Response): Promise<SquareSubscription | undefined> {
    const current = store().center.subscription;
    if (!current) { res.status(409).json({ error: 'no_subscription', message: 'This center doesn’t have a subscription yet. Choose a plan first.' }); return undefined; }
    const square = await service!.client.getSubscription(current.squareSubscriptionId);
    if (!square) { res.status(409).json({ error: 'no_subscription', message: 'Square no longer has this subscription. Choose a plan to start a new one.' }); return undefined; }
    return square;
  }
  const refresh = async (subscriptionId: string) => {
    const state = await readSquareState(service!.client, subscriptionId);
    if (state) applyState(service!, state);
    broadcast('data:updated', { type: 'center', id: store().center.id });
  };

  app.get('/api/subscription', authenticate, allow('admin'), (_req, res) => res.json(view()));

  // Re-reads the subscription from Square, e.g. right after paying an open invoice.
  app.post('/api/subscription/refresh', authenticate, allow('admin'), asyncRoute(async (_req: AuthRequest, res) => {
    if (!service) return unavailable(res);
    const current = store().center.subscription;
    try { if (current) await refresh(current.squareSubscriptionId); } catch (error) { return subscriptionErrors(error, res); }
    return res.json(view());
  }));

  // A Square checkout page for a center that has no live subscription.
  app.post('/api/subscription/checkout', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    if (!service) return unavailable(res);
    const parsed = planSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', message: 'Choose Essentials or Professional.' });
    const current = store().center.subscription;
    if (current && current.status !== 'canceled') return res.status(409).json({ error: 'already_subscribed', message: 'This center already has a subscription. Change its plan instead.' });
    const plan = PLANS[parsed.data.plan];
    if (store().children.length > plan.childLimit) return res.status(409).json({ error: 'plan_limit', message: `${plan.name} covers up to ${plan.childLimit} children and this center has ${store().children.length}. Choose Professional.` });
    const email = req.user!.email;
    await accounts.data.subscriptions.putCheckout(email, store().center.id);
    try {
      const url = await service.client.checkoutLink(service.config.planVariation[plan.id], plan, email, uid('checkout').slice(0, 45));
      return res.json({ url, email });
    } catch (error) { return subscriptionErrors(error, res); }
  }));

  // Upgrade or downgrade. Square bills the new plan from the next billing
  // date; an upgrade's higher child limit applies right away.
  app.post('/api/subscription/plan', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    if (!service) return unavailable(res);
    const parsed = planSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', message: 'Choose Essentials or Professional.' });
    const target: PlanId = parsed.data.plan;
    try {
      const square = await live(res);
      if (!square) return;
      const current = store().center.subscription!;
      if (current.status === 'canceled') return res.status(409).json({ error: 'canceled', message: 'This subscription has ended. Choose a plan to start a new one.' });
      // Includes taking back an upgrade not yet billed: the enrolled children must fit the plan kept.
      if (store().children.length > PLANS[target].childLimit) {
        return res.status(409).json({ error: 'plan_limit', message: `${PLANS[target].name} covers up to ${PLANS[target].childLimit} children and this center has ${store().children.length}.` });
      }
      // Only one plan change can wait at a time: take back any already scheduled.
      for (const action of square.actions ?? []) {
        if (action.type === 'SWAP_PLAN') await service.client.deleteAction(square.id, action.id);
      }
      if (target !== current.plan) await service.client.swapPlan(square.id, service.config.planVariation[target]);
      await refresh(square.id);
      return res.json(view());
    } catch (error) { return subscriptionErrors(error, res); }
  }));

  // Cancels at the end of the period already paid for.
  app.post('/api/subscription/cancel', authenticate, allow('admin'), asyncRoute(async (_req: AuthRequest, res) => {
    if (!service) return unavailable(res);
    try {
      const square = await live(res);
      if (!square) return;
      if (!square.canceled_date) await service.client.cancel(square.id);
      await refresh(square.id);
      return res.json(view());
    } catch (error) { return subscriptionErrors(error, res); }
  }));

  // Takes back a cancellation that hasn't happened yet.
  app.post('/api/subscription/resume', authenticate, allow('admin'), asyncRoute(async (_req: AuthRequest, res) => {
    if (!service) return unavailable(res);
    try {
      const square = await live(res);
      if (!square) return;
      const cancel = square.actions?.find(action => action.type === 'CANCEL');
      if (!cancel) {
        if (square.status === 'CANCELED' || square.status === 'DEACTIVATED') return res.status(409).json({ error: 'canceled', message: 'This subscription has already ended. Choose a plan to start a new one.' });
      } else await service.client.deleteAction(square.id, cancel.id);
      await refresh(square.id);
      return res.json(view());
    } catch (error) { return subscriptionErrors(error, res); }
  }));

  // A new card for the monthly charge, from Square's card form.
  app.post('/api/subscription/card', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    if (!service) return unavailable(res);
    const parsed = cardSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', message: 'Enter the card again.' });
    try {
      const square = await live(res);
      if (!square) return;
      await service.client.replaceCard(square, parsed.data.sourceId, parsed.data.idempotencyKey, parsed.data.verificationToken);
      await refresh(square.id);
      return res.json(view());
    } catch (error) { return subscriptionErrors(error, res); }
  }));
}

/** 402 for a center whose subscription is locked: directors may still read and fix billing. */
export function lockedCenterGuard(roleOf: (req: Request) => string | undefined) {
  return (req: Request, res: Response, next: () => void) => {
    const lock = subscriptionLock(store().center.subscription);
    if (!lock) return next();
    const path = req.path;
    if (path === '/auth/me') return next();
    if (roleOf(req) === 'admin' && (req.method === 'GET' || path.startsWith('/subscription'))) return next();
    const message = roleOf(req) === 'admin'
      ? 'Your Child Care Compass subscription isn’t active, so changes are paused. Open Subscription to restart it.'
      : 'This center’s Child Care Compass account is paused. Please contact your center director.';
    return res.status(402).json({ error: 'subscription_inactive', lock, message });
  };
}

/** 409 when adding `adding` children would pass the plan's limit. */
export function overChildLimit(adding: number): string | undefined {
  const { childLimit: limit, plan } = currentAccess();
  if (limit === undefined) return undefined;
  const enrolled = store().children.length;
  if (enrolled + adding <= limit) return undefined;
  if (!plan) return `Centers without a plan can enroll up to ${limit} children and you have ${enrolled}. Choose a plan in Subscription to enroll more.`;
  return plan === 'essentials'
    ? `Your Essentials plan covers up to ${limit} enrolled children and you have ${enrolled}. Upgrade to Professional in Subscription to enroll more.`
    : `Your plan covers up to ${limit} enrolled children and you have ${enrolled}. Contact support to go past ${limit}.`;
}
