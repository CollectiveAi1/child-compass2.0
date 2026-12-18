import { describe, expect, it } from 'vitest';
import { billingContact, chargeDetails, storeDetails } from './square';

describe('Square verification details', () => {
  it('splits the payer name and keeps the email', () => {
    expect(billingContact({ name: 'Mary Ann Lee', email: 'm@x.test' })).toEqual({ givenName: 'Mary', familyName: 'Ann Lee', email: 'm@x.test' });
    expect(billingContact({ name: 'Prince' })).toEqual({ givenName: 'Prince' });
    expect(billingContact()).toEqual({});
  });

  it('charges in dollars and stores without an amount', () => {
    expect(chargeDetails(100, 'USD').amount).toBe('1.00');
    expect(chargeDetails(100, 'USD').intent).toBe('CHARGE');
    const store = storeDetails({ name: 'Devon Scott' });
    expect(store.intent).toBe('STORE');
    expect(store.amount).toBeUndefined();
  });
});
