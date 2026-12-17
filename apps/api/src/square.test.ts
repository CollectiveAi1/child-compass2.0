import { describe, expect, it, vi } from 'vitest';
import { createPaymentsFromEnv, createSquarePayments, describeCard, PaymentError, readSquareConfig, type SquareConfig } from './square';

const env = { SQUARE_ACCESS_TOKEN: 'EAAA-secret', SQUARE_APPLICATION_ID: 'sandbox-sq0idb-app', SQUARE_LOCATION_ID: 'LOC123' };
const config: SquareConfig = { accessToken: 'EAAA-secret', applicationId: 'sandbox-sq0idb-app', locationId: 'LOC123', environment: 'sandbox', currency: 'USD' };
const charge = { sourceId: 'cnon:card-nonce-ok', idempotencyKey: 'key-12345678', amountCents: 124000, referenceId: 'invoice-1', note: 'Scotts Center: July tuition' };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('Square configuration', () => {
  it('is off when no Square variables are set', () => {
    expect(readSquareConfig({})).toBeNull();
    expect(createPaymentsFromEnv({})).toBeUndefined();
  });

  it('defaults to the sandbox and USD', () => {
    expect(readSquareConfig(env)).toEqual(config);
  });

  it('refuses a half-finished setup', () => {
    expect(() => readSquareConfig({ SQUARE_ACCESS_TOKEN: 'x' })).toThrow(/SQUARE_APPLICATION_ID/);
  });

  it('refuses a sandbox app ID in production and the reverse', () => {
    expect(() => readSquareConfig({ ...env, SQUARE_ENVIRONMENT: 'production' })).toThrow();
    expect(() => readSquareConfig({ ...env, SQUARE_APPLICATION_ID: 'sq0idp-live' })).toThrow();
    expect(readSquareConfig({ ...env, SQUARE_APPLICATION_ID: 'sq0idp-live', SQUARE_ENVIRONMENT: 'production' })?.environment).toBe('production');
    expect(() => readSquareConfig({ ...env, SQUARE_ENVIRONMENT: 'live' })).toThrow();
  });

  it('only exposes public values to the browser', () => {
    const service = createSquarePayments(config, vi.fn());
    expect(service.info).toEqual({ provider: 'square', environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', locationId: 'LOC123', currency: 'USD' });
    expect(JSON.stringify(service.info)).not.toContain('EAAA');
  });
});

describe('Square charges', () => {
  it('charges the token for the given amount with an idempotency key', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => json({ payment: { id: 'PAY1', status: 'COMPLETED', receipt_url: 'https://squareup.com/receipt/preview/PAY1', card_details: { card: { card_brand: 'VISA', last_4: '1111' } } } }));
    const result = await createSquarePayments(config, fetchMock).charge(charge);
    expect(result).toEqual({ paymentId: 'PAY1', status: 'COMPLETED', receiptUrl: 'https://squareup.com/receipt/preview/PAY1', cardBrand: 'VISA', last4: '1111' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://connect.squareupsandbox.com/v2/payments');
    const headers = new Headers(init!.headers);
    expect(headers.get('Authorization')).toBe('Bearer EAAA-secret');
    expect(headers.get('Square-Version')).toBeTruthy();
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ source_id: 'cnon:card-nonce-ok', idempotency_key: 'key-12345678', amount_money: { amount: 124000, currency: 'USD' }, location_id: 'LOC123', reference_id: 'invoice-1', autocomplete: true });
  });

  it('uses the production host in production', async () => {
    const fetchMock = vi.fn(async () => json({ payment: { id: 'PAY2', status: 'COMPLETED' } }));
    await createSquarePayments({ ...config, environment: 'production', applicationId: 'sq0idp-live' }, fetchMock).charge(charge);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://connect.squareup.com/v2/payments');
  });

  it('turns a decline into a friendly 402', async () => {
    const fetchMock = vi.fn(async () => json({ errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'INSUFFICIENT_FUNDS', detail: 'raw detail' }] }, 400));
    const error = await createSquarePayments(config, fetchMock).charge(charge).catch(e => e);
    expect(error).toBeInstanceOf(PaymentError);
    expect(error.status).toBe(402);
    expect(error.code).toBe('INSUFFICIENT_FUNDS');
    expect(error.message).not.toContain('raw detail');
  });

  it('reports a Square outage as 502 without charging', async () => {
    const down = await createSquarePayments(config, vi.fn(async () => { throw new TypeError('fetch failed'); })).charge(charge).catch(e => e);
    expect(down).toMatchObject({ status: 502 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const auth = await createSquarePayments(config, vi.fn(async () => json({ errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED' }] }, 401))).charge(charge).catch(e => e);
    expect(auth).toMatchObject({ status: 502 });
    expect(auth.message).toMatch(/Nothing was charged/);
  });

  it('describes the card that paid', () => {
    expect(describeCard({ cardBrand: 'VISA', last4: '1111' })).toBe('Visa •••• 1111 (Square)');
    expect(describeCard({})).toBe('Card (Square)');
  });
});
