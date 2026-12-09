import { useMemo, useState } from 'react';
import { ExternalLink, GraduationCap, Layers, Lock, PlugZap, RefreshCw, Search, ShoppingBag, Users } from 'lucide-react';
import type { ShopProduct, ShopProductKind } from '@compass/shared';
import { Button } from './ui';
import { useShopCatalog } from '../hooks/useCompass';

const KIND_LABEL: Record<ShopProductKind, string> = { course: 'Course', bundle: 'Bundle', community: 'Community', other: 'Product' };
const KIND_ICON: Record<ShopProductKind, typeof GraduationCap> = { course: GraduationCap, bundle: Layers, community: Users, other: ShoppingBag };

function ProductCard({ product }: { product: ShopProduct }) {
  const Icon = KIND_ICON[product.kind];
  return <article className="shop-card">
    <div className="shop-card-media">
      {product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer"/> : <span className="shop-card-placeholder"><Icon size={30}/></span>}
      <span className="shop-kind"><Icon size={12}/> {KIND_LABEL[product.kind]}</span>
    </div>
    <div className="shop-card-body">
      <h3>{product.name}</h3>
      {product.description ? <p>{product.description}</p> : null}
    </div>
    <footer>
      <strong className="shop-price">{product.priceLabel}</strong>
      <div className="shop-card-actions">
        <a className="button button-soft button-compact" href={product.productUrl} target="_blank" rel="noopener noreferrer">Details <ExternalLink size={13}/></a>
        <a className="button button-primary button-compact" href={product.checkoutUrl} target="_blank" rel="noopener noreferrer" aria-label={`Buy ${product.name}`}>Buy now <ExternalLink size={13}/></a>
      </div>
    </footer>
  </article>;
}

// The center's Thinkific storefront, shared by every portal. Families and
// staff browse here; purchases complete on Thinkific's own secure checkout in
// a new tab, so no card details ever pass through Child Care Compass.
export function ShopTab({ centerName, isAdmin = false }: { centerName: string; isAdmin?: boolean }) {
  const { data: catalog, isLoading, isError, refetch, refresh } = useShopCatalog();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<ShopProductKind | 'all'>('all');

  const products = useMemo(() => catalog?.products ?? [], [catalog]);
  const kinds = useMemo(() => [...new Set(products.map(product => product.kind))], [products]);
  const visible = products.filter(product =>
    (kind === 'all' || product.kind === kind)
    && `${product.name} ${product.description}`.toLowerCase().includes(search.trim().toLowerCase()));

  const status = isError ? 'unavailable' : catalog?.status;
  const updated = catalog?.updatedAt ? new Date(catalog.updatedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;

  return <section className="shop-page">
    <header className="shop-hero">
      <div>
        <p className="eyebrow"><ShoppingBag size={14}/> {centerName} Shop</p>
        <h1>Courses &amp; resources</h1>
        <p>Programs and learning products from {centerName}. Checkout opens securely on our Thinkific store.</p>
      </div>
      {isAdmin && status === 'live' ? <div className="shop-admin-actions">
        <span className="shop-status live"><i/> Live from Thinkific</span>
        <Button className="button-soft button-compact" disabled={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw size={14}/> {refresh.isPending ? 'Syncing…' : 'Refresh catalog'}</Button>
      </div> : null}
    </header>

    {isAdmin && status === 'live' ? <p className="shop-meta">
      {products.length} published {products.length === 1 ? 'product' : 'products'}{updated ? ` · synced ${updated}` : ''}
      {catalog?.storeUrl ? <> · <a href={catalog.storeUrl} target="_blank" rel="noopener noreferrer">Open Thinkific store <ExternalLink size={11}/></a></> : null}
    </p> : null}

    {isLoading ? <p className="empty-note">Loading the store…</p> : null}

    {status === 'not_configured' ? isAdmin
      ? <article className="panel shop-setup">
          <span className="shop-setup-icon"><PlugZap size={22}/></span>
          <div>
            <h2>Connect your Thinkific store</h2>
            <p>The shop goes live for families and staff as soon as the server has your Thinkific credentials. Add these environment variables to the deployment (Vercel → Project → Settings → Environment Variables), then redeploy:</p>
            <ul>
              <li><code>THINKIFIC_API_KEY</code>: your Admin API key (Thinkific → Settings → Code &amp; analytics → API)</li>
              <li><code>THINKIFIC_SUBDOMAIN</code>: the first part of your Thinkific address, e.g. <code>brightpath</code> for brightpath.thinkific.com</li>
              <li><code>THINKIFIC_STORE_URL</code> <em>(optional)</em>: your custom domain if you use one, e.g. https://learn.brightpath.com</li>
            </ul>
            <p className="shop-lock"><Lock size={13}/> The API key stays on the server. It never reaches anyone’s browser.</p>
          </div>
        </article>
      : <article className="panel shop-empty"><ShoppingBag size={26}/><h2>The shop is opening soon</h2><p>{centerName} is getting its courses and resources ready. Check back shortly.</p></article>
      : null}

    {status === 'unavailable' ? <div className="shop-alert" role="status">
      <span>{products.length ? 'Showing the last synced catalog. The store couldn’t be reached just now.' : 'The store couldn’t be reached just now.'}</span>
      <Button className="button-ghost button-compact" onClick={() => void (isAdmin ? refresh.mutate() : refetch())}><RefreshCw size={13}/> Try again</Button>
    </div> : null}

    {products.length ? <>
      <div className="shop-toolbar">
        <label className="search-box"><Search size={17}/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search courses and resources…" aria-label="Search the shop"/></label>
        {kinds.length > 1 ? <div className="filter-chips">
          <button className={kind === 'all' ? 'active' : ''} onClick={() => setKind('all')}>All</button>
          {kinds.map(item => <button key={item} className={kind === item ? 'active' : ''} onClick={() => setKind(item)}>{KIND_LABEL[item]}s</button>)}
        </div> : null}
      </div>
      <div className="shop-grid">{visible.map(product => <ProductCard key={product.id} product={product}/>)}</div>
      {!visible.length ? <p className="empty-note">Nothing matches that search.</p> : null}
    </> : status === 'live' ? <article className="panel shop-empty"><ShoppingBag size={26}/><h2>No products published yet</h2><p>{isAdmin ? 'Publish a course or bundle in Thinkific (not hidden or private) and it will appear here.' : 'New courses and resources will appear here soon.'}</p></article> : null}
  </section>;
}
