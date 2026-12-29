// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CenterSquareConnection, CenterStripeConnection, DashboardData, User } from '@compass/shared';
import { useSession } from '../../lib/session';
import type { StripeReturn } from '../../lib/stripe';
import { CardProviderChoice, StripeConnectPanel } from './StripeConnectPanel';

const director: User = { id: 'user-admin', centerId: 'center-1', name: 'Ada Lane', email: 'ada@sunny.test', role: 'admin', avatar: 'AL', classroomIds: [], childIds: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const connected: CenterStripeConnection = { status: 'connected', accountId: 'acct_sunny', mode: 'test', businessName: 'Sunny Days LLC', currency: 'USD', payoutsEnabled: true, createdAt: '2026-12-28T10:00:00Z', createdBy: 'Ada Lane', connectedAt: '2026-12-28T10:05:00Z' };
const square: CenterSquareConnection = { status: 'connected', merchantId: 'M1', locationId: 'L1', locationName: 'Main', currency: 'USD', locations: [], connectedAt: '2026-12-01T10:00:00Z', connectedBy: 'Ada Lane' };

function dataWith(stripeConnection?: CenterStripeConnection, extra: Partial<DashboardData> = {}, squareConnection?: CenterSquareConnection) {
  return { center: { id: 'center-1', name: 'Sunny Days', ...(stripeConnection ? { stripeConnection } : {}), ...(squareConnection ? { squareConnection } : {}) }, stripeConnect: { mode: 'test' }, ...extra } as unknown as DashboardData;
}

function renderWith(ui: React.ReactElement, answer: unknown = {}) {
  useSession.setState({ token: 'token', user: director });
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(answer));
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
  return fetchMock;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => useSession.setState({ token: null, user: null }));

describe('Stripe panel', () => {
  it('stays hidden when the server can’t add Stripe accounts', () => {
    renderWith(<StripeConnectPanel data={{ center: { id: 'center-1', name: 'Sunny Days' } } as unknown as DashboardData}/>);
    expect(screen.queryByRole('button', { name: /Add Stripe/ })).not.toBeInTheDocument();
  });

  it('sends the director to Stripe’s setup link from the server', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, search: '' });
    const fetchMock = renderWith(<StripeConnectPanel data={dataWith()}/>, { url: 'https://connect.stripe.com/setup/s/acct_sunny' });
    expect(screen.getByText('Test mode')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Add Stripe/ }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://connect.stripe.com/setup/s/acct_sunny'));
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/stripe/connect');
  });

  it('checks the account once when Stripe sends the director back', async () => {
    const fetchMock = renderWith(<StripeConnectPanel data={dataWith({ ...connected, status: 'onboarding' })} returned={'return' satisfies StripeReturn}/>, connected);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/stripe/connection/refresh', expect.objectContaining({ method: 'POST' })));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Continue Stripe setup/ })).toBeInTheDocument();
  });

  it('shows a connected account and turns it off after asking', async () => {
    const fetchMock = renderWith(<StripeConnectPanel data={dataWith(connected, { payments: { provider: 'stripe', mode: 'test', publishableKey: 'pk_test_x', accountId: 'acct_sunny', currency: 'USD' } })}/>);
    expect(screen.getByText('Sunny Days LLC')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Turn off/ }));
    expect(screen.getByText(/Your Stripe account and the payments already in it don’t change/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Turn off Stripe' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/stripe/connection', expect.objectContaining({ method: 'DELETE' }));
  });

  it('lets a director with Square and Stripe both connected choose where families pay', async () => {
    const both = dataWith(connected, { squareConnect: { environment: 'sandbox' }, payments: { provider: 'square', environment: 'sandbox', applicationId: 'sandbox-a', locationId: 'L1', currency: 'USD' } }, square);
    const fetchMock = renderWith(<CardProviderChoice data={both}/>);
    expect(screen.getByRole('radio', { name: /Square/ })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: /Stripe/ }));
    expect(fetchMock).toHaveBeenCalledWith('/api/payments/provider', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ provider: 'stripe' }) }));
  });

  it('offers no choice with only one connected', () => {
    renderWith(<CardProviderChoice data={dataWith(connected)}/>);
    expect(screen.queryByText('Where families pay')).not.toBeInTheDocument();
  });
});
