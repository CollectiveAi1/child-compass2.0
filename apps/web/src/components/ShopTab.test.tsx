// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopCatalog, User } from '@compass/shared';
import { useSession } from '../lib/session';
import { shopIsOpen } from '../hooks/useCompass';
import { ShopTab } from './ShopTab';

const director: User = { id: 'user-admin', centerId: 'center-1', name: 'Sarah Johnson', email: 'a@x.test', role: 'admin', avatar: 'SJ', classroomIds: [], childIds: [] };
const product = { id: 'p1', name: 'Pre-K Readiness', description: 'A short course', kind: 'course', priceLabel: '$49', productUrl: 'https://shop.test/p1', checkoutUrl: 'https://shop.test/buy/p1' } as ShopCatalog['products'][number];

function renderShop(catalog: ShopCatalog, isAdmin = true) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(catalog), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ShopTab centerName="Scotts Center" isAdmin={isAdmin}/></QueryClientProvider>);
}

describe('shopIsOpen', () => {
  it('stays closed until a Thinkific store is connected', () => {
    expect(shopIsOpen(undefined)).toBe(false);
    expect(shopIsOpen({ status: 'not_configured', products: [] })).toBe(false);
    expect(shopIsOpen({ status: 'unavailable', products: [] })).toBe(false);
  });
  it('opens when the store is live, or a synced catalog is on hand', () => {
    expect(shopIsOpen({ status: 'live', products: [] })).toBe(true);
    expect(shopIsOpen({ status: 'unavailable', products: [product] })).toBe(true);
  });
});

describe('ShopTab', () => {
  beforeEach(() => { useSession.setState({ token: 'token', user: director }); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('never shows developer setup steps, even to the director', async () => {
    renderShop({ status: 'not_configured', products: [] });
    await screen.findByText('Courses & resources');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.queryByText(/THINKIFIC_API_KEY/)).toBeNull();
    expect(screen.queryByText(/environment variables/i)).toBeNull();
    expect(screen.queryByText(/Connect your Thinkific store/)).toBeNull();
  });

  it('shows the products once the store is live', async () => {
    renderShop({ status: 'live', products: [product] }, false);
    expect(await screen.findByText('Pre-K Readiness')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buy Pre-K Readiness' })).toHaveAttribute('href', 'https://shop.test/buy/p1');
  });
});
