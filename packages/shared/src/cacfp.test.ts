import { describe, expect, it } from 'vitest';
import { calculateClaim, checkServings, claimDeadlines, DEFAULT_CACFP_SETTINGS, missingComponents, rateScheduleFor, siteToday, type CacfpContext, type CacfpProfile, type CacfpServing, type CacfpSettings } from './cacfp';

const children = ['a', 'b', 'c', 'd'].map(id => ({ id, classroomId: 'room-1', firstName: id.toUpperCase(), lastName: 'Test' }));
const profile = (childId: string, category: CacfpProfile['category'], extra: Partial<CacfpProfile> = {}): CacfpProfile => ({
  id: `p-${childId}`, centerId: 'c', childId, enrollmentFormDate: '2026-08-01', effectiveDate: '2026-08-01', category, determinationDate: '2026-08-01', titleXX: false, updatedBy: 'Director', updatedAt: '2026-08-01T12:00:00Z', ...extra,
});
let n = 0;
const serve = (childId: string, date: string, service: CacfpServing['service']): CacfpServing => ({ id: `s${n++}`, centerId: 'c', date, service, childId, classroomId: 'room-1', recordedById: 't', recordedBy: 'Teacher', recordedAt: `${date}T16:00:00Z` });
const present = (childIds: string[], date: string) => childIds.map(childId => ({ childId, date, status: 'present' }));

function context(overrides: Partial<CacfpContext> = {}, settings: Partial<CacfpSettings> = {}): CacfpContext {
  return {
    settings: { ...DEFAULT_CACFP_SETTINGS, ...settings }, today: '2026-12-28', capacity: 40, children,
    profiles: [profile('a', 'free'), profile('b', 'free'), profile('c', 'reduced'), profile('d', 'paid')],
    servings: [], serviceLogs: [], exceptions: [], menus: [], attendanceLog: [], ...overrides,
  };
}

describe('site date', () => {
  it('uses the site’s time zone, so 9:12 p.m. in Columbus on Dec 27 is still Dec 27', () => {
    const instant = new Date('2026-12-28T02:12:00Z'); // 9:12 p.m. EST on Dec 27
    expect(siteToday('America/New_York', instant)).toBe('2026-12-27');
    expect(siteToday('Pacific/Honolulu', instant)).toBe('2026-12-27');
    expect(siteToday('Asia/Ulaanbaatar', instant)).toBe('2026-12-28');
    expect(siteToday('Not/AZone', instant)).toBe('2026-12-27');
  });
});

describe('rate engine', () => {
  it('reproduces the guide’s illustrative test: 2 free, 1 reduced, 1 paid lunch = $14.33 on the July 2026 rates', () => {
    const date = '2026-12-01';
    const ctx = context({ servings: ['a', 'b', 'c', 'd'].map(id => serve(id, date, 'lunch')), attendanceLog: present(['a', 'b', 'c', 'd'], date) });
    const claim = calculateClaim('2026-12', ctx);
    expect(claim.rateScheduleId).toBe('usda-centers-2026-27');
    const lunch = claim.rows.find(row => row.rateType === 'lunch')!;
    expect(lunch.counts).toEqual({ free: 2, reduced: 1, paid: 1 });
    expect(lunch.rates).toEqual({ free: 476, reduced: 436, paid: 45 });
    expect(claim.total).toBe(1433);
    // Same inputs and rate version, same estimate.
    expect(calculateClaim('2026-12', ctx).total).toBe(1433);
  });

  it('picks the rate schedule by the claim month, so June 2026 uses the July 2025 rates', () => {
    expect(rateScheduleFor('2026-06-01')?.id).toBe('usda-centers-2025-26');
    expect(rateScheduleFor('2026-07-01')?.id).toBe('usda-centers-2026-27');
    expect(rateScheduleFor('2024-01-01')).toBeUndefined();
    const date = '2026-06-01';
    const early = { enrollmentFormDate: '2026-05-01', effectiveDate: '2026-05-01', determinationDate: '2026-05-01' };
    const profiles = [profile('a', 'free', early), profile('b', 'free', early), profile('c', 'reduced', early), profile('d', 'paid', early)];
    const ctx = context({ today: '2026-06-30', profiles, servings: ['a', 'b', 'c', 'd'].map(id => serve(id, date, 'lunch')), attendanceLog: present(['a', 'b', 'c', 'd'], date) });
    expect(calculateClaim('2026-06', ctx).total).toBe(2 * 460 + 420 + 44);
    const none = calculateClaim('2024-01', context({ today: '2024-01-31' }));
    expect(none.total).toBe(0);
    expect(none.problems[0]).toMatch(/No USDA rate schedule/);
  });

  it('applies claiming percentages with whole-meal rounding, and blended rates', () => {
    const date = '2026-12-01';
    const servings = ['a', 'b', 'c', 'd'].map(id => serve(id, date, 'lunch'));
    const base = { servings, attendanceLog: present(['a', 'b', 'c', 'd'], date) };
    const pct = calculateClaim('2026-12', context(base, { claimingMethod: 'percentages', claimingPercentages: { free: 60, reduced: 15, paid: 25 } }));
    const lunch = pct.rows.find(row => row.rateType === 'lunch')!;
    expect(lunch.counts).toEqual({ free: 2, reduced: 1, paid: 1 }); // 2.4 → 2, 0.6 → 1, remainder 1
    expect(lunch.amount).toBe(1433);
    const amount = calculateClaim('2026-12', context(base, { claimingMethod: 'percentages', percentageRounding: 'round_amount', claimingPercentages: { free: 60, reduced: 15, paid: 25 } }));
    expect(amount.rows.find(row => row.rateType === 'lunch')!.amount).toBe(Math.round(4 * (60 * 476 + 15 * 436 + 25 * 45) / 100));
    const blended = calculateClaim('2026-12', context(base, { claimingMethod: 'blended', blendedRates: { breakfast: 200, lunch: 350, snack: 90 } }));
    expect(blended.total).toBe(4 * 350);
  });

  it('never assumes a child is free: no determination, a pending one or an expired one claims as paid; Title XX claims as free', () => {
    const date = '2026-12-01';
    const ctx = context({
      profiles: [profile('a', 'pending'), profile('b', 'free', { expiresOn: '2026-11-30' }), profile('c', 'paid', { titleXX: true }), profile('d', 'free', { determinationDate: '2026-12-15' })],
      servings: ['a', 'c', 'd'].map(id => serve(id, date, 'lunch')), attendanceLog: present(['a', 'b', 'c', 'd'], date),
    });
    const lunch = calculateClaim('2026-12', ctx).rows.find(row => row.rateType === 'lunch')!;
    expect(lunch.counts).toEqual({ free: 1, reduced: 0, paid: 2 });
  });
});

describe('validation', () => {
  const date = '2026-12-01';

  it('excludes an absent child, a duplicate serving and a fourth service, but keeps them on record', () => {
    const servings = [
      serve('a', date, 'breakfast'), serve('a', date, 'lunch'), serve('a', date, 'pm_snack'), serve('a', date, 'supper'), // fourth service
      serve('b', date, 'lunch'), serve('b', date, 'lunch'), // duplicate
      serve('c', date, 'lunch'), // absent
    ];
    const checks = checkServings(context({ servings, attendanceLog: present(['a', 'b'], date) }, { approvedServices: [...DEFAULT_CACFP_SETTINGS.approvedServices, { service: 'supper', start: '17:00', end: '18:00' }] }));
    expect(checks).toHaveLength(7);
    const flags = (childId: string) => checks.filter(check => check.serving.childId === childId).flatMap(check => check.excluded);
    expect(flags('a')).toEqual(['daily_limit']); // keeps lunch + supper + snack, the highest-reimbursing set allowed
    expect(checks.find(check => check.serving.childId === 'a' && check.excluded.length)!.serving.service).toBe('breakfast');
    expect(flags('b')).toEqual(['duplicate']);
    expect(flags('c')).toEqual(['no_attendance']);
  });

  it('logs an unapproved service but excludes it, excludes closed days, canceled services and children without an enrollment form', () => {
    const saturday = '2026-12-05';
    const holiday = '2026-12-02';
    const checks = checkServings(context({
      servings: [serve('a', date, 'am_snack'), serve('a', saturday, 'lunch'), serve('b', holiday, 'lunch'), serve('c', date, 'lunch'), serve('d', date, 'lunch')],
      profiles: [profile('a', 'free'), profile('b', 'free'), profile('c', 'reduced')],
      serviceLogs: [{ id: 'l', centerId: 'c', date, service: 'lunch', classroomId: 'room-2', adultCount: 0, status: 'canceled', cancelReason: 'Field trip', recordedBy: 'T', updatedAt: '' }],
      attendanceLog: [...present(['a', 'b', 'c', 'd'], date), ...present(['a'], saturday), ...present(['b'], holiday)],
    }, { closedDates: [holiday] }));
    expect(checks.map(check => check.excluded)).toEqual([['unapproved_service'], [], ['no_enrollment'], ['closed_day'], ['closed_day']]);
  });

  it('lets an approved exception claim a serving whose attendance was not marked', () => {
    const serving = serve('a', date, 'lunch');
    const ctx = context({ servings: [serving], exceptions: [{ id: 'x', centerId: 'c', servingId: serving.id, childId: 'a', date, service: 'lunch', flag: 'no_attendance', explanation: 'Checked in on paper; tablet was down.', approvedBy: 'Director', approvedById: 'u', approvedAt: '' }] });
    expect(checkServings(ctx)[0]).toMatchObject({ claimable: true, excluded: [] });
  });

  it('flags missing expected services on operating days, never on weekends', () => {
    const claim = calculateClaim('2026-12', context({ today: '2026-12-07', servings: [serve('a', '2026-12-04', 'lunch')], attendanceLog: [...present(['a'], '2026-12-04'), ...present(['a'], '2026-12-05')] }));
    expect(claim.missingServices.map(item => `${item.date} ${item.service}`)).toEqual(['2026-12-04 breakfast', '2026-12-04 pm_snack']);
    expect(claim.operatingDays).toBe(5);
  });

  it('holds a for-profit center to the 25% free/reduced test, using enrollment or capacity, whichever is lower', () => {
    const ctx = context({ capacity: 40, profiles: [profile('a', 'free'), profile('b', 'paid'), profile('c', 'paid'), profile('d', 'paid')], servings: [serve('a', date, 'lunch')], attendanceLog: present(['a'], date) }, { ownership: 'for_profit' });
    expect(calculateClaim('2026-12', ctx).forProfit).toEqual({ eligible: 1, base: 4, percent: 25, qualifies: true });
    const failing = calculateClaim('2026-12', { ...ctx, profiles: [profile('a', 'paid'), profile('b', 'paid'), profile('c', 'paid'), profile('d', 'paid')] });
    expect(failing.forProfit?.qualifies).toBe(false);
    expect(failing.total).toBe(0);
  });
});

describe('deadlines and menus', () => {
  it('gives the 60-day federal deadline and an earlier sponsor cutoff', () => {
    expect(claimDeadlines('2026-12', { filingDeadlineDays: 60 })).toEqual({ federal: '2027-03-01', sponsor: undefined, due: '2027-03-01' });
    expect(claimDeadlines('2026-12', { filingDeadlineDays: 60, sponsorCutoffDay: 10 })).toMatchObject({ sponsor: '2027-01-10', due: '2027-01-10' });
  });

  it('checks the meal pattern components', () => {
    expect(missingComponents('lunch', ['milk', 'fruit', 'vegetable', 'grain', 'meat_alternate'])).toBeUndefined();
    expect(missingComponents('lunch', ['milk', 'grain'])).toMatch(/Fruit, Vegetable, Meat/);
    expect(missingComponents('breakfast', ['milk', 'fruit', 'meat_alternate'])).toBeUndefined();
    expect(missingComponents('pm_snack', ['milk'])).toMatch(/two of the five/);
  });
});
