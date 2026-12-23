// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CenterSubscription, DashboardData, SubscriptionView, User } from '@compass/shared';
import { ADVANCED_REPORT_LIST, PLANS } from '@compass/shared';
import { useSession } from '../../lib/session';
import { SubscriptionTab } from './SubscriptionTab';
import { ReportsTab } from './Reports';

const director: User = { id: 'user-admin', centerId: 'center-1', name: 'Ada Lane', email: 'ada@sunny.test', role: 'admin', avatar: 'AL', classroomIds: [], childIds: [] };
const data = { center: { id: 'center-1', name: 'Sunny Days' } } as unknown as DashboardData;
const plans = [PLANS.essentials, PLANS.professional];
const active: CenterSubscription = { plan: 'essentials', status: 'active', squareSubscriptionId: 'sub_1', squareCustomerId: 'c1', squareStatus: 'ACTIVE', paidThrough: '2027-01-17', card: 'Visa •••• 1111', updatedAt: '' };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function renderTab(view: SubscriptionView, after?: SubscriptionView) {
  useSession.setState({ token: 'token', user: director });
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => json(init?.method === 'POST' ? after ?? view : view));
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><SubscriptionTab/></QueryClientProvider>);
  return fetchMock;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => useSession.setState({ token: null, user: null }));

describe('Subscription tab', () => {
  it('shows the plan, usage and next charge', async () => {
    renderTab({ available: true, plans, enrolled: 70, limit: 75, subscription: active });
    expect(await screen.findByText('Essentials · $99.00/month')).toBeInTheDocument();
    expect(screen.getByText('70 of 75')).toBeInTheDocument();
    expect(screen.getByText('Visa •••• 1111')).toBeInTheDocument();
    expect(screen.getByText(/close to the Essentials limit/)).toBeInTheDocument();
  });

  it('upgrades after a confirmation that names the price and timing', async () => {
    const fetchMock = renderTab({ available: true, plans, enrolled: 10, limit: 75, subscription: active }, { available: true, plans, enrolled: 10, limit: 200, subscription: { ...active, pendingPlan: 'professional', pendingPlanOn: '2027-01-17' } });
    await userEvent.click(await screen.findByRole('button', { name: 'Upgrade to Professional' }));
    expect(screen.getByText(/\$179\.00 a month from your next billing date/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Professional' }));
    expect(await screen.findByText(/Moving to Professional/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/subscription/plan'))!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({ plan: 'professional' });
  });

  it('points a past-due center at Square’s invoice', async () => {
    renderTab({ available: true, plans, enrolled: 10, limit: 75, subscription: { ...active, status: 'past_due', pastDueSince: '2026-12-10', openInvoiceUrl: 'https://squareup.test/pay/1' } });
    expect(await screen.findByRole('link', { name: /Pay the open invoice/ })).toHaveAttribute('href', 'https://squareup.test/pay/1');
  });

  it('offers both plans to a center without one', async () => {
    renderTab({ available: true, plans, enrolled: 90 });
    expect(await screen.findByRole('button', { name: 'Choose Professional' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Choose Essentials' })).toBeDisabled();
  });
});

describe('Reports on Essentials', () => {
  it('keeps the standard reports and locks the advanced ones', () => {
    useSession.setState({ token: 'token', user: director });
    vi.stubGlobal('fetch', vi.fn(async () => json({})));
    const essentials = { ...data, documents: [], children: [], classrooms: [], staff: [], invoices: [], center: { ...data.center, subscription: active }, access: { plan: 'essentials', childLimit: 75, features: [] } } as unknown as DashboardData;
    render(<QueryClientProvider client={new QueryClient()}><ReportsTab data={essentials} onUpgrade={() => undefined}/></QueryClientProvider>);
    expect(screen.getAllByText('Professional')).toHaveLength(ADVANCED_REPORT_LIST.length);
    // Tuition payments and meal counts are standard reporting on every plan.
    expect(screen.getAllByRole('button', { name: /Preview/ })).toHaveLength(8);
    expect(screen.getByText('Tuition Payments & Balances')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Professional' })).toBeInTheDocument();
  });

  it('loads an advanced report from the server on Professional', async () => {
    useSession.setState({ token: 'token', user: director });
    const fetchMock = vi.fn(async () => json({ title: 'Enrollment Trends', columns: ['Month'], rows: [['December 2026']] }));
    vi.stubGlobal('fetch', fetchMock);
    const professional = { ...data, documents: [], children: [], classrooms: [], staff: [], invoices: [], access: { plan: 'professional', childLimit: 200, features: ['advanced_reports', 'training', 'priority_support'] } } as unknown as DashboardData;
    render(<QueryClientProvider client={new QueryClient()}><ReportsTab data={professional} onUpgrade={() => undefined}/></QueryClientProvider>);
    expect(screen.queryByText('Professional')).not.toBeInTheDocument();
    const previews = screen.getAllByRole('button', { name: /Preview/ });
    expect(previews).toHaveLength(8 + ADVANCED_REPORT_LIST.length);
    await userEvent.click(previews[8 + ADVANCED_REPORT_LIST.findIndex(report => report.id === 'enrollment-trends')]!);
    expect(fetchMock).toHaveBeenCalledWith('/api/reports/enrollment-trends', expect.anything());
    expect(await screen.findByText('December 2026')).toBeInTheDocument();
  });
});
