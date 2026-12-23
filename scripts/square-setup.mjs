#!/usr/bin/env node
// Creates the Child Care Compass subscription plan in a Square account and
// prints the two plan variation IDs the app needs. Optionally makes a
// checkout link for each plan.
//
//   SQUARE_ACCESS_TOKEN=... SQUARE_ENVIRONMENT=sandbox node scripts/square-setup.mjs
//   SQUARE_ACCESS_TOKEN=... SQUARE_LOCATION_ID=... node scripts/square-setup.mjs --links
//
// Run it on your own computer with the token in your shell; never paste the
// token into chat or commit it. Sandbox is the default. Running it again makes
// a second plan, so run it once per Square account.
//
// Already made the plan in Square Dashboard? Skip this: copy the variation IDs
// from Dashboard (Items → Subscription plans → the plan → each variation) or
// from GET /v2/catalog/list?types=SUBSCRIPTION_PLAN_VARIATION.

import { randomUUID } from 'node:crypto';

const token = process.env.SQUARE_ACCESS_TOKEN?.trim();
const environment = (process.env.SQUARE_ENVIRONMENT ?? 'sandbox').trim().toLowerCase();
const locationId = process.env.SQUARE_LOCATION_ID?.trim();
const wantLinks = process.argv.includes('--links');

if (!token) { console.error('Set SQUARE_ACCESS_TOKEN in your shell first.'); process.exit(1); }
if (environment !== 'sandbox' && environment !== 'production') { console.error('SQUARE_ENVIRONMENT must be sandbox or production.'); process.exit(1); }
if (wantLinks && !locationId) { console.error('--links needs SQUARE_LOCATION_ID.'); process.exit(1); }

const base = environment === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';
const PLANS = [
  { key: 'ESSENTIALS', name: 'Essentials', amount: 9900 },
  { key: 'PROFESSIONAL', name: 'Professional', amount: 17900 },
];

async function square(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2025-01-23', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`Square refused ${path}:`, JSON.stringify(json.errors ?? json, null, 2));
    process.exit(1);
  }
  return json;
}

const plan = await square('/v2/catalog/object', {
  idempotency_key: randomUUID(),
  object: { type: 'SUBSCRIPTION_PLAN', id: '#child-care-compass', present_at_all_locations: true, subscription_plan_data: { name: 'Child Care Compass', all_items: false } },
});
const planId = plan.catalog_object.id;
console.log(`Plan "Child Care Compass": ${planId} (${environment})`);

const lines = [];
for (const item of PLANS) {
  const created = await square('/v2/catalog/object', {
    idempotency_key: randomUUID(),
    object: {
      type: 'SUBSCRIPTION_PLAN_VARIATION', id: `#${item.key.toLowerCase()}`, present_at_all_locations: true,
      subscription_plan_variation_data: {
        name: item.name, subscription_plan_id: planId,
        phases: [{ cadence: 'MONTHLY', ordinal: 0, pricing: { type: 'STATIC', price: { amount: item.amount, currency: 'USD' } } }],
      },
    },
  });
  const variationId = created.catalog_object.id;
  lines.push(`SQUARE_PLAN_${item.key}_ID=${variationId}`);
  if (wantLinks) {
    const link = await square('/v2/online-checkout/payment-links', {
      idempotency_key: randomUUID(),
      quick_pay: { name: `Child Care Compass ${item.name}`, price_money: { amount: item.amount, currency: 'USD' }, location_id: locationId },
      checkout_options: { subscription_plan_id: variationId, ask_for_shipping_address: false },
    });
    lines.push(`SQUARE_CHECKOUT_${item.key}_URL=${link.payment_link.url}`);
  }
}

console.log('\nAdd these to Vercel (Settings → Environment Variables):\n');
for (const line of lines) console.log(line);
