import express, { type Express, type Request, type Response } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { CardProvider, Center, CenterStripeConnection, Invoice, StripeConnectInfo, StripePaymentsInfo } from '@compass/shared';
import { allow, authenticate, type AuthRequest } from './auth';
import { asyncRoute, type AccountContext } from './accounts';
import { CenterNotFound } from './persistence';
import { store } from './store';

// Each center's own Stripe account, for family card payments ("Add Stripe" in Billing).
//
// Stripe Connect with Stripe handling pricing: each center gets its own
// Stripe account with the full Stripe Dashboard (what Stripe used to call a
// Standard account). The center has its own relationship with Stripe, pays
// Stripe's card fees itself, and gets its own payouts; the platform pays no
// Connect fees. Payments are direct charges, made on the center's account
// with the Stripe-Account header, so tuition lands in the center's balance,
// never the platform's.
//
// Flow:
//   1. POST /api/stripe/connect (director) creates the center's account once
//      (Accounts API with controller properties) and answers with a one-time
//      Stripe setup link (Account Links). The browser goes there.
//   2. Stripe sends the director back to /?stripe=return (or ?stripe=refresh if
//      the link expired). Billing then calls POST /api/stripe/connection/refresh,
//      which reads the account from Stripe and turns card payments on once
//      Stripe lets the account take charges.
//   3. A family pays: POST /api/invoices/:id/stripe/intent makes (or reuses) a
//      PaymentIntent for the invoice's own amount on the center's account;
//      Stripe.js takes the card in Stripe's own frame and confirms it; then
//      POST /api/invoices/:id/stripe/confirm reads the PaymentIntent back from
//      Stripe and marks the invoice paid only if Stripe says it succeeded.
//   4. Optional: POST /api/stripe/webhook (a Connect webhook) marks invoices
//      paid even if the family closed the page mid-payment, and keeps the
//      account's status current.
//
// Unlike Square there are no per-center tokens: the platform's secret key
// acts on a connected account by its ID, so nothing secret is stored per
// center and no database table is needed.
//
// Environment (server only unless noted):
//   STRIPE_SECRET_KEY            the platform's secret key (sk_test_… / sk_live_…), or a restricted key. Turns this on.
//   STRIPE_PUBLISHABLE_KEY       the platform's publishable key (pk_test_… / pk_live_…), same mode. Public. Turns this on.
//   STRIPE_WEBHOOK_SECRET        optional: the signing secret (whsec_…) of a Connect webhook endpoint at /api/stripe/webhook.
//   STRIPE_PLATFORM_FEE_PERCENT  optional, default 0 (off): a share of each family payment sent to the platform's account.
//   STRIPE_ACCOUNT_COUNTRY       optional, default US: the country new center accounts are opened in.

const API = 'https://api.stripe.com';
const STRIPE_VERSION = '2025-03-31.basil';
/** Accounts v2 (POST /v2/core/accounts) takes JSON and its own dated version. */
const STRIPE_V2_VERSION = '2026-12-16.endive';
const REQUEST_TIMEOUT_MS = 8_000;
const SIGNATURE_TOLERANCE_S = 300;

type FetchLike = typeof fetch;
export type StripeMode = 'test' | 'live';

export interface StripeConnectConfig {
  secretKey: string;
  publishableKey: string;
  mode: StripeMode;
  webhookSecret?: string;
  /** Platform fee in basis points (100 = 1%); 0 is off. */
  feeBasisPoints: number;
  /** Two-letter country new center accounts are opened in. */
  accountCountry?: string;
}

const keyMode = (key: string): StripeMode | undefined => /^(sk|rk|pk)_test_/.test(key) ? 'test' : /^(sk|rk|pk)_live_/.test(key) ? 'live' : undefined;

export function readStripeConnectConfig(env: NodeJS.ProcessEnv = process.env): StripeConnectConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  const publishableKey = env.STRIPE_PUBLISHABLE_KEY?.trim();
  if (!secretKey && !publishableKey) return null;
  if (!secretKey || !publishableKey) throw new Error('Add Stripe needs STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY together. It stays off until both are set.');
  const mode = keyMode(secretKey);
  if (!mode || !/^(sk|rk)_/.test(secretKey)) throw new Error('STRIPE_SECRET_KEY must be a Stripe secret key (sk_test_… or sk_live_…) or restricted key (rk_…).');
  if (!/^pk_/.test(publishableKey) || keyMode(publishableKey) !== mode) throw new Error(`STRIPE_PUBLISHABLE_KEY must be the ${mode} publishable key (pk_${mode}_…) from the same Stripe account as STRIPE_SECRET_KEY.`);
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || undefined;
  if (webhookSecret && !webhookSecret.startsWith('whsec_')) throw new Error('STRIPE_WEBHOOK_SECRET must be the webhook signing secret (whsec_…).');
  const feePercent = Number(env.STRIPE_PLATFORM_FEE_PERCENT?.trim() || '0');
  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 10) throw new Error('STRIPE_PLATFORM_FEE_PERCENT must be a number from 0 to 10.');
  const accountCountry = (env.STRIPE_ACCOUNT_COUNTRY?.trim().toUpperCase() || 'US');
  if (!/^[A-Z]{2}$/.test(accountCountry)) throw new Error('STRIPE_ACCOUNT_COUNTRY must be a two-letter country code such as US.');
  return { secretKey, publishableKey, mode, webhookSecret, feeBasisPoints: Math.round(feePercent * 100), accountCountry };
}

// ---- Stripe's API, as far as this feature uses it ----

/** Stripe refused or couldn't answer. reconnect: the platform can no longer act on the account. */
export class StripeConnectError extends Error {
  constructor(message: string, readonly code: string, readonly reconnect = false, readonly status = 0) { super(message); }
  /** Stripe answered, but refused the request itself (not an outage). */
  get refused() { return this.status >= 400 && this.status < 500 && !this.reconnect; }
}

/** Stripe's own error text for the logs, with account, payment and key IDs blanked out. */
export function logSafe(text: string | undefined) {
  return (text ?? '').replace(/\b(acct|pi|ch|cus|pm|seti|sk|rk|pk)_[A-Za-z0-9_]+/g, '$1_…').replace(/\s+/g, ' ').slice(0, 300);
}

export interface StripeAccount {
  id: string;
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  default_currency?: string;
  business_profile?: { name?: string | null } | null;
  settings?: { dashboard?: { display_name?: string | null } } | null;
  requirements?: { disabled_reason?: string | null } | null;
  metadata?: Record<string, string>;
}

export interface StripePaymentIntent {
  id: string;
  status: string;
  amount: number;
  amount_received?: number;
  currency: string;
  client_secret?: string;
  metadata?: Record<string, string>;
  last_payment_error?: { message?: string; code?: string } | null;
  latest_charge?: string | { id: string; receipt_url?: string | null; payment_method_details?: { card?: { brand?: string; last4?: string } } } | null;
}

export interface StripeClient {
  createAccount(input: { centerId: string; businessName: string; idempotencyKey: string }): Promise<StripeAccount>;
  accountLink(accountId: string, refreshUrl: string, returnUrl: string): Promise<string>;
  account(accountId: string): Promise<StripeAccount>;
  createPaymentIntent(accountId: string, input: { amountCents: number; currency: string; description: string; centerId: string; invoiceId: string; appFeeCents: number; idempotencyKey: string }): Promise<StripePaymentIntent>;
  updatePaymentIntentAmount(accountId: string, intentId: string, amountCents: number, appFeeCents: number): Promise<StripePaymentIntent>;
  paymentIntent(accountId: string, intentId: string): Promise<StripePaymentIntent>;
}

type FormValue = string | number | boolean | undefined;

/** Stripe's form encoding: nested keys as a[b][c]=value. */
export function formEncode(values: Record<string, FormValue>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) params.append(key, String(value));
  return params.toString();
}

interface StripeErrorBody { error?: { type?: string; code?: string; message?: string; param?: string } }

export function createStripeClient(config: StripeConnectConfig, fetchImpl: FetchLike = fetch): StripeClient {
  async function call<T>(path: string, init: { method?: string; form?: Record<string, FormValue>; json?: unknown; account?: string; idempotencyKey?: string } = {}): Promise<T> {
    let response: globalThis.Response;
    try {
      response = await fetchImpl(`${API}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${config.secretKey}`,
          'Stripe-Version': init.json !== undefined ? STRIPE_V2_VERSION : STRIPE_VERSION,
          ...(init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(init.account ? { 'Stripe-Account': init.account } : {}),
          ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
        },
        ...(init.form ? { body: formEncode(init.form) } : {}),
        ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new StripeConnectError('Stripe could not be reached. Nothing was charged; please try again in a minute.', 'stripe_unreachable');
    }
    const json = await response.json().catch(() => ({})) as T & StripeErrorBody;
    if (!response.ok) {
      const error = json.error ?? {};
      const code = error.code ?? error.type ?? `http_${response.status}`;
      // Stripe's message says what to fix; IDs in it are blanked out before it is logged.
      console.error('Stripe call failed', path.replace(/acct_\w+|pi_\w+/g, '…'), response.status, code, error.param ?? '', logSafe(error.message));
      const reconnect = response.status === 401 || response.status === 403 || code === 'account_invalid' || error.type === 'permission_error';
      throw new StripeConnectError('Stripe did not accept the request.', code, reconnect, response.status);
    }
    return json;
  }
  return {
    async createAccount({ centerId, businessName, idempotencyKey }) {
      // Accounts v2: Stripe no longer lets new platforms create accounts with POST /v1/accounts.
      // Stripe collects its fees from the center and owns losses, and the center gets the
      // full Stripe Dashboard: the platform pays no Connect fees. The rest of this file
      // keeps using v1 endpoints, which read v2 accounts in the v1 shape.
      const name = businessName.slice(0, 100) || undefined;
      const created = await call<{ id?: string; display_name?: string }>('/v2/core/accounts', {
        method: 'POST', idempotencyKey,
        json: {
          ...(name ? { display_name: name } : {}),
          dashboard: 'full',
          identity: { country: config.accountCountry ?? 'US' },
          configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
          defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
          metadata: { compass_center_id: centerId },
        },
      });
      if (!created.id) throw new StripeConnectError('Stripe did not return the new account.', 'no_account');
      return { id: created.id, business_profile: { name: created.display_name ?? name ?? null }, metadata: { compass_center_id: centerId } };
    },
    async accountLink(accountId, refreshUrl, returnUrl) {
      const link = await call<{ url?: string }>('/v1/account_links', { method: 'POST', form: { account: accountId, refresh_url: refreshUrl, return_url: returnUrl, type: 'account_onboarding' } });
      if (!link.url) throw new StripeConnectError('Stripe did not return a setup link.', 'no_link');
      return link.url;
    },
    account(accountId) {
      return call<StripeAccount>(`/v1/accounts/${encodeURIComponent(accountId)}`);
    },
    createPaymentIntent(accountId, input) {
      return call<StripePaymentIntent>('/v1/payment_intents', {
        method: 'POST', account: accountId, idempotencyKey: input.idempotencyKey,
        form: {
          amount: input.amountCents,
          currency: input.currency.toLowerCase(),
          'payment_method_types[]': 'card',
          description: input.description.slice(0, 500),
          'metadata[compass_center_id]': input.centerId,
          'metadata[compass_invoice_id]': input.invoiceId,
          application_fee_amount: input.appFeeCents > 0 ? input.appFeeCents : undefined,
        },
      });
    },
    updatePaymentIntentAmount(accountId, intentId, amountCents, appFeeCents) {
      return call<StripePaymentIntent>(`/v1/payment_intents/${encodeURIComponent(intentId)}`, {
        method: 'POST', account: accountId,
        form: { amount: amountCents, application_fee_amount: appFeeCents > 0 ? appFeeCents : undefined },
      });
    },
    paymentIntent(accountId, intentId) {
      return call<StripePaymentIntent>(`/v1/payment_intents/${encodeURIComponent(intentId)}?expand[]=latest_charge`, { account: accountId });
    },
  };
}

// ---- The service the routes use ----

export interface StripeConnectService {
  config: StripeConnectConfig;
  client: StripeClient;
  info: StripeConnectInfo;
}

export function createStripeConnect(config: StripeConnectConfig, fetchImpl: FetchLike = fetch, client = createStripeClient(config, fetchImpl)): StripeConnectService {
  return { config, client, info: { mode: config.mode } };
}

export function createStripeConnectFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): StripeConnectService | undefined {
  const config = readStripeConnectConfig(env);
  return config ? createStripeConnect(config, fetchImpl) : undefined;
}

export const appFeeCents = (service: StripeConnectService, amountCents: number) => service.config.feeBasisPoints > 0 ? Math.floor(amountCents * service.config.feeBasisPoints / 10_000) : 0;

/** The center's Stripe link in the server's mode, or undefined (a test-mode account means nothing to a live server). */
function linkInMode(service: StripeConnectService | undefined, center: Center) {
  const link = center.stripeConnection;
  return service && link && link.mode === service.config.mode ? link : undefined;
}

/** The status Stripe's account object means here. */
export function statusFromAccount(account: StripeAccount): CenterStripeConnection['status'] {
  if (account.charges_enabled) return 'connected';
  return account.details_submitted ? 'pending' : 'onboarding';
}

/** Copies what the director sees from Stripe's account onto the center's link. */
export function applyAccount(link: CenterStripeConnection, account: StripeAccount, now = new Date().toISOString()) {
  const status = statusFromAccount(account);
  link.status = status;
  link.businessName = account.business_profile?.name || account.settings?.dashboard?.display_name || link.businessName;
  if (account.default_currency) link.currency = account.default_currency.toUpperCase();
  link.payoutsEnabled = Boolean(account.payouts_enabled);
  const reason = account.requirements?.disabled_reason;
  if (reason && status !== 'connected') link.disabledReason = reason; else delete link.disabledReason;
  if (status === 'connected' && !link.connectedAt) link.connectedAt = now;
}

// ---- Which of a center's own accounts families pay into ----

export interface CardRouting {
  /** The center's own processor that families pay into now, if any. */
  provider?: CardProvider;
  /** The center has linked an account of its own, so the platform's account never takes its tuition. */
  ownLink: boolean;
  /** Both of the center's own accounts can take cards, so the director can choose. */
  both: boolean;
}

/**
 * Square is usable once its location is chosen; Stripe once Stripe lets the
 * account take charges. With both, the director's choice wins, else the one
 * connected first. If the chosen one stops working, families pay into the
 * other of the center's own accounts.
 */
export function cardRouting(center: Center, square: boolean, stripe: StripeConnectService | undefined): CardRouting {
  const squareLink = square ? center.squareConnection : undefined;
  const stripeLink = linkInMode(stripe, center);
  const squareOk = squareLink?.status === 'connected' && Boolean(squareLink.locationId);
  const stripeOk = stripeLink?.status === 'connected';
  const ownLink = Boolean(squareLink) || Boolean(stripeLink && stripeLink.status !== 'off');
  if (squareOk && stripeOk) {
    const first: CardProvider = (stripeLink!.connectedAt ?? '') < (squareLink!.connectedAt ?? '') ? 'stripe' : 'square';
    return { provider: center.cardProvider ?? first, ownLink, both: true };
  }
  return { provider: squareOk ? 'square' : stripeOk ? 'stripe' : undefined, ownLink, both: false };
}

/** What the browser needs for Stripe's card form, for a center paying into Stripe. */
export function stripePaymentsInfo(service: StripeConnectService, center: Center): StripePaymentsInfo | undefined {
  const link = linkInMode(service, center);
  if (link?.status !== 'connected') return undefined;
  return { provider: 'stripe', mode: service.config.mode, publishableKey: service.config.publishableKey, accountId: link.accountId, currency: link.currency ?? 'USD' };
}

// ---- Marking an invoice paid from a PaymentIntent Stripe returned ----

const BRANDS: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex', discover: 'Discover', diners: 'Diners Club', jcb: 'JCB', unionpay: 'UnionPay', cartes_bancaires: 'Cartes Bancaires', eftpos_au: 'eftpos', interac: 'Interac' };

export function describeStripeCard(intent: StripePaymentIntent) {
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : undefined;
  const card = charge?.payment_method_details?.card;
  const brand = card?.brand ? BRANDS[card.brand] ?? 'Card' : 'Card';
  return card?.last4 ? `${brand} •••• ${card.last4} (Stripe)` : `${brand} (Stripe)`;
}

export type IntentOutcome = 'paid' | 'already_paid' | 'processing' | 'not_paid' | 'mismatch';

/**
 * Applies a PaymentIntent to its invoice. Only a succeeded intent made for
 * this very invoice, on the account the invoice recorded, for at least the
 * invoice's amount, marks it paid.
 */
export function applyIntent(invoice: Invoice, accountId: string, intent: StripePaymentIntent): IntentOutcome {
  if (intent.metadata?.compass_invoice_id !== invoice.id || intent.metadata?.compass_center_id !== invoice.centerId) return 'mismatch';
  if (invoice.stripePayment && (invoice.stripePayment.intentId !== intent.id || invoice.stripePayment.accountId !== accountId)) return 'mismatch';
  if (invoice.status === 'paid') return 'already_paid';
  if (intent.status === 'processing') return 'processing';
  if (intent.status !== 'succeeded') return 'not_paid';
  if ((intent.amount_received ?? intent.amount) < invoice.amount) return 'mismatch';
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : undefined;
  invoice.status = 'paid';
  invoice.paidAt = new Date().toISOString();
  invoice.method = describeStripeCard(intent);
  invoice.reference = intent.id;
  if (charge?.receipt_url) invoice.receiptUrl = charge.receipt_url;
  return 'paid';
}

// ---- Webhook signature ----

/** Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">[,v1=…]. */
export function verifyStripeSignature(raw: Buffer, header: string | undefined, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!header) return false;
  const parts = header.split(',').map(part => part.split('=') as [string, string]);
  const timestamp = Number(parts.find(([key]) => key === 't')?.[1]);
  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_S) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex'));
  return parts.filter(([key]) => key === 'v1').some(([, value]) => {
    const given = Buffer.from(value ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// ---- Routes ----

type Send = (event: string, payload: unknown, centerId: string) => void;

/** Stripe's webhook: no session header, and signed over the raw body, so it comes before the JSON parser. */
export function registerStripePublicRoutes(app: Express, accounts: AccountContext, service: StripeConnectService | undefined, send: Send) {
  if (!service) return;
  app.post('/api/stripe/webhook', express.raw({ type: () => true, limit: '1mb' }), asyncRoute(async (req: Request, res: Response) => {
    const secret = service.config.webhookSecret;
    if (!secret) return res.status(404).json({ error: 'not_found', message: 'That route does not exist.' });
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : '');
    if (!verifyStripeSignature(raw, req.get('stripe-signature'), secret)) return res.status(400).json({ error: 'bad_signature', message: 'Signature check failed.' });
    let event: { type?: string; account?: string; livemode?: boolean; data?: { object?: Record<string, unknown> } };
    try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'invalid_request', message: 'Body is not JSON.' }); }
    if (event.livemode !== undefined && event.livemode !== (service.config.mode === 'live')) return res.json({ received: true, result: 'other_mode' });
    const object = event.data?.object ?? {};
    const metadata = (object.metadata ?? {}) as Record<string, string>;
    const centerId = metadata.compass_center_id;
    const accountId = event.account ?? (event.type === 'account.updated' ? String(object.id ?? '') : '');
    if (!centerId || !accountId) return res.json({ received: true, result: 'ignored' });

    try {
      if (event.type === 'account.updated') {
        const result = await accounts.data.withCenter(centerId, () => {
          const link = store().center.stripeConnection;
          if (!link || link.accountId !== accountId || link.mode !== service.config.mode || link.status === 'off') return 'ignored';
          applyAccount(link, object as unknown as StripeAccount);
          return 'updated';
        });
        if (result === 'updated') send('data:updated', { stripeConnection: true }, centerId);
        return res.json({ received: true, result });
      }
      if (event.type === 'payment_intent.succeeded') {
        const invoiceId = metadata.compass_invoice_id;
        if (!invoiceId) return res.json({ received: true, result: 'ignored' });
        const ours = await accounts.data.withCenter(centerId, () => store().center.stripeConnection?.accountId === accountId);
        if (!ours) return res.json({ received: true, result: 'ignored' });
        // Read the payment back from Stripe for its card and receipt, rather than trusting the event's copy.
        const intent = await service.client.paymentIntent(accountId, String(object.id ?? ''));
        const result = await accounts.data.withCenter(centerId, () => {
          const data = store();
          if (data.center.stripeConnection?.accountId !== accountId) return { outcome: 'ignored' as const };
          const invoice = data.invoices.find(item => item.id === invoiceId);
          return invoice ? { outcome: applyIntent(invoice, accountId, intent), invoice } : { outcome: 'ignored' as const };
        });
        if (result.outcome === 'paid' && 'invoice' in result) send('invoice:updated', result.invoice, centerId);
        return res.json({ received: true, result: result.outcome });
      }
      return res.json({ received: true, result: 'ignored' });
    } catch (error) {
      if (error instanceof CenterNotFound) return res.json({ received: true, result: 'ignored' });
      if (error instanceof StripeConnectError) return res.status(502).json({ error: 'stripe_unreachable', message: error.message });
      throw error;
    }
  }));
}

const providerSchema = z.object({ provider: z.enum(['square', 'stripe']) });
const intentSchema = z.object({ idempotencyKey: z.string().min(8).max(64) });
const confirmSchema = z.object({ paymentIntentId: z.string().min(3).max(255) });

const PAUSED = 'Card payments for this center are paused. Nothing was charged; please pay the center office directly.';

/**
 * The director's side (add, refresh, turn off, choose the processor) and the
 * family's Stripe payment. Registered inside the center scope.
 */
export function registerStripeConnectRoutes(app: Express, accounts: AccountContext, service: StripeConnectService | undefined, squareOn: boolean, charging: Set<string>, broadcast: (event: string, payload: unknown) => void) {
  const off = (res: Response) => res.status(404).json({ error: 'stripe_connect_off', message: 'Adding a Stripe account isn’t set up on this server yet.' });
  const reconnect = () => {
    const link = store().center.stripeConnection;
    if (link) link.status = 'needs_reconnect';
    broadcast('data:updated', { stripeConnection: true });
  };

  app.post('/api/stripe/connect', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    if (!service) return off(res);
    const center = store().center;
    const appUrl = accounts.appUrl(req);
    const director = store().users.find(user => user.id === req.user!.id);
    try {
      let link = linkInMode(service, center);
      if (link && link.status !== 'needs_reconnect') {
        // Turning Stripe back on, or finishing setup: the same account.
        try {
          applyAccount(link, await service.client.account(link.accountId));
        } catch (error) {
          if (!(error instanceof StripeConnectError && error.reconnect)) throw error;
          link.status = 'needs_reconnect';
        }
        if (link.status === 'connected') {
          broadcast('data:updated', { stripeConnection: true });
          return res.json({ connected: true, connection: link });
        }
      }
      if (!link || link.status === 'needs_reconnect') {
        // A new account. The key repeats for a double press, and changes once an old account is replaced.
        const account = await service.client.createAccount({ centerId: center.id, businessName: center.name, idempotencyKey: `compass-account-${center.id}-${service.config.mode}-${link?.accountId ?? 'first'}` });
        link = { status: 'onboarding', accountId: account.id, mode: service.config.mode, createdAt: new Date().toISOString(), createdBy: director?.name ?? 'Director' };
        applyAccount(link, account);
        center.stripeConnection = link;
        if (center.cardProvider === 'stripe') delete center.cardProvider;
      }
      const url = await service.client.accountLink(link.accountId, `${appUrl}/?stripe=refresh`, `${appUrl}/?stripe=return`);
      return res.json({ url });
    } catch (error) {
      if (error instanceof StripeConnectError && error.refused) return res.status(502).json({ error: 'stripe_refused', message: 'Stripe turned down setting up an account for your center, so nothing changed. This is a setup problem on Child Care Compass’s side: please contact support.' });
      if (error instanceof StripeConnectError) return res.status(502).json({ error: 'stripe_unreachable', message: 'Stripe couldn’t be reached just now. Please try again in a minute.' });
      throw error;
    }
  }));

  app.post('/api/stripe/connection/refresh', authenticate, allow('admin'), asyncRoute(async (_req: AuthRequest, res) => {
    if (!service) return off(res);
    const link = linkInMode(service, store().center);
    if (!link || link.status === 'off') return res.status(409).json({ error: 'not_connected', message: 'Add Stripe first.' });
    try {
      applyAccount(link, await service.client.account(link.accountId));
    } catch (error) {
      if (error instanceof StripeConnectError && error.reconnect) { reconnect(); return res.json(store().center.stripeConnection); }
      if (error instanceof StripeConnectError) return res.status(502).json({ error: 'stripe_unreachable', message: 'Stripe couldn’t be reached just now. Please try again in a minute.' });
      throw error;
    }
    broadcast('data:updated', { stripeConnection: true });
    return res.json(link);
  }));

  app.delete('/api/stripe/connection', authenticate, allow('admin'), (_req: AuthRequest, res) => {
    if (!service) return off(res);
    const center = store().center;
    const link = center.stripeConnection;
    if (link) {
      // The account stays the center's in Stripe, and adding Stripe again reuses it if Stripe still allows.
      if (link.mode !== service.config.mode) delete center.stripeConnection;
      else link.status = 'off';
    }
    if (center.cardProvider === 'stripe') delete center.cardProvider;
    broadcast('data:updated', { stripeConnection: false });
    return res.json({ disconnected: true });
  });

  app.put('/api/payments/provider', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const parsed = providerSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', message: 'Choose Square or Stripe.' });
    const center = store().center;
    const routing = cardRouting(center, squareOn, service);
    if (!routing.both) return res.status(409).json({ error: 'not_both', message: 'Connect both Square and Stripe first; with one, families pay into that one.' });
    center.cardProvider = parsed.data.provider;
    broadcast('data:updated', { cardProvider: center.cardProvider });
    return res.json({ provider: center.cardProvider });
  });

  /** The invoice a family (or director) may pay, or an answer already sent. */
  function payable(req: AuthRequest, res: Response) {
    const invoice = store().invoices.find(item => item.id === req.params.invoiceId && item.centerId === req.user!.centerId && (req.user!.role === 'admin' || item.guardianId === req.user!.id));
    if (!invoice) { res.status(404).json({ error: 'not_found', message: 'Invoice not found.' }); return undefined; }
    return invoice;
  }

  // Starts (or picks back up) the invoice's Stripe payment and hands the browser its client secret.
  app.post('/api/invoices/:invoiceId/stripe/intent', authenticate, allow('admin', 'parent'), asyncRoute(async (req: AuthRequest, res) => {
    const invoice = payable(req, res);
    if (!invoice) return;
    const body = intentSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'invalid_request', message: 'Please reload and try again.' });
    if (invoice.status === 'paid') return res.status(409).json({ error: 'already_paid', message: 'This invoice is already paid.' });
    const center = store().center;
    const info = service && cardRouting(center, squareOn, service).provider === 'stripe' ? stripePaymentsInfo(service, center) : undefined;
    if (!service || !info) return res.status(503).json({ error: 'payments_unavailable', message: 'Online card payments through Stripe aren’t set up for this center. Please pay the center office directly.' });
    const key = `${invoice.centerId}:${invoice.id}`;
    if (charging.has(key)) return res.status(409).json({ error: 'payment_in_progress', message: 'A payment for this invoice is already going through.' });
    charging.add(key);
    try {
      const fee = appFeeCents(service, invoice.amount);
      let intent: StripePaymentIntent | undefined;
      const started = invoice.stripePayment;
      if (started && started.accountId === info.accountId) {
        intent = await service.client.paymentIntent(info.accountId, started.intentId);
        const outcome = applyIntent(invoice, info.accountId, intent);
        if (outcome === 'paid') { broadcast('invoice:updated', invoice); return res.json({ paid: true, invoice }); }
        if (outcome === 'processing') return res.status(409).json({ error: 'payment_in_progress', message: 'A payment for this invoice is still going through with the bank. Check back shortly.' });
        if (intent.status === 'canceled' || outcome === 'mismatch') intent = undefined;
        else if (intent.amount !== invoice.amount) {
          // The invoice changed since the payment started: only an unpaid intent can change its amount.
          intent = intent.status === 'requires_payment_method' ? await service.client.updatePaymentIntentAmount(info.accountId, intent.id, invoice.amount, fee) : undefined;
        }
      }
      if (!intent) {
        intent = await service.client.createPaymentIntent(info.accountId, {
          amountCents: invoice.amount, currency: info.currency, description: `${center.name}: ${invoice.description}`,
          centerId: invoice.centerId, invoiceId: invoice.id, appFeeCents: fee, idempotencyKey: `compass-${invoice.id}-${body.data.idempotencyKey}`,
        });
        invoice.stripePayment = { intentId: intent.id, accountId: info.accountId };
      }
      if (!intent.client_secret) throw new StripeConnectError('Stripe did not return the payment.', 'no_client_secret');
      return res.json({ clientSecret: intent.client_secret, paymentIntentId: intent.id, amount: intent.amount, payments: info });
    } catch (error) {
      if (error instanceof StripeConnectError && error.reconnect) { reconnect(); return res.status(503).json({ error: 'payments_unavailable', message: PAUSED }); }
      if (error instanceof StripeConnectError) return res.status(502).json({ error: 'stripe_unreachable', message: 'We couldn’t reach the card processor. Nothing was charged; please try again in a minute.' });
      throw error;
    } finally {
      charging.delete(key);
    }
  }));

  // After Stripe.js confirmed the card: the invoice is paid only once Stripe itself says so.
  app.post('/api/invoices/:invoiceId/stripe/confirm', authenticate, allow('admin', 'parent'), asyncRoute(async (req: AuthRequest, res) => {
    const invoice = payable(req, res);
    if (!invoice) return;
    const body = confirmSchema.safeParse(req.body);
    if (!body.success || !service) return res.status(400).json({ error: 'invalid_request', message: 'Please reload and try again.' });
    const started = invoice.stripePayment;
    if (!started || started.intentId !== body.data.paymentIntentId) return res.status(404).json({ error: 'not_found', message: 'That payment isn’t this invoice’s.' });
    if (invoice.status === 'paid') return res.json(invoice);
    let intent: StripePaymentIntent;
    try {
      intent = await service.client.paymentIntent(started.accountId, started.intentId);
    } catch (error) {
      if (error instanceof StripeConnectError) return res.status(502).json({ error: 'stripe_unreachable', message: 'We couldn’t check the payment with Stripe just now. If your card was charged, the invoice will update shortly.' });
      throw error;
    }
    const outcome = applyIntent(invoice, started.accountId, intent);
    if (outcome === 'paid' || outcome === 'already_paid') { broadcast('invoice:updated', invoice); return res.json(invoice); }
    if (outcome === 'processing') return res.status(202).json({ status: 'processing', message: 'Your bank is still processing this payment. The invoice will show as paid once it goes through.' });
    if (outcome === 'mismatch') return res.status(409).json({ error: 'payment_mismatch', message: 'This payment doesn’t match the invoice anymore. Please contact the center office.' });
    return res.status(402).json({ error: 'payment_failed', code: intent.last_payment_error?.code ?? intent.status, message: intent.last_payment_error?.message ?? 'The payment did not go through. Please try again.' });
  }));
}
