import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CenterSubscription, PaymentsInfo, PlanId, SubscriptionStatus } from '@compass/shared';
import { PLAN_ORDER } from '@compass/shared';
import { describeCard, type SquareEnvironment } from './square';

// Center subscriptions through Square. Centers subscribe on Square's own
// checkout (the payment links on the marketing site, or one this app makes for
// a director). Square then calls the webhook in subscriptionRoutes.ts, and this
// module reads the subscription back from Square to decide the center's plan
// and status. Square is the record of who paid; the app only mirrors it.
//
// Environment (server only unless noted):
//   SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT  shared with card payments (square.ts)
//   SQUARE_WEBHOOK_SIGNATURE_KEY  Developer Console → app → Webhooks → subscription → Signature key
//   SQUARE_WEBHOOK_URL            the exact notification URL saved in that subscription,
//                                 e.g. https://child-care-compass.vercel.app/api/square/webhook
//   SQUARE_PLAN_ESSENTIALS_ID     subscription plan variation ID(s) for Essentials (comma-separated)
//   SQUARE_PLAN_PROFESSIONAL_ID   subscription plan variation ID(s) for Professional
//   SQUARE_CHECKOUT_ESSENTIALS_URL / SQUARE_CHECKOUT_PROFESSIONAL_URL
//                                 optional: the public checkout links new centers use (public)
//   COMPASS_OPS_KEY               optional: lets POST /api/square/sync re-read every subscription

const SQUARE_VERSION = '2025-01-23';
const REQUEST_TIMEOUT_MS = 8_000;

type FetchLike = typeof fetch;

export interface SubscriptionConfig {
  accessToken: string;
  locationId: string;
  environment: SquareEnvironment;
  signatureKey: string;
  notificationUrl: string;
  /** Plan variation ID → plan. */
  variations: Map<string, PlanId>;
  /** The first variation ID of each plan: what an upgrade or a new checkout uses. */
  planVariation: Record<PlanId, string>;
  checkoutUrls: Partial<Record<PlanId, string>>;
  opsKey?: string;
  /** Square's card form, for directors saving a new card; needs SQUARE_APPLICATION_ID. */
  cardForm?: PaymentsInfo;
}

const splitIds = (value?: string) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean);

/** Subscription settings from the environment, or null while none are set. Throws on a half-finished setup. */
export function readSubscriptionConfig(env: NodeJS.ProcessEnv = process.env): SubscriptionConfig | null {
  const signatureKey = env.SQUARE_WEBHOOK_SIGNATURE_KEY?.trim();
  const notificationUrl = env.SQUARE_WEBHOOK_URL?.trim();
  const essentials = splitIds(env.SQUARE_PLAN_ESSENTIALS_ID);
  const professional = splitIds(env.SQUARE_PLAN_PROFESSIONAL_ID);
  if (!signatureKey && !notificationUrl && !essentials.length && !professional.length) return null;
  const missing = [
    !env.SQUARE_ACCESS_TOKEN?.trim() && 'SQUARE_ACCESS_TOKEN',
    !env.SQUARE_LOCATION_ID?.trim() && 'SQUARE_LOCATION_ID',
    !signatureKey && 'SQUARE_WEBHOOK_SIGNATURE_KEY',
    !notificationUrl && 'SQUARE_WEBHOOK_URL',
    !essentials.length && 'SQUARE_PLAN_ESSENTIALS_ID',
    !professional.length && 'SQUARE_PLAN_PROFESSIONAL_ID',
  ].filter(Boolean);
  if (missing.length) throw new Error(`Square subscriptions are missing ${missing.join(', ')}. Center subscriptions stay off until they are set.`);
  if (!/^https:\/\/[^\s]+$/.test(notificationUrl!)) throw new Error('SQUARE_WEBHOOK_URL must be the full https:// address saved in Square.');
  const environment = (env.SQUARE_ENVIRONMENT?.trim().toLowerCase() || 'sandbox') as SquareEnvironment;
  if (environment !== 'sandbox' && environment !== 'production') throw new Error('SQUARE_ENVIRONMENT must be "sandbox" or "production".');
  const variations = new Map<string, PlanId>();
  for (const id of essentials) variations.set(id, 'essentials');
  for (const id of professional) {
    if (variations.has(id)) throw new Error(`Plan variation ${id} is listed for both plans.`);
    variations.set(id, 'professional');
  }
  const url = (value?: string) => value?.trim() && /^https:\/\/\S+$/.test(value.trim()) ? value.trim() : undefined;
  const checkoutUrls: Partial<Record<PlanId, string>> = {};
  const essentialsUrl = url(env.SQUARE_CHECKOUT_ESSENTIALS_URL);
  const professionalUrl = url(env.SQUARE_CHECKOUT_PROFESSIONAL_URL);
  if (essentialsUrl) checkoutUrls.essentials = essentialsUrl;
  if (professionalUrl) checkoutUrls.professional = professionalUrl;
  const applicationId = env.SQUARE_APPLICATION_ID?.trim();
  const cardForm: PaymentsInfo | undefined = applicationId && applicationId.startsWith('sandbox-') === (environment === 'sandbox')
    ? { provider: 'square', environment, applicationId, locationId: env.SQUARE_LOCATION_ID!.trim(), currency: 'USD' }
    : undefined;
  return {
    ...(cardForm ? { cardForm } : {}),
    accessToken: env.SQUARE_ACCESS_TOKEN!.trim(), locationId: env.SQUARE_LOCATION_ID!.trim(), environment,
    signatureKey: signatureKey!, notificationUrl: notificationUrl!, variations,
    planVariation: { essentials: essentials[0]!, professional: professional[0]! },
    checkoutUrls, opsKey: env.COMPASS_OPS_KEY?.trim() || undefined,
  };
}

/**
 * Checks Square's webhook signature: base64 HMAC-SHA256, keyed with the
 * subscription's signature key, of the notification URL followed by the raw body.
 */
export function verifySquareSignature(rawBody: Buffer | string, signature: string | undefined, signatureKey: string, notificationUrl: string): boolean {
  if (!signature) return false;
  const expected = createHmac('sha256', signatureKey).update(notificationUrl).update(rawBody).digest();
  let given: Buffer;
  try { given = Buffer.from(signature, 'base64'); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ---- Square objects (only the fields used here) ----

export interface SquareSubscription {
  id: string;
  location_id?: string;
  plan_variation_id?: string;
  customer_id?: string;
  start_date?: string;
  canceled_date?: string;
  charged_through_date?: string;
  paid_until_date?: string;
  status?: string;
  invoice_ids?: string[];
  card_id?: string;
  actions?: { id: string; type?: string; effective_date?: string; new_plan_variation_id?: string }[];
}

export interface SquareInvoice {
  id: string;
  status?: string;
  subscription_id?: string;
  public_url?: string;
  payment_requests?: { due_date?: string }[];
}

export interface SquareCustomer {
  id: string;
  email_address?: string;
  given_name?: string;
  family_name?: string;
  company_name?: string;
}

export interface SquareCard { id: string; card_brand?: string; last_4?: string }

/** A Square call that failed; message is safe to show a director. */
export class SubscriptionError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

export interface SquareSubscriptionsClient {
  getSubscription(id: string): Promise<SquareSubscription | undefined>;
  getInvoice(id: string): Promise<SquareInvoice | undefined>;
  getCustomer(id: string): Promise<SquareCustomer | undefined>;
  getCard(id: string): Promise<SquareCard | undefined>;
  /** Every subscription at the location, for the sync. */
  listSubscriptions(): Promise<SquareSubscription[]>;
  swapPlan(id: string, variationId: string): Promise<SquareSubscription>;
  cancel(id: string): Promise<SquareSubscription>;
  /** Takes back a scheduled cancellation or plan change. */
  deleteAction(id: string, actionId: string): Promise<SquareSubscription>;
  /** Saves a card from the Web Payments SDK on the customer and bills the subscription to it. */
  replaceCard(subscription: SquareSubscription, sourceId: string, idempotencyKey: string, verificationToken?: string): Promise<SquareCard>;
  /** A Square-hosted checkout page for a plan, with the director's email filled in. */
  /** A Square checkout page for one plan, with the email filled in; redirectUrl is where Square sends the buyer after paying. */
  checkoutLink(variationId: string, plan: { name: string; monthlyPrice: number }, email: string, idempotencyKey: string, redirectUrl?: string): Promise<string>;
}

const apiBase = (environment: SquareEnvironment) => environment === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';

interface SquareErrorBody { errors?: { code?: string; detail?: string; category?: string }[] }

export function createSquareSubscriptionsClient(config: Pick<SubscriptionConfig, 'accessToken' | 'environment' | 'locationId'>, fetchImpl: FetchLike = fetch): SquareSubscriptionsClient {
  async function call<T>(path: string, init: { method?: string; body?: unknown; allow404?: boolean } = {}): Promise<T | undefined> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase(config.environment)}${path}`, {
        method: init.method ?? 'GET',
        headers: { Authorization: `Bearer ${config.accessToken}`, 'Square-Version': SQUARE_VERSION, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new SubscriptionError('We couldn’t reach Square just now. Nothing changed; please try again in a minute.', 'square_unreachable', 502);
    }
    if (init.allow404 && response.status === 404) return undefined;
    const json = await response.json().catch(() => ({})) as T & SquareErrorBody;
    if (!response.ok) {
      const first = json.errors?.[0];
      const code = first?.code ?? `http_${response.status}`;
      console.error('Square subscriptions call failed', init.method ?? 'GET', path.split('?')[0], response.status, code, first?.detail);
      if (first?.category === 'PAYMENT_METHOD_ERROR') throw new SubscriptionError('Square couldn’t save that card. Please check it or try another card.', code, 402);
      throw new SubscriptionError('Square didn’t accept that change. Nothing was changed; please try again, or contact support if it keeps happening.', code, 502);
    }
    return json;
  }
  const must = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new SubscriptionError(`Square sent back no ${what}.`, 'square_empty', 502);
    return value;
  };
  const enc = encodeURIComponent;

  return {
    async getSubscription(id) {
      return (await call<{ subscription?: SquareSubscription }>(`/v2/subscriptions/${enc(id)}?include=actions`, { allow404: true }))?.subscription;
    },
    async getInvoice(id) {
      return (await call<{ invoice?: SquareInvoice }>(`/v2/invoices/${enc(id)}`, { allow404: true }))?.invoice;
    },
    async getCustomer(id) {
      return (await call<{ customer?: SquareCustomer }>(`/v2/customers/${enc(id)}`, { allow404: true }))?.customer;
    },
    async getCard(id) {
      return (await call<{ card?: SquareCard }>(`/v2/cards/${enc(id)}`, { allow404: true }))?.card;
    },
    async listSubscriptions() {
      const all: SquareSubscription[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 50; page += 1) {
        const body = await call<{ subscriptions?: SquareSubscription[]; cursor?: string }>('/v2/subscriptions/search', {
          method: 'POST', body: { limit: 200, ...(cursor ? { cursor } : {}), query: { filter: { location_ids: [config.locationId] } } },
        });
        all.push(...(body?.subscriptions ?? []));
        cursor = body?.cursor;
        if (!cursor) break;
      }
      return all;
    },
    async swapPlan(id, variationId) {
      const body = await call<{ subscription?: SquareSubscription }>(`/v2/subscriptions/${enc(id)}/swap-plan`, { method: 'POST', body: { new_plan_variation_id: variationId } });
      return must(body?.subscription, 'subscription');
    },
    async cancel(id) {
      const body = await call<{ subscription?: SquareSubscription }>(`/v2/subscriptions/${enc(id)}/cancel`, { method: 'POST' });
      return must(body?.subscription, 'subscription');
    },
    async deleteAction(id, actionId) {
      const body = await call<{ subscription?: SquareSubscription }>(`/v2/subscriptions/${enc(id)}/actions/${enc(actionId)}`, { method: 'DELETE' });
      return must(body?.subscription, 'subscription');
    },
    async replaceCard(subscription, sourceId, idempotencyKey, verificationToken) {
      if (!subscription.customer_id) throw new SubscriptionError('This subscription has no Square customer to save a card on.', 'no_customer', 409);
      const created = await call<{ card?: SquareCard }>('/v2/cards', {
        method: 'POST',
        body: { idempotency_key: idempotencyKey, source_id: sourceId, ...(verificationToken ? { verification_token: verificationToken } : {}), card: { customer_id: subscription.customer_id } },
      });
      const card = must(created?.card, 'card');
      await call(`/v2/subscriptions/${enc(subscription.id)}`, { method: 'PUT', body: { subscription: { card_id: card.id } } });
      return card;
    },
    async checkoutLink(variationId, plan, email, idempotencyKey, redirectUrl) {
      const body = await call<{ payment_link?: { url?: string } }>('/v2/online-checkout/payment-links', {
        method: 'POST',
        body: {
          idempotency_key: idempotencyKey,
          quick_pay: { name: `Child Care Compass ${plan.name}`, price_money: { amount: plan.monthlyPrice, currency: 'USD' }, location_id: config.locationId },
          checkout_options: { subscription_plan_id: variationId, ...(redirectUrl ? { redirect_url: redirectUrl } : {}) },
          pre_populated_data: { buyer_email: email },
        },
      });
      return must(body?.payment_link?.url, 'checkout link');
    },
  };
}

// ---- Deciding the center's subscription from Square's records ----

const PAID = new Set(['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED']);
// Left unpaid: Square's card charge failed (it then emails the invoice) or no card was on file.
const UNPAID = new Set(['UNPAID', 'PARTIALLY_PAID']);

export interface Reconciled {
  /** undefined when the plan variation is not one of ours (another Square product). */
  subscription?: CenterSubscription;
  /** Whether payment for the subscription has been verified at least once. */
  paid: boolean;
}

const todayIso = (now: Date) => now.toISOString().slice(0, 10);

/**
 * Turns Square's subscription, its newest invoice and its card into the
 * center's subscription. Pure, so the same Square state always gives the same
 * answer whichever webhook arrived, in whatever order, however many times.
 */
export function reconcileSubscription(config: Pick<SubscriptionConfig, 'variations'>, square: SquareSubscription, invoice: SquareInvoice | undefined, card: SquareCard | undefined, previous: CenterSubscription | undefined, now = new Date()): Reconciled {
  const plan = square.plan_variation_id ? config.variations.get(square.plan_variation_id) : undefined;
  if (!plan) return { paid: false };
  const today = todayIso(now);
  const squareStatus = square.status ?? 'UNKNOWN';
  const invoiceStatus = invoice?.status ?? '';
  const dueDate = invoice?.payment_requests?.[0]?.due_date;
  // Paid when the newest invoice is paid, or Square says it is paid through today.
  const paidThroughToday = Boolean(square.paid_until_date && square.paid_until_date >= today);
  const paid = PAID.has(invoiceStatus) || paidThroughToday || Boolean(previous);

  let status: SubscriptionStatus;
  let pastDueSince: string | undefined;
  if (squareStatus === 'CANCELED' || squareStatus === 'DEACTIVATED' || squareStatus === 'COMPLETED') status = 'canceled';
  else if (squareStatus === 'PAUSED') status = 'paused';
  else if (squareStatus === 'PENDING') status = 'pending';
  else if (invoiceStatus === 'FAILED' || (UNPAID.has(invoiceStatus) && dueDate !== undefined && dueDate <= today)) {
    status = 'past_due';
    pastDueSince = dueDate ?? previous?.pastDueSince ?? today;
  } else status = 'active';

  const pendingSwap = square.actions?.find(action => action.type === 'SWAP_PLAN' && action.new_plan_variation_id && config.variations.has(action.new_plan_variation_id));
  const pendingPlan = pendingSwap ? config.variations.get(pendingSwap.new_plan_variation_id!) : undefined;
  const subscription: CenterSubscription = {
    plan, status, squareSubscriptionId: square.id, squareCustomerId: square.customer_id ?? '', squareStatus,
    ...(square.charged_through_date ? { paidThrough: square.charged_through_date } : {}),
    ...(square.canceled_date && status !== 'canceled' ? { cancelsOn: square.canceled_date } : {}),
    ...(pendingPlan && pendingPlan !== plan ? { pendingPlan, ...(pendingSwap!.effective_date ? { pendingPlanOn: pendingSwap!.effective_date } : {}) } : {}),
    ...(pastDueSince ? { pastDueSince } : {}),
    ...(status === 'past_due' && invoice?.public_url ? { openInvoiceUrl: invoice.public_url } : {}),
    ...(card ? { card: describeCard({ cardBrand: card.card_brand, last4: card.last_4 }).replace(' (Square)', '') } : previous?.card ? { card: previous.card } : {}),
    ...(previous?.openedBySquare ? { openedBySquare: true } : {}),
    ...(previous?.welcomeSentAt ? { welcomeSentAt: previous.welcomeSentAt } : {}),
    ...(previous?.setupIssue ? { setupIssue: previous.setupIssue } : {}),
    updatedAt: now.toISOString(),
  };
  return { subscription, paid };
}

/** Whether moving from one plan to another is an upgrade. */
export const isUpgrade = (from: PlanId, to: PlanId) => PLAN_ORDER.indexOf(to) > PLAN_ORDER.indexOf(from);

/** The center name for a center Square opened: the business name, else the subscriber's. */
export function centerNameFor(customer: SquareCustomer): string {
  const company = customer.company_name?.trim();
  if (company) return company.slice(0, 100);
  const person = [customer.given_name, customer.family_name].map(part => part?.trim()).filter(Boolean).join(' ');
  return person ? `${person}’s Center`.slice(0, 100) : 'My Center';
}

export function directorNameFor(customer: SquareCustomer): string {
  const person = [customer.given_name, customer.family_name].map(part => part?.trim()).filter(Boolean).join(' ');
  return (person || customer.email_address?.split('@')[0] || 'Director').slice(0, 80);
}
