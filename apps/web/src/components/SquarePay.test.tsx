// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Invoice, PaymentsInfo, User } from '@compass/shared';
import { useSession } from '../lib/session';
import { squareScriptUrl } from '../lib/square';

const square = vi.hoisted(() => ({ tokenize: vi.fn(), destroy: vi.fn(async () => true) }));
vi.mock('../lib/square', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/square')>(),
  attachCard: vi.fn(async () => ({ attach: vi.fn(), tokenize: square.tokenize, destroy: square.destroy })),
}));

import { SquarePayModal } from './SquarePay';

const parent: User = { id: 'user-parent', centerId: 'center-1', name: 'Alex Morgan', email: 'p@x.test', role: 'parent', avatar: 'AM', classroomIds: [], childIds: ['child-1'] };
const invoice: Invoice = { id: 'invoice-1', centerId: 'center-1', guardianId: 'user-parent', childId: 'child-1', amount: 124000, dueDate: '2026-12-20', status: 'due', description: 'July tuition' };
const payments: PaymentsInfo = { provider: 'square', environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', locationId: 'LOC123', currency: 'USD' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function renderModal(onClose = vi.fn()) {
  useSession.setState({ token: 'token', user: parent });
  render(<QueryClientProvider client={new QueryClient()}><SquarePayModal invoice={invoice} payments={payments} onClose={onClose}/></QueryClientProvider>);
  return onClose;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); square.tokenize.mockReset(); });

describe('Square card payment', () => {
  it('loads the sandbox or production SDK to match the server', () => {
    expect(squareScriptUrl('sandbox')).toBe('https://sandbox.web.squarecdn.com/v1/square.js');
    expect(squareScriptUrl('production')).toBe('https://web.squarecdn.com/v1/square.js');
  });

  it('sends only the card token and an idempotency key, then closes', async () => {
    square.tokenize.mockResolvedValue({ status: 'OK', token: 'cnon:card-nonce-ok' });
    const fetchMock = vi.fn(async () => json({ ...invoice, status: 'paid' }));
    vi.stubGlobal('fetch', fetchMock);
    const onClose = renderModal();
    expect(screen.getByText(/Test mode/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Pay $1,240.00' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/invoices/invoice-1/pay');
    const body = JSON.parse(String(init.body));
    expect(body.sourceId).toBe('cnon:card-nonce-ok');
    expect(body.idempotencyKey.length).toBeGreaterThanOrEqual(8);
    expect(body.amount).toBeUndefined();
    // Square's SDK needs buyer-verification details on tokenize, or it rejects valid cards.
    expect(square.tokenize).toHaveBeenCalledWith({ amount: '1240.00', currencyCode: 'USD', intent: 'CHARGE', customerInitiated: true, sellerKeyedIn: false, billingContact: { givenName: 'Alex', familyName: 'Morgan', email: 'p@x.test' } });
  });

  it('shows Square\u2019s own reason when the card form rejects the entry', async () => {
    square.tokenize.mockResolvedValue({ status: 'Invalid', errors: [{ type: 'VALIDATION_ERROR', field: 'cardNumber', message: 'Card number is not valid' }] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderModal();
    await userEvent.click(await screen.findByRole('button', { name: 'Pay $1,240.00' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Card number is not valid');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a decline and stays open', async () => {
    square.tokenize.mockResolvedValue({ status: 'OK', token: 'cnon:card-nonce-declined' });
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'payment_failed', message: 'Your card was declined. Try another card.' }, 402)));
    const onClose = renderModal();
    await userEvent.click(await screen.findByRole('button', { name: 'Pay $1,240.00' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your card was declined');
    expect(onClose).not.toHaveBeenCalled();
  });
});
