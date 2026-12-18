import type { PaymentsInfo } from '@compass/shared';

// Square's Web Payments SDK. The card form lives in Square's own iframe, so
// card numbers never touch this app; tokenize() hands back a one-time token
// that the API charges for the invoice amount.

/** Square's buyer-verification details. Square's current SDK expects these on every tokenize call. */
export interface SquareVerificationDetails {
  amount?: string;
  currencyCode?: string;
  intent: 'CHARGE' | 'STORE';
  customerInitiated: boolean;
  sellerKeyedIn: boolean;
  billingContact: { givenName?: string; familyName?: string; email?: string };
}
interface SquareTokenError { type?: string; field?: string; message?: string }
export interface SquareCard { attach(target: string | HTMLElement): Promise<void>; tokenize(details?: SquareVerificationDetails): Promise<{ status: string; token?: string; errors?: SquareTokenError[] }>; destroy(): Promise<boolean> }
interface SquarePayments { card(): Promise<SquareCard> }
interface SquareGlobal { payments(applicationId: string, locationId: string): SquarePayments }
declare global { interface Window { Square?: SquareGlobal } }

export const squareScriptUrl = (environment: PaymentsInfo['environment']) =>
  environment === 'production' ? 'https://web.squarecdn.com/v1/square.js' : 'https://sandbox.web.squarecdn.com/v1/square.js';

const loading = new Map<string, Promise<SquareGlobal>>();

export function loadSquare(environment: PaymentsInfo['environment']): Promise<SquareGlobal> {
  const src = squareScriptUrl(environment);
  if (window.Square) return Promise.resolve(window.Square);
  const pending = loading.get(src) ?? new Promise<SquareGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => window.Square ? resolve(window.Square) : reject(new Error('Square did not load.'));
    script.onerror = () => { loading.delete(src); script.remove(); reject(new Error('Square’s card form could not load. Check your connection and try again.')); };
    document.head.appendChild(script);
  });
  loading.set(src, pending);
  return pending;
}

/** Puts Square's card form inside `target`. */
export async function attachCard(info: PaymentsInfo, target: HTMLElement): Promise<SquareCard> {
  const square = await loadSquare(info.environment);
  const card = await square.payments(info.applicationId, info.locationId).card();
  await card.attach(target);
  return card;
}

/** The payer's name and email, split the way Square's billing contact wants them. */
export function billingContact(user?: { name?: string; email?: string }): SquareVerificationDetails['billingContact'] {
  const parts = (user?.name ?? '').trim().split(/\s+/).filter(Boolean);
  return {
    ...(parts.length ? { givenName: parts[0] } : {}),
    ...(parts.length > 1 ? { familyName: parts.slice(1).join(' ') } : {}),
    ...(user?.email ? { email: user.email } : {}),
  };
}

/** Verification details for charging `amountCents` once. */
export function chargeDetails(amountCents: number, currency: string, user?: { name?: string; email?: string }): SquareVerificationDetails {
  return { amount: (amountCents / 100).toFixed(2), currencyCode: currency, intent: 'CHARGE', customerInitiated: true, sellerKeyedIn: false, billingContact: billingContact(user) };
}

/** Verification details for saving a card that Square charges later. */
export function storeDetails(user?: { name?: string; email?: string }): SquareVerificationDetails {
  return { intent: 'STORE', customerInitiated: true, sellerKeyedIn: false, billingContact: billingContact(user) };
}

/** Turns the card form into a one-time token, or throws a message to show the payer. */
export async function tokenizeCard(card: SquareCard, details: SquareVerificationDetails): Promise<string> {
  const result = await card.tokenize(details);
  if (result.status === 'OK' && result.token) return result.token;
  // Keep Square's full answer in the console so a failed test can be traced.
  console.warn('Square tokenize', result.status, result.errors);
  const first = result.errors?.[0];
  if (first?.message) throw new Error(first.message);
  if (result.status === 'Cancel' || result.status === 'Abort') throw new Error('Card verification was cancelled. Please try again.');
  throw new Error('Check the card details and try again.');
}

export const newIdempotencyKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 45);
