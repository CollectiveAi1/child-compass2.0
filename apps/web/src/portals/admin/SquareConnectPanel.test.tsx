// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CenterSquareConnection, DashboardData, User } from '@compass/shared';
import { useSession } from '../../lib/session';
import { squareReturnNote } from '../../lib/squareConnect';
import { SquareConnectPanel } from './SquareConnectPanel';

const director: User = { id: 'user-admin', centerId: 'center-1', name: 'Ada Lane', email: 'ada@sunny.test', role: 'admin', avatar: 'AL', classroomIds: [], childIds: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const linked: CenterSquareConnection = { status: 'connected', merchantId: 'M1', businessName: 'Sunny Days LLC', locationId: 'L1', locationName: 'Main Street', currency: 'USD', locations: [{ id: 'L1', name: 'Main Street', currency: 'USD' }, { id: 'L2', name: 'Oak Avenue', currency: 'USD' }], connectedAt: '2026-12-28T10:00:00Z', connectedBy: 'Ada Lane' };
const dataWith = (squareConnection?: CenterSquareConnection, squareConnect: DashboardData['squareConnect'] | null = { environment: 'sandbox' }) =>
  ({ center: { id: 'center-1', name: 'Sunny Days', ...(squareConnection ? { squareConnection } : {}) }, ...(squareConnect ? { squareConnect } : {}) }) as unknown as DashboardData;

function renderPanel(data: DashboardData, returned?: ReturnType<typeof squareReturnNote>) {
  useSession.setState({ token: 'token', user: director });
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({ ticket: 'ticket-123', startUrl: '/api/square/oauth/start' }));
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><SquareConnectPanel data={data} returned={returned}/></QueryClientProvider>);
  return fetchMock;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => useSession.setState({ token: null, user: null }));

describe('Card payments panel', () => {
  it('stays hidden when the server can’t link Square accounts', () => {
    renderPanel(dataWith(undefined, null));
    expect(screen.queryByText('Card payments')).not.toBeInTheDocument();
  });

  it('takes the director to Square in a form post that carries only the ticket', async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
    const fetchMock = renderPanel(dataWith());
    expect(screen.getByText('Test mode')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Connect Square/ }));
    await vi.waitFor(() => expect(submit).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/square/connect');
    const form = document.querySelector('form[action="/api/square/oauth/start"]') as HTMLFormElement;
    expect(form.method).toBe('post');
    expect(new FormData(form).get('ticket')).toBe('ticket-123');
    expect(form.action).not.toContain('ticket-123');
  });

  it('shows the linked account and lets the director change location or disconnect', async () => {
    const fetchMock = renderPanel(dataWith(linked));
    expect(screen.getByText('Sunny Days LLC')).toBeInTheDocument();
    expect(screen.getByText('Main Street')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change location' }));
    await userEvent.selectOptions(screen.getByRole('combobox'), 'L2');
    await userEvent.click(screen.getByRole('button', { name: 'Use this location' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/square/connection/location', expect.objectContaining({ method: 'POST', body: JSON.stringify({ locationId: 'L2' }) }));
    await userEvent.click(screen.getByRole('button', { name: /Disconnect/ }));
    expect(screen.getByText(/Payments already made stay in your Square account/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect Square' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/square/connection', expect.objectContaining({ method: 'DELETE' }));
  });

  it('asks to reconnect when Square stopped accepting the link', () => {
    renderPanel(dataWith({ ...linked, status: 'needs_reconnect' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/card payments are paused/);
    expect(screen.getByRole('button', { name: /Reconnect Square/ })).toBeInTheDocument();
  });

  it('asks for a location when the account has several, and explains what came back from Square', () => {
    renderPanel(dataWith({ ...linked, status: 'choose_location', locationId: undefined, locationName: undefined }), squareReturnNote('?square=choose_location'));
    expect(screen.getByRole('status')).toHaveTextContent(/Choose which of your Square locations/);
    expect(screen.getByRole('button', { name: 'Use this location' })).toBeInTheDocument();
    expect(squareReturnNote('?square=denied')?.tone).toBe('warn');
    expect(squareReturnNote('?square=nonsense')).toBeUndefined();
  });
});

describe('Card payments panel after Square sends the director back', () => {
  it('drops the “choose a location” note once a location is chosen', () => {
    renderPanel(dataWith(linked), squareReturnNote('?square=choose_location'));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
