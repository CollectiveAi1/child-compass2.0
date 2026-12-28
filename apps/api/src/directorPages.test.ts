import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { STANDARD_CHECKLISTS } from '@compass/shared';
import { createApp } from './app';
import { resetDemoStore, store } from './store';
import { createThinkificShop } from './thinkific';

const shop = createThinkificShop({});
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const text = (body: string) => `data:text/plain;base64,${Buffer.from(body).toString('base64')}`;

async function login(app: ReturnType<typeof createApp>['app'], email: string) {
  const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.token as string;
}
const make = () => createApp(() => undefined, shop, { identity: undefined, files: undefined, payments: undefined, subscriptions: undefined, alerts: undefined }).app;

describe('licensing checklists', () => {
  beforeEach(() => { resetDemoStore(); store().complianceChecks = []; });

  it('lets a director load the standard items, add their own and remove any', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const loaded = await request(app).post('/api/compliance-checks/standard').set(auth(admin)).send({ category: 'health_safety' });
    expect(loaded.status).toBe(201);
    expect(loaded.body.added).toHaveLength(STANDARD_CHECKLISTS.health_safety.length);
    expect(loaded.body.added[0]).toMatchObject({ status: 'pending', lastChecked: '', category: 'health_safety' });

    // Loading again adds nothing twice.
    const again = await request(app).post('/api/compliance-checks/standard').set(auth(admin)).send({ category: 'health_safety' });
    expect(again.status).toBe(200);
    expect(again.body.added).toHaveLength(0);

    const own = await request(app).post('/api/compliance-checks').set(auth(admin)).send({ category: 'monitoring', item: '  Sign-in sheets kept for a year ' });
    expect(own.status).toBe(201);
    expect(own.body.item).toBe('Sign-in sheets kept for a year');

    const checked = await request(app).patch(`/api/compliance-checks/${own.body.id}`).set(auth(admin)).send({ status: 'compliant' });
    expect(checked.body.lastChecked).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect((await request(app).delete(`/api/compliance-checks/${own.body.id}`).set(auth(admin))).status).toBe(200);
    expect((await request(app).delete(`/api/compliance-checks/${own.body.id}`).set(auth(admin))).status).toBe(404);

    const dashboard = await request(app).get('/api/dashboard').set(auth(admin));
    expect(dashboard.body.complianceChecks.filter((check: { category: string }) => check.category === 'monitoring')).toHaveLength(0);
    expect(dashboard.body.complianceChecks).toHaveLength(STANDARD_CHECKLISTS.health_safety.length);
  });

  it('keeps checklist changes to directors and rejects empty items', async () => {
    const app = make();
    const teacher = await login(app, 'teacher@compass.demo');
    expect((await request(app).post('/api/compliance-checks/standard').set(auth(teacher)).send({ category: 'monitoring' })).status).toBe(403);
    const admin = await login(app, 'admin@compass.demo');
    expect((await request(app).post('/api/compliance-checks').set(auth(admin)).send({ category: 'monitoring', item: '   ' })).status).toBe(400);
    expect((await request(app).post('/api/compliance-checks').set(auth(admin)).send({ category: 'playground', item: 'Swings' })).status).toBe(400);
  });
});

describe('CACFP claims and renewal', () => {
  beforeEach(() => { resetDemoStore(); store().cacfpClaims = []; store().meals = []; });

  it('opens a claim with days filled from older meal counts, then moves it through review', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    for (const date of ['2026-11-02', '2026-11-03']) {
      for (const meal of ['breakfast', 'lunch']) expect((await request(app).post('/api/meals').set(auth(admin)).send({ date, meal, childCount: 10, adultCount: 2 })).status).toBeLessThan(300);
    }
    const claim = await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: '2026-11' });
    expect(claim.status).toBe(201);
    expect(claim.body).toMatchObject({ month: '2026-11', status: 'draft', daysSubmitted: 2, daysInMonth: 30, amount: 0 });
    expect((await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: '2026-11' })).status).toBe(409);

    // Status no longer changes by editing: it moves through certification, then a submission with a reference.
    expect((await request(app).patch(`/api/cacfp-claims/${claim.body.id}`).set(auth(admin)).send({ status: 'submitted', amount: 123456 })).status).toBe(409);
    expect((await request(app).post(`/api/cacfp-claims/${claim.body.id}/certify`).set(auth(admin)).send({ acknowledgeWarnings: true })).body.status).toBe('ready');
    expect((await request(app).post(`/api/cacfp-claims/${claim.body.id}/status`).set(auth(admin)).send({ status: 'submitted', date: '2026-12-05' })).status).toBe(400);
    const submitted = await request(app).post(`/api/cacfp-claims/${claim.body.id}/status`).set(auth(admin)).send({ status: 'submitted', amount: 123456, date: '2026-12-05', reference: 'CRRS-7781' });
    expect(submitted.body).toMatchObject({ status: 'submitted', amount: 123456, submitted: { reference: 'CRRS-7781' } });
    // Only drafts can be removed.
    expect((await request(app).delete(`/api/cacfp-claims/${claim.body.id}`).set(auth(admin))).status).toBe(409);

    const draft = await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: '2026-12' });
    expect((await request(app).delete(`/api/cacfp-claims/${draft.body.id}`).set(auth(admin))).status).toBe(200);
    expect((await request(app).post('/api/cacfp-claims').set(auth(admin)).send({ month: 'December' })).status).toBe(400);
  });

  it('saves and clears the renewal date on the center', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    expect((await request(app).patch('/api/center').set(auth(admin)).send({ cacfpRenewalDate: '2027-08-15' })).body.cacfpRenewalDate).toBe('2027-08-15');
    expect((await request(app).patch('/api/center').set(auth(admin)).send({ cacfpRenewalDate: 'soon' })).status).toBe(400);
    expect((await request(app).patch('/api/center').set(auth(admin)).send({ cacfpRenewalDate: '' })).body.cacfpRenewalDate).toBe('');
  });
});

describe('staff files', () => {
  beforeEach(() => resetDemoStore());
  const upload = (app: ReturnType<typeof make>, token: string, body: Record<string, unknown>) =>
    request(app).post('/api/documents').set(auth(token)).send({ category: 'personnel', contentType: 'text/plain', size: 5, dataUrl: text('hello'), ...body });

  it('keeps a staff member’s file between them and directors', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const jordan = await login(app, 'teacher@compass.demo');
    const sofia = await login(app, 'sofia@compass.demo'); // same classroom as Jordan
    const parent = await login(app, 'parent@compass.demo');

    const cpr = await upload(app, admin, { name: 'Jordan CPR card.pdf', audience: 'person', staffId: 'user-teacher', credential: 'CPR & First Aid' });
    expect(cpr.status).toBe(201);
    expect(cpr.body).toMatchObject({ audience: 'person', staffId: 'user-teacher', credential: 'CPR & First Aid', category: 'personnel' });

    const seen = async (token: string) => (await request(app).get('/api/dashboard').set(auth(token))).body.documents.map((document: { id: string }) => document.id);
    expect(await seen(admin)).toContain(cpr.body.id);
    expect(await seen(jordan)).toContain(cpr.body.id);
    expect(await seen(sofia)).not.toContain(cpr.body.id);
    expect(await seen(parent)).not.toContain(cpr.body.id);
    expect((await request(app).get(`/api/documents/${cpr.body.id}`).set(auth(sofia))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${cpr.body.id}`).set(auth(jordan))).status).toBe(200);
  });

  it('lets a teacher add to their own staff file only, and checks the staff member', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const jordan = await login(app, 'teacher@compass.demo');
    expect((await upload(app, jordan, { name: 'My background check', audience: 'person', staffId: 'user-teacher' })).status).toBe(201);
    expect((await upload(app, jordan, { name: 'Sofia file', audience: 'person', staffId: 'user-teacher-2' })).status).toBe(400);
    expect((await upload(app, admin, { name: 'Parent as staff', audience: 'person', staffId: 'user-parent' })).status).toBe(400);
    expect((await upload(app, admin, { name: 'No one', audience: 'person' })).status).toBe(400);
  });

  it('moves a file into and out of a staff file, dropping the old sharing', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const file = await upload(app, admin, { name: 'Sunbeams list', category: 'other', audience: 'classroom', classroomId: 'room-sunbeams' });
    const moved = await request(app).patch(`/api/documents/${file.body.id}`).set(auth(admin)).send({ audience: 'person', staffId: 'user-teacher-2' });
    expect(moved.body).toMatchObject({ audience: 'person', staffId: 'user-teacher-2' });
    expect(moved.body.classroomId).toBeUndefined();
    const back = await request(app).patch(`/api/documents/${file.body.id}`).set(auth(admin)).send({ audience: 'staff' });
    expect(back.body.staffId).toBeUndefined();
  });

  it('lets a director keep a staff-file document from that staff member, and change it back', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const jordan = await login(app, 'teacher@compass.demo');
    const parent = await login(app, 'parent@compass.demo');
    const seen = async (token: string) => (await request(app).get('/api/dashboard').set(auth(token))).body.documents.map((document: { id: string }) => document.id);

    const letter = await upload(app, admin, { name: 'Reference letter.pdf', audience: 'admins', staffId: 'user-teacher' });
    expect(letter.status).toBe(201);
    expect(letter.body).toMatchObject({ audience: 'admins', staffId: 'user-teacher' });
    expect(await seen(admin)).toContain(letter.body.id);
    expect(await seen(jordan)).not.toContain(letter.body.id);
    expect(await seen(parent)).not.toContain(letter.body.id);
    expect((await request(app).get(`/api/documents/${letter.body.id}`).set(auth(jordan))).status).toBe(404);

    const shared = await request(app).patch(`/api/documents/${letter.body.id}`).set(auth(admin)).send({ audience: 'person', staffId: 'user-teacher' });
    expect(shared.body).toMatchObject({ audience: 'person', staffId: 'user-teacher' });
    expect(await seen(jordan)).toContain(letter.body.id);
    const hidden = await request(app).patch(`/api/documents/${letter.body.id}`).set(auth(admin)).send({ audience: 'admins', staffId: 'user-teacher' });
    expect(hidden.body).toMatchObject({ audience: 'admins', staffId: 'user-teacher' });
    expect(await seen(jordan)).not.toContain(letter.body.id);

    expect((await upload(app, admin, { name: 'Bad record', audience: 'admins', staffId: 'user-parent' })).status).toBe(400);
    const plain = await upload(app, admin, { name: 'Budget', category: 'financial', audience: 'admins' });
    expect(plain.body.staffId).toBeUndefined();
    // A teacher's "directors only" file is never filed under someone's record.
    const own = await upload(app, jordan, { name: 'Note to directors', audience: 'admins', staffId: 'user-teacher-2' });
    expect(own.status).toBe(201);
    expect(own.body.staffId).toBeUndefined();
  });

  it('shows teachers their own profile in the staff list', async () => {
    const app = make();
    const nest = await login(app, 'lisa@compass.demo');
    const staff = (await request(app).get('/api/dashboard').set(auth(nest))).body.staff.map((member: { id: string }) => member.id);
    expect(staff).toContain('user-teacher-4');
    const parent = await login(app, 'parent@compass.demo');
    expect((await request(app).get('/api/dashboard').set(auth(parent))).body.staff.map((member: { id: string }) => member.id)).not.toContain('user-parent');
  });
});

describe('editing a team member', () => {
  beforeEach(() => resetDemoStore());

  it('lets a director fix a staff member’s name, but not their sign-in email', async () => {
    const app = make();
    const admin = await login(app, 'admin@compass.demo');
    const renamed = await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ name: '  Jordan Ellis-Reed ', title: 'Head Teacher', phone: '(614) 555-0199' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'Jordan Ellis-Reed', avatar: 'JE', title: 'Head Teacher', phone: '(614) 555-0199', email: 'teacher@compass.demo' });

    const blank = await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ name: '   ' });
    expect(blank.status).toBe(400);

    const email = await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ email: 'someone@else.test' });
    expect(email.status).toBe(200);
    expect(store().users.find(user => user.id === 'user-teacher')?.email).toBe('teacher@compass.demo');

    const jordan = await login(app, 'teacher@compass.demo');
    expect((await request(app).patch('/api/staff/user-teacher-2').set(auth(jordan)).send({ name: 'Nope' })).status).toBe(403);
  });
});
