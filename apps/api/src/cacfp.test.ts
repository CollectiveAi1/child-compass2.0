import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { resetDemoStore, store, today } from './store';
import { createThinkificShop } from './thinkific';

const shop = createThinkificShop({});
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const make = () => createApp(() => undefined, shop, { identity: undefined, files: undefined, payments: undefined, subscriptions: undefined, alerts: undefined }).app;
async function login(app: ReturnType<typeof make>, email: string) {
  const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

// A quiet November with only what each test records.
function cleanNovember() {
  const data = store();
  data.cacfpServings = []; data.cacfpServiceLogs = []; data.cacfpExceptions = []; data.cacfpClaims = []; data.cacfpAudit = [];
  data.attendanceLog = data.attendanceLog.filter(entry => !entry.date.startsWith('2026-11'));
  data.cacfpMenus = [];
  for (const profile of data.cacfpProfiles) Object.assign(profile, { enrollmentFormDate: '2026-09-01', effectiveDate: '2026-09-01', determinationDate: '2026-09-01', expiresOn: '2027-09-01' });
}
const present = (childId: string, date: string) => store().attendanceLog.push({ id: `att-${date}-${childId}`, centerId: 'center-1', childId, date, status: 'present' });

describe('CACFP site date', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps "today" on the site’s date across UTC midnight, and refuses meals dated ahead of it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T02:12:00Z')); // 9:12 p.m. Dec 27 in Columbus
    resetDemoStore();
    expect(today()).toBe('2026-12-27');
    const app = make();
    const teacher = await login(app, 'teacher@compass.demo');
    const future = await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: '2026-12-28', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1'], served: true });
    expect(future.status).toBe(400);
    expect(future.body.message).toMatch(/2026-12-27/);
    // The time zone is the site's setting, not the viewer's: only a director changes it.
    expect((await request(app).put('/api/cacfp/settings').set(auth(teacher)).send({ timeZone: 'Asia/Tokyo' })).status).toBe(403);
    const admin = await login(app, 'admin@compass.demo');
    expect((await request(app).put('/api/cacfp/settings').set(auth(admin)).send({ timeZone: 'Mars/Base' })).status).toBe(400);
  });
});

describe('CACFP meal roster', () => {
  beforeEach(() => { resetDemoStore(); cleanNovember(); });

  it('records each child served, flags duplicates, and never creates a meal from attendance alone', async () => {
    const app = make();
    const teacher = await login(app, 'teacher@compass.demo');
    const before = store().cacfpServings.length;
    // Checking a child in does not mark any meal.
    expect((await request(app).patch('/api/attendance/child-4').set(auth(teacher)).send({ status: 'present' })).status).toBe(200);
    expect(store().cacfpServings.length).toBe(before);

    const day = today();
    const first = await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: day, service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1', 'child-2'], served: true });
    expect(first.status).toBe(200);
    expect(first.body.created).toHaveLength(2);
    const again = await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: day, service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1'], served: true });
    expect(again.body.created).toHaveLength(0);
    expect(again.body.duplicates[0].message).toMatch(/already marked served/);
    // Quick clear on the same day needs no reason; every change is logged.
    expect((await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: day, service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-2'], served: false })).body.removed).toHaveLength(1);
    expect(store().cacfpAudit.map(entry => entry.action)).toEqual(['create', 'create', 'delete']);
    expect(store().cacfpAudit[2]).toMatchObject({ entity: 'serving', userName: 'Jordan Ellis' });
  });

  it('keeps teachers to their own classrooms, asks a reason for earlier days, and a reason for a canceled service', async () => {
    const app = make();
    const teacher = await login(app, 'teacher@compass.demo');
    expect((await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: today(), service: 'lunch', classroomId: 'room-meadow', childIds: ['child-9'], served: true })).status).toBe(403);
    expect((await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: '2026-11-03', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1'], served: true })).body.error).toBe('reason_required');
    expect((await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: '2026-11-03', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1'], served: true, reason: 'Paper roster entered late' })).status).toBe(200);
    expect(store().cacfpAudit.at(-1)?.reason).toBe('Paper roster entered late');
    expect((await request(app).put('/api/cacfp/service-logs').set(auth(teacher)).send({ date: today(), service: 'pm_snack', classroomId: 'room-sunbeams', adultCount: 0, status: 'canceled' })).body.error).toBe('reason_required');
    expect((await request(app).put('/api/cacfp/service-logs').set(auth(teacher)).send({ date: today(), service: 'pm_snack', classroomId: 'room-sunbeams', adultCount: 2, status: 'canceled', cancelReason: 'Early closing for snow' })).body).toMatchObject({ status: 'canceled', cancelReason: 'Early closing for snow' });
  });

  it('never shows teachers eligibility, money or the audit history, and keeps eligibility edits to directors', async () => {
    const app = make();
    const teacher = await login(app, 'teacher@compass.demo');
    const dashboard = (await request(app).get('/api/dashboard').set(auth(teacher))).body;
    expect(dashboard.cacfpProfiles).toBeUndefined();
    expect(dashboard.cacfpExpenses).toBeUndefined();
    expect(dashboard.cacfpAudit).toBeUndefined();
    expect(dashboard.cacfpClaims).toEqual([]);
    expect(dashboard.center.cacfp.claimingMethod).toBeUndefined();
    expect(dashboard.center.cacfp.approvedServices.length).toBeGreaterThan(0);
    expect(dashboard.cacfpServings.every((item: { classroomId: string }) => item.classroomId === 'room-sunbeams')).toBe(true);
    expect((await request(app).put('/api/cacfp/profiles/child-1').set(auth(teacher)).send({ category: 'free', titleXX: false })).status).toBe(403);
    const parent = await login(app, 'parent@compass.demo');
    const family = (await request(app).get('/api/dashboard').set(auth(parent))).body;
    expect(family.cacfpServings).toBeUndefined();
    expect(family.center.cacfp).toBeUndefined();

    const admin = await login(app, 'admin@compass.demo');
    expect((await request(app).put('/api/cacfp/profiles/child-1').set(auth(admin)).send({ category: 'paid', titleXX: false, enrollmentFormDate: '2026-09-01', determinationDate: '2026-09-01' })).body.error).toBe('reason_required');
    const saved = await request(app).put('/api/cacfp/profiles/child-1').set(auth(admin)).send({ category: 'paid', titleXX: false, enrollmentFormDate: '2026-09-01', determinationDate: '2026-09-01', reason: 'New income application' });
    expect(saved.body).toMatchObject({ childId: 'child-1', category: 'paid' });
    expect(store().cacfpAudit.at(-1)).toMatchObject({ entity: 'profile', reason: 'New income application' });
  });
});

describe('CACFP monthly claim', () => {
  beforeEach(() => { resetDemoStore(); cleanNovember(); });

  it('certifies a snapshot, needs references for each outside step, keeps the original through a revision, and reconciles payments', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo');
    // Mon Nov 2: Mia (free) and Arlo (reduced) present for lunch; Noah marked but absent.
    for (const child of ['child-1', 'child-2']) present(child, '2026-11-02');
    const why = { reason: 'Entering November' };
    await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: '2026-11-02', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1', 'child-2', 'child-3'], served: true, ...why });
    await request(app).post('/api/cacfp/servings').set(auth(teacher)).send({ date: '2026-11-02', service: 'am_snack', classroomId: 'room-sunbeams', childIds: ['child-1'], served: true, ...why });

    const claim = (await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: '2026-11' })).body;
    const blocked = await request(app).post(`/api/cacfp-claims/${claim.id}/certify`).set(auth(admin)).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe('review_warnings');
    // Noah's lunch (absent) and Mia's AM snack (not an approved service) are logged but excluded.
    expect(blocked.body.calculation.excludedByReason).toMatchObject({ no_attendance: 1, unapproved_service: 1 });

    const certified = await request(app).post(`/api/cacfp-claims/${claim.id}/certify`).set(auth(admin)).send({ acknowledgeWarnings: true });
    expect(certified.body.status).toBe('ready');
    const version = certified.body.versions[0];
    expect(version.calculation.rateScheduleId).toBe('usda-centers-2026-27');
    expect(version.calculation.total).toBe(476 + 436); // child-1 free, child-2 reduced in the seed
    expect(certified.body.amount).toBe(912);

    expect((await request(app).post(`/api/cacfp-claims/${claim.id}/status`).set(auth(admin)).send({ status: 'approved', amount: 900, date: '2026-12-10', reference: 'X' })).status).toBe(409);
    await request(app).post(`/api/cacfp-claims/${claim.id}/status`).set(auth(admin)).send({ status: 'submitted', date: '2026-12-03', reference: 'CRRS-1001' });
    // Records changed after certification need a reason, and never touch the certified snapshot.
    expect((await request(app).post('/api/cacfp/servings').set(auth(admin)).send({ date: '2026-11-02', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-2'], served: false })).body.error).toBe('reason_required');
    await request(app).post('/api/cacfp/servings').set(auth(admin)).send({ date: '2026-11-02', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-2'], served: false, reason: 'Arlo went home before lunch' });
    const approved = await request(app).post(`/api/cacfp-claims/${claim.id}/status`).set(auth(admin)).send({ status: 'approved', amount: 476, date: '2026-12-12', reference: 'NOTICE-55', adjustments: 'One reduced lunch disallowed' });
    expect(approved.body).toMatchObject({ status: 'approved', amount: 476 });
    expect(approved.body.versions[0].calculation.total).toBe(912);

    const revised = await request(app).post(`/api/cacfp-claims/${claim.id}/revise`).set(auth(admin)).send({ reason: 'Correct Arlo’s lunch' });
    expect(revised.body).toMatchObject({ status: 'draft', revision: 2 });
    expect(revised.body.versions[0].outcome).toMatchObject({ status: 'approved', submitted: { reference: 'CRRS-1001' }, approved: { amount: 476 } });
    const second = await request(app).post(`/api/cacfp-claims/${claim.id}/certify`).set(auth(admin)).send({ acknowledgeWarnings: true, reason: 'Revision' });
    expect(second.body.versions.map((item: { revision: number; calculation: { total: number } }) => [item.revision, item.calculation.total])).toEqual([[1, 912], [2, 476]]);
    await request(app).post(`/api/cacfp-claims/${claim.id}/status`).set(auth(admin)).send({ status: 'submitted', date: '2026-12-15', reference: 'CRRS-1002' });
    await request(app).post(`/api/cacfp-claims/${claim.id}/status`).set(auth(admin)).send({ status: 'approved', amount: 476, date: '2026-12-18', reference: 'NOTICE-56' });
    const paid = await request(app).post(`/api/cacfp-claims/${claim.id}/status`).set(auth(admin)).send({ status: 'paid', amount: 476, date: '2026-12-24', reference: 'EFT-889' });
    expect(paid.body).toMatchObject({ status: 'paid', amount: 476, approved: { amount: 476 } });
    expect(paid.body.payments).toHaveLength(1);
    // A certified claim can't be removed.
    expect((await request(app).delete(`/api/cacfp-claims/${claim.id}`).set(auth(admin))).status).toBe(409);
    expect(store().cacfpAudit.filter(entry => entry.entity === 'claim').map(entry => entry.action)).toEqual(['create', 'certify', 'status', 'status', 'revise', 'certify', 'status', 'status', 'status']);
  });

  it('keeps a claim an internal draft until its month ends, and limits certifying to named claim preparers', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const current = (await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: today().slice(0, 7) })).body;
    expect((await request(app).post(`/api/cacfp-claims/${current.id}/certify`).set(auth(admin)).send({ acknowledgeWarnings: true })).body.error).toBe('month_open');
    await request(app).put('/api/cacfp/settings').set(auth(admin)).send({ claimPreparerIds: ['someone-else'], financialReviewerIds: ['someone-else'] });
    const november = (await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: '2026-11' })).body;
    expect((await request(app).post(`/api/cacfp-claims/${november.id}/certify`).set(auth(admin)).send({ acknowledgeWarnings: true })).status).toBe(403);
    expect((await request(app).post('/api/cacfp/expenses').set(auth(admin)).send({ date: '2026-11-04', kind: 'expense', category: 'food', vendor: 'Grocer', amount: 1000, allocationPercent: 100 })).status).toBe(403);
  });

  it('approves an exception with an explanation so a flagged meal can be claimed', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    await request(app).post('/api/cacfp/servings').set(auth(admin)).send({ date: '2026-11-02', service: 'lunch', classroomId: 'room-sunbeams', childIds: ['child-1'], served: true, reason: 'Late entry' });
    const serving = store().cacfpServings[0]!;
    expect((await request(app).post('/api/cacfp/exceptions').set(auth(admin)).send({ servingId: serving.id, flag: 'no_attendance', explanation: 'short' })).status).toBe(400);
    expect((await request(app).post('/api/cacfp/exceptions').set(auth(admin)).send({ servingId: serving.id, flag: 'daily_limit', explanation: 'This should never be allowed to pass.' })).status).toBe(400);
    const approved = await request(app).post('/api/cacfp/exceptions').set(auth(admin)).send({ servingId: serving.id, flag: 'no_attendance', explanation: 'Signed in on the paper sheet; the tablet was down.' });
    expect(approved.status).toBe(201);
    const claim = (await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: '2026-11' })).body;
    const certified = await request(app).post(`/api/cacfp-claims/${claim.id}/certify`).set(auth(admin)).send({ acknowledgeWarnings: true });
    expect(certified.body.versions[0].calculation.total).toBe(476);
  });
});

describe('CACFP menus, ledger and renewals', () => {
  beforeEach(() => resetDemoStore());

  it('saves menus, keeps served menus as evidence, and lets teachers record only what was served', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo');
    const planned = await request(app).put('/api/cacfp/menus').set(auth(admin)).send({ date: '2027-01-04', service: 'lunch', planned: 'Chicken, rice, peas, pears, milk', components: [] });
    expect(planned.status).toBe(200);
    expect((await request(app).put('/api/cacfp/menus').set(auth(teacher)).send({ date: '2027-01-04', service: 'lunch', planned: 'Pizza', components: [] })).status).toBe(403);
    const served = await request(app).put('/api/cacfp/menus').set(auth(teacher)).send({ date: today(), service: 'lunch', planned: 'Wraps', served: 'Wraps, green beans, apples, milk', components: ['milk', 'meat_alternate', 'vegetable', 'fruit', 'grain'] });
    expect(served.body.served).toMatch(/Wraps/);
    expect((await request(app).delete(`/api/cacfp/menus/${served.body.id}`).set(auth(admin))).status).toBe(409);
    expect((await request(app).delete(`/api/cacfp/menus/${planned.body.id}`).set(auth(admin))).status).toBe(200);
  });

  it('keeps a ledger separate from tuition, with reviews and logged removals', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const added = await request(app).post('/api/cacfp/expenses').set(auth(admin)).send({ date: '2026-12-01', kind: 'expense', category: 'milk', vendor: 'Dairy Co', amount: 4520, allocationPercent: 100 });
    expect(added.body).toMatchObject({ review: 'pending' });
    expect((await request(app).patch(`/api/cacfp/expenses/${added.body.id}`).set(auth(admin)).send({ review: 'allowable' })).body.review).toBe('allowable');
    expect((await request(app).delete(`/api/cacfp/expenses/${added.body.id}`).set(auth(admin)).send({})).status).toBe(400);
    expect((await request(app).delete(`/api/cacfp/expenses/${added.body.id}`).set(auth(admin)).send({ reason: 'Entered twice' })).status).toBe(200);
    expect(store().cacfpAudit.at(-1)).toMatchObject({ entity: 'expense', action: 'delete', reason: 'Entered twice' });
    expect(store().invoices.some(invoice => invoice.description.includes('Dairy'))).toBe(false);
  });

  it('adds the Ohio starter list once and lines up next year when a yearly item is done', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    store().cacfpTasks = [];
    const starter = await request(app).post('/api/cacfp/tasks/starter').set(auth(admin)).send({});
    expect(starter.body.added.some((task: { title: string; dueDate: string }) => task.title.includes('CRRS') && task.dueDate.endsWith('-10-15'))).toBe(true);
    expect((await request(app).post('/api/cacfp/tasks/starter').set(auth(admin)).send({})).body.added).toHaveLength(0);
    const crrs = store().cacfpTasks.find(task => task.title.includes('CRRS'))!;
    const done = await request(app).patch(`/api/cacfp/tasks/${crrs.id}`).set(auth(admin)).send({ completedOn: '2027-10-01', evidence: 'CRRS confirmation 4410' });
    expect(done.body.next.dueDate).toBe(`${Number(crrs.dueDate.slice(0, 4)) + 1}-10-15`);
  });
});
