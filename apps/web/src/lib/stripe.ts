import type { StripePaymentsInfo } from '@compass/shared';
import { api } from './api';

// Stripe.js. The card form lives in Stripe's own frame, so card numbers never
// touch this app. Payments are made directly on the center's own Stripe
// account (the stripeAccount option), so the money lands there.

export const STRIPE_JS = 'https://js.stripe.com/v3/';

interface StripeError { type?: string; code?: string; message?: string }
export interface StripePaymentElement { mount(target: HTMLElement): void; destroy(): void; on(event: 'ready', handler: () => void): void }
export interface StripeElements { create(type: 'payment', options?: Record<string, unknown>): StripePaymentElement; submit(): Promise<{ error?: StripeError }> }
export interface StripeInstance {
  elements(options: { clientSecret: string; appearance?: Record<string, unknown> }): StripeElements;
  confirmPayment(options: { elements: StripeElements; redirect: 'if_required'; confirmParams?: { return_url?: string } }): Promise<{ error?: StripeError; paymentIntent?: { id: string; status: string } }>;
}
type StripeFactory = (publishableKey: string, options?: { stripeAccount?: string }) => StripeInstance;
declare global { interface Window { Stripe?: StripeFactory } }

let loading: Promise<StripeFactory> | undefined;

export function loadStripeJs(): Promise<StripeFactory> {
  if (window.Stripe) return Promise.resolve(window.Stripe);
  loading ??= new Promise<StripeFactory>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = STRIPE_JS;
    script.async = true;
    script.onload = () => window.Stripe ? resolve(window.Stripe) : reject(new Error('Stripe did not load.'));
    script.onerror = () => { loading = undefined; script.remove(); reject(new Error('Stripe’s card form could not load. Check your connection and try again.')); };
    document.head.appendChild(script);
  });
  return loading;
}

/** Stripe.js for one center's own account. */
export async function stripeFor(info: StripePaymentsInfo): Promise<StripeInstance> {
  const factory = await loadStripeJs();
  return factory(info.publishableKey, { stripeAccount: info.accountId });
}

export type StripeIntentAnswer =
  | { paid: true; invoice: unknown }
  | { paid?: undefined; clientSecret: string; paymentIntentId: string; amount: number; payments: StripePaymentsInfo };

export const startStripePayment = (invoiceId: string, idempotencyKey: string, token: string) =>
  api<StripeIntentAnswer>(`/invoices/${invoiceId}/stripe/intent`, { method: 'POST', body: JSON.stringify({ idempotencyKey }) }, token);

export const confirmStripePayment = (invoiceId: string, paymentIntentId: string, token: string) =>
  api<{ status?: 'processing'; message?: string }>(`/invoices/${invoiceId}/stripe/confirm`, { method: 'POST', body: JSON.stringify({ paymentIntentId }) }, token);

export type StripeReturn = 'return' | 'refresh';

/** The ?stripe=… Stripe's setup pages sent the director back with, read once and cleared from the address. */
export function takeStripeReturn(): StripeReturn | undefined {
  const params = new URLSearchParams(window.location.search);
  const value = params.get('stripe');
  if (!params.has('stripe')) return undefined;
  params.delete('stripe');
  const rest = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  return value === 'return' || value === 'refresh' ? value : undefined;
}
