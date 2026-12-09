import type { ShopCatalog, ShopProduct, ShopProductKind } from '@compass/shared';

// Server-side Thinkific storefront. The Admin API key is read from the
// environment and only ever sent to api.thinkific.com; the app receives a
// cleaned, public-only catalog (published, visible products) with links that
// open Thinkific's own hosted checkout.
//
// Environment:
//   THINKIFIC_API_KEY    Admin API key (Thinkific → Settings → Code & analytics → API)
//   THINKIFIC_SUBDOMAIN  school subdomain, e.g. "brightpath" for brightpath.thinkific.com
//   THINKIFIC_STORE_URL  optional custom domain for customer-facing links, e.g. https://learn.brightpath.com

const API_BASE = 'https://api.thinkific.com/api/public/v1';
const CACHE_MS = 5 * 60_000;
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const REQUEST_TIMEOUT_MS = 8_000;

interface ThinkificPrice {
  id?: number | string;
  is_primary?: boolean;
  price?: string | number | null;
  currency?: string | null;
  price_type?: string | null;
  number_of_payments?: number | null;
}

interface ThinkificProduct {
  id: number | string;
  name?: string;
  slug?: string;
  status?: string;
  hidden?: boolean;
  private?: boolean;
  position?: number;
  description?: string | null;
  card_image_url?: string | null;
  productable_type?: string | null;
  price?: string | number | null;
  product_prices?: ThinkificPrice[];
}

interface ThinkificPage {
  items?: ThinkificProduct[];
  meta?: { pagination?: { next_page?: number | null } };
}

interface ShopConfig { apiKey: string; subdomain: string; storeUrl: string }

type FetchLike = typeof fetch;

export interface ShopService { catalog(options?: { refresh?: boolean }): Promise<ShopCatalog> }

function readConfig(env: NodeJS.ProcessEnv): ShopConfig | null {
  const apiKey = env.THINKIFIC_API_KEY?.trim();
  const subdomain = env.THINKIFIC_SUBDOMAIN?.trim().toLowerCase();
  if (!apiKey || !subdomain || !/^[a-z0-9][a-z0-9-]*$/.test(subdomain)) return null;
  const custom = env.THINKIFIC_STORE_URL?.trim().replace(/\/+$/, '');
  const storeUrl = custom && /^https:\/\/[^\s/]+$/i.test(custom) ? custom : `https://${subdomain}.thinkific.com`;
  return { apiKey, subdomain, storeUrl };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

// Descriptions arrive as HTML; the app only shows a short plain-text teaser.
function plainText(html: string | null | undefined, limit = 220): string {
  const text = (html ?? '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, entity: string) => ENTITIES[entity] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function kindOf(type: string | null | undefined): ShopProductKind {
  const value = (type ?? '').toLowerCase();
  if (value === 'course') return 'course';
  if (value === 'bundle') return 'bundle';
  if (value === 'community') return 'community';
  return 'other';
}

function priceLabel(product: ThinkificProduct): { label: string; priceId?: string } {
  const prices = product.product_prices ?? [];
  const primary = prices.find(price => price.is_primary) ?? prices[0];
  const amount = Number(primary?.price ?? product.price ?? 0);
  const type = (primary?.price_type ?? '').toLowerCase();
  const priceId = primary?.id !== undefined ? String(primary.id) : undefined;
  if (type === 'free' || !Number.isFinite(amount) || amount <= 0) return { label: 'Free', priceId };
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat('en-US', { style: 'currency', currency: (primary?.currency || 'USD').toUpperCase() }).format(amount);
  } catch {
    formatted = `$${amount.toFixed(2)}`;
  }
  if (type === 'subscription') return { label: `${formatted} subscription`, priceId };
  if (type === 'payment_plan' && primary?.number_of_payments) return { label: `${primary.number_of_payments} payments of ${formatted}`, priceId };
  return { label: formatted, priceId };
}

function toShopProduct(product: ThinkificProduct, storeUrl: string): ShopProduct | null {
  if (!product.name || !product.slug) return null;
  const kind = kindOf(product.productable_type);
  const slug = encodeURIComponent(product.slug);
  const { label, priceId } = priceLabel(product);
  const checkoutUrl = `${storeUrl}/enroll/${encodeURIComponent(String(product.id))}${priceId ? `?price_id=${encodeURIComponent(priceId)}` : ''}`;
  const landing = kind === 'course' ? `${storeUrl}/courses/${slug}` : kind === 'bundle' ? `${storeUrl}/bundles/${slug}` : checkoutUrl;
  const image = product.card_image_url?.trim();
  return {
    id: String(product.id), name: product.name, kind, description: plainText(product.description),
    imageUrl: image && /^https:\/\//i.test(image) ? image : undefined,
    priceLabel: label, productUrl: landing, checkoutUrl,
  };
}

async function fetchProducts(config: ShopConfig, fetchImpl: FetchLike): Promise<ShopProduct[]> {
  const products: ThinkificProduct[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await fetchImpl(`${API_BASE}/products?page=${page}&limit=${PAGE_SIZE}`, {
      headers: { 'X-Auth-API-Key': config.apiKey, 'X-Auth-Subdomain': config.subdomain, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Thinkific responded ${response.status}`);
    const body = await response.json() as ThinkificPage;
    products.push(...(body.items ?? []));
    if (!body.meta?.pagination?.next_page) break;
  }
  return products
    .filter(product => (product.status ?? 'published') === 'published' && !product.hidden && !product.private)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map(product => toShopProduct(product, config.storeUrl))
    .filter((product): product is ShopProduct => product !== null);
}

export function createThinkificShop(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): ShopService {
  let cached: { products: ShopProduct[]; updatedAt: string; fetchedAt: number } | null = null;
  return {
    async catalog({ refresh = false } = {}) {
      const config = readConfig(env);
      if (!config) return { status: 'not_configured', products: [] };
      if (!refresh && cached && Date.now() - cached.fetchedAt < CACHE_MS) {
        return { status: 'live', storeUrl: config.storeUrl, products: cached.products, updatedAt: cached.updatedAt };
      }
      try {
        const products = await fetchProducts(config, fetchImpl);
        const now = new Date();
        cached = { products, updatedAt: now.toISOString(), fetchedAt: now.getTime() };
        return { status: 'live', storeUrl: config.storeUrl, products, updatedAt: cached.updatedAt };
      } catch (error) {
        console.error('Thinkific catalog fetch failed:', error instanceof Error ? error.message : error);
        // Keep the last good catalog on screen rather than emptying the shop.
        return { status: 'unavailable', storeUrl: config.storeUrl, products: cached?.products ?? [], updatedAt: cached?.updatedAt };
      }
    },
  };
}
