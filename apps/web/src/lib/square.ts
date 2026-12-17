import type { PaymentsInfo } from '@compass/shared';

// Square's Web Payments SDK. The card form lives in Square's own iframe, so
// card numbers never touch this app; tokenize() hands back a one-time token
// that the API charges for the invoice amount.

export interface SquareCard { attach(target: string | HTMLElement): Promise<void>; tokenize(): Promise<{ status: string; token?: string; errors?: { message: string }[] }>; destroy(): Promise<boolean> }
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

/** Turns the card form into a one-time token, or throws a message to show the parent. */
export async function tokenizeCard(card: SquareCard): Promise<string> {
  const result = await card.tokenize();
  if (result.status === 'OK' && result.token) return result.token;
  throw new Error(result.errors?.[0]?.message ?? 'Check the card details and try again.');
}

export const newIdempotencyKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 45);
