import type { PaymentsInfo } from '@compass/shared';

// Card payments through Square. A family pays an invoice in the parent portal:
// Square's Web Payments SDK turns the card into a one-time token in the
// browser (card numbers never reach this server), and the API charges that
// token for the invoice's own amount with Square's Payments API.
//
// Environment:
//   SQUARE_ACCESS_TOKEN    access token (Square Developer → app → Credentials). Server only.
//   SQUARE_APPLICATION_ID  application ID from the same page. Public: the browser needs it.
//   SQUARE_LOCATION_ID     the business location that receives the money (Developer → app → Locations). Public.
//   SQUARE_ENVIRONMENT     "sandbox" (default, test cards only) or "production" (real money).
//   SQUARE_CURRENCY        optional, defaults to USD. Must match the location's currency.

export const SQUARE_VERSION = '2025-01-23';
const REQUEST_TIMEOUT_MS = 8_000;

type FetchLike = typeof fetch;
export type SquareEnvironment = 'sandbox' | 'production';

export interface SquareConfig {
  accessToken: string;
  applicationId: string;
  locationId: string;
  environment: SquareEnvironment;
  currency: string;
}

export interface ChargeRequest {
  /** The one-time card token from the Web Payments SDK. */
  sourceId: string;
  /** Square refuses a second charge with the same key, so a retried request can't pay twice. */
  idempotencyKey: string;
  amountCents: number;
  /** Shown on the Square transaction so the center can match it to the invoice. */
  referenceId: string;
  note: string;
  /** From the SDK's buyer verification (3-D Secure), when the card asked for it. */
  verificationToken?: string;
  /** Platform fee Square moves from the center's payment to the app developer's account (needs the PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS scope). */
  appFeeCents?: number;
}

export interface ChargeResult {
  paymentId: string;
  status: string;
  receiptUrl?: string;
  cardBrand?: string;
  last4?: string;
}

export interface PaymentService {
  info: PaymentsInfo;
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/** A charge Square refused or could not run; message is safe to show the family. */
export class PaymentError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

/** Square's codes for an access token it no longer accepts (revoked by the seller, or expired). */
export const TOKEN_REJECTED = new Set(['UNAUTHORIZED', 'ACCESS_TOKEN_EXPIRED', 'ACCESS_TOKEN_REVOKED', 'INSUFFICIENT_SCOPES', 'http_401']);

export function readSquareConfig(env: NodeJS.ProcessEnv = process.env): SquareConfig | null {
  const accessToken = env.SQUARE_ACCESS_TOKEN?.trim();
  const applicationId = env.SQUARE_APPLICATION_ID?.trim();
  const locationId = env.SQUARE_LOCATION_ID?.trim();
  if (!accessToken && !applicationId && !locationId) return null;
  if (!accessToken || !applicationId || !locationId) {
    throw new Error('Square payments need SQUARE_ACCESS_TOKEN, SQUARE_APPLICATION_ID and SQUARE_LOCATION_ID together. Card payments stay off until all three are set.');
  }
  const environment = (env.SQUARE_ENVIRONMENT?.trim().toLowerCase() || 'sandbox') as SquareEnvironment;
  if (environment !== 'sandbox' && environment !== 'production') throw new Error('SQUARE_ENVIRONMENT must be "sandbox" or "production".');
  // A sandbox application ID starts with "sandbox-"; mixing them fails at Square with a confusing error.
  if ((environment === 'sandbox') !== applicationId.startsWith('sandbox-')) {
    throw new Error(`SQUARE_APPLICATION_ID does not look like a ${environment} application ID. Use the ${environment} credentials from the Square Developer dashboard.`);
  }
  const currency = (env.SQUARE_CURRENCY?.trim().toUpperCase() || 'USD');
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('SQUARE_CURRENCY must be a three-letter currency code such as USD.');
  return { accessToken, applicationId, locationId, environment, currency };
}

export const apiBase = (environment: SquareEnvironment) => environment === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';

interface SquareErrorBody { errors?: { code?: string; detail?: string; category?: string }[] }
interface SquarePaymentBody extends SquareErrorBody {
  payment?: { id?: string; status?: string; receipt_url?: string; card_details?: { card?: { card_brand?: string; last_4?: string } } };
}

// Square's card error codes, worded for a parent at checkout.
const FRIENDLY: Record<string, string> = {
  CARD_DECLINED: 'Your card was declined. Please try another card or contact your bank.',
  GENERIC_DECLINE: 'Your card was declined. Please try another card or contact your bank.',
  INSUFFICIENT_FUNDS: 'Your card was declined for insufficient funds.',
  CVV_FAILURE: 'The security code (CVV) didn’t match. Please check it and try again.',
  ADDRESS_VERIFICATION_FAILURE: 'The postal code didn’t match your card. Please check it and try again.',
  INVALID_EXPIRATION: 'The card’s expiration date isn’t valid.',
  EXPIRATION_FAILURE: 'This card has expired. Please use another card.',
  INVALID_CARD: 'This card number isn’t valid.',
  INVALID_CARD_DATA: 'This card number isn’t valid.',
  CARD_NOT_SUPPORTED: 'This card type isn’t accepted. Please use another card.',
  CARD_DECLINED_VERIFICATION_REQUIRED: 'Your bank needs to verify this payment. Please try again and complete the check.',
  CARD_TOKEN_USED: 'This card entry was already used. Please enter your card again.',
  CARD_TOKEN_EXPIRED: 'The card entry timed out. Please enter your card again.',
  TRANSACTION_LIMIT: 'This payment is over your card’s limit. Please use another card.',
};

export function createSquarePayments(config: SquareConfig, fetchImpl: FetchLike = fetch): PaymentService {
  const info: PaymentsInfo = { provider: 'square', environment: config.environment, applicationId: config.applicationId, locationId: config.locationId, currency: config.currency };
  return {
    info,
    async charge(request) {
      const body = {
        source_id: request.sourceId,
        idempotency_key: request.idempotencyKey,
        amount_money: { amount: request.amountCents, currency: config.currency },
        location_id: config.locationId,
        reference_id: request.referenceId.slice(0, 40),
        note: request.note.slice(0, 500),
        autocomplete: true,
        ...(request.verificationToken ? { verification_token: request.verificationToken } : {}),
        ...(request.appFeeCents && request.appFeeCents > 0 ? { app_fee_money: { amount: request.appFeeCents, currency: config.currency } } : {}),
      };
      let response: Response;
      try {
        response = await fetchImpl(`${apiBase(config.environment)}/v2/payments`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.accessToken}`, 'Square-Version': SQUARE_VERSION, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new PaymentError('We couldn’t reach the card processor. Nothing was charged; please try again in a minute.', 'square_unreachable', 502);
      }
      const json = await response.json().catch(() => ({})) as SquarePaymentBody;
      const payment = json.payment;
      if (!response.ok || !payment?.id) {
        const first = json.errors?.[0];
        const code = first?.code ?? `http_${response.status}`;
        if (first?.category === 'PAYMENT_METHOD_ERROR' || FRIENDLY[code]) {
          throw new PaymentError(FRIENDLY[code] ?? 'Your card was declined. Please try another card.', code, 402);
        }
        // Credentials, location or request problems are the center's to fix, not the family's.
        console.error('Square payment failed', response.status, code, first?.detail);
        throw new PaymentError('Card payments aren’t working right now. Nothing was charged; please contact the center office.', code, 502);
      }
      return {
        paymentId: payment.id,
        status: payment.status ?? 'UNKNOWN',
        receiptUrl: payment.receipt_url,
        cardBrand: payment.card_details?.card?.card_brand,
        last4: payment.card_details?.card?.last_4,
      };
    },
  };
}

/** Square payments from the environment, or undefined while they aren't set up. */
export function createPaymentsFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): PaymentService | undefined {
  const config = readSquareConfig(env);
  return config ? createSquarePayments(config, fetchImpl) : undefined;
}

const BRANDS: Record<string, string> = { VISA: 'Visa', MASTERCARD: 'Mastercard', AMERICAN_EXPRESS: 'Amex', DISCOVER: 'Discover', DISCOVER_DINERS: 'Diners Club', JCB: 'JCB', CHINA_UNIONPAY: 'UnionPay', SQUARE_GIFT_CARD: 'Square gift card', INTERAC: 'Interac', EFTPOS: 'eftpos', FELICA: 'FeliCa', EBT: 'EBT' };

/** "Visa •••• 1111 (Square)" for the invoice's payment method. */
export function describeCard(result: Pick<ChargeResult, 'cardBrand' | 'last4'>) {
  const brand = result.cardBrand ? BRANDS[result.cardBrand] ?? 'Card' : 'Card';
  return result.last4 ? `${brand} •••• ${result.last4} (Square)` : `${brand} (Square)`;
}
