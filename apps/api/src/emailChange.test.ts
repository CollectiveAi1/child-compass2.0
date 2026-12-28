import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { User } from '@compass/shared';
import { createApp } from './app';
import { supabaseIdentity } from './identity';
import { createMemoryCenters } from './persistence';
import { resetDemoStore, store } from './store';
import { fakeIdentity } from './testing';
import { createThinkificShop } from './thinkific';

// Directors correcting the email someone signs in with: the person keeps the
// same account, so their children, messages and history stay theirs.

const shop = createThinkificShop({});
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const password = 'correct horse battery';

function setup() {
  const identity = fakeIdentity();
  const data = createMemoryCenters();
  const { app } = createApp(undefined, shop, { data, identity: identity.identity, demoLogin: false, openSignup: true, appUrl: 'https://compass.test', files: undefined, payments: undefined, subscriptions: undefined, alerts: undefined });
  return { app, data, ...identity };
}
type Ctx = ReturnType<typeof setup>;

async function openCenter(ctx: Ctx, email: string) {
  expect((await request(ctx.app).post('/api/centers').send({ centerName: `Center of ${email}`, name: 'Rae Oak', email })).status).toBe(201);
  const accepted = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor(email), password });
  expect(accepted.status).toBe(200);
  return accepted.body.token as string;
}

/** An enrolled family whose primary guardian has a parent login (invite sent, not yet accepted). */
async function enrolledFamily(ctx: Ctx, director: string, parentEmail: string) {
  const room = await request(ctx.app).post('/api/classrooms').set(auth(director)).send({ name: 'Sprouts', ageRange: '2-3 years', capacity: 10, ratioLimit: 5, rates: { registrationFee: 0, weeklyTuition: 20000, lateFee: 0, miscFee: 0 } });
  expect(room.status).toBe(201);
  const created = await request(ctx.app).post('/api/enrollments').set(auth(director)).send({
    homeAddress: '6 Lucy Ave', requestedStart: '2026-12-21',
    guardians: [{ name: 'Alaysia Davis', relationship: 'Mother', phone: '555-0100', email: parentEmail }],
    children: [{ name: 'Shaerry Davis', birthday: '2023-02-01', classroomId: room.body.id }],
  });
  expect(created.status).toBe(201);
  const enrolled = await request(ctx.app).patch(`/api/enrollments/${created.body.id}`).set(auth(director)).send({ status: 'enrolled' });
  expect(enrolled.status).toBe(200);
  expect(enrolled.body.invites).toEqual([{ email: parentEmail, status: 'sent' }]);
  const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(director));
  const parent = (dashboard.body.guardians as User[]).find(user => user.email === parentEmail)!;
  return { enrollmentId: created.body.id as string, childId: enrolled.body.childIds[0] as string, parent };
}

const changeGuardianEmail = (ctx: Ctx, token: string, enrollmentId: string, email: string, index = 0) =>
  request(ctx.app).post(`/api/enrollments/${enrollmentId}/guardians/${index}/email`).set(auth(token)).send({ email });

describe('changing a sign-in email', () => {
  const previousSecret = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-that-is-not-the-demo-one'; });
  afterAll(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  beforeEach(() => resetDemoStore());

  it('moves a parent who already set a password to the new email, keeping the same account and children', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    const family = await enrolledFamily(ctx, director, 'daviskierra222@yahoo.com');
    const first = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('daviskierra222@yahoo.com'), password });
    expect(first.status).toBe(200);
    const parentToken = first.body.token as string;
    const parentAuthId = (await ctx.identity.findByEmail('daviskierra222@yahoo.com'))!.id;
    const invitesBefore = ctx.sent.length;

    const changed = await changeGuardianEmail(ctx, director, family.enrollmentId, 'alaysia.davis@example.com');
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ email: 'alaysia.davis@example.com', previousEmail: 'daviskierra222@yahoo.com', account: 'moved', invites: [] });
    expect(changed.body.application.guardians[0].email).toBe('alaysia.davis@example.com');
    // No email goes out: the parent keeps the password they set.
    expect(ctx.sent.length).toBe(invitesBefore);

    // Same Auth account, same app user, same child.
    expect((await ctx.identity.findByEmail('alaysia.davis@example.com'))!.id).toBe(parentAuthId);
    expect(await ctx.identity.findByEmail('daviskierra222@yahoo.com')).toBeUndefined();
    const login = await request(ctx.app).post('/api/auth/login').send({ email: 'alaysia.davis@example.com', password });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ id: family.parent.id, email: 'alaysia.davis@example.com', childIds: [family.childId] });
    expect((await request(ctx.app).post('/api/auth/login').send({ email: 'daviskierra222@yahoo.com', password })).status).toBe(401);

    // A session from before the change keeps working.
    const view = await request(ctx.app).get('/api/dashboard').set(auth(parentToken));
    expect(view.status).toBe(200);
    expect(view.body.children.map((child: { id: string }) => child.id)).toEqual([family.childId]);

    // The child's guardian list is unchanged.
    const directorView = await request(ctx.app).get('/api/dashboard').set(auth(director));
    expect(directorView.body.children[0].guardianIds).toEqual([family.parent.id]);
    expect((directorView.body.guardians as User[]).map(user => user.email)).toEqual(['alaysia.davis@example.com']);
  });

  it('sends a parent who never accepted their invite a fresh one at the new email, on the same account', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    const family = await enrolledFamily(ctx, director, 'typo@yaho.com');
    const authId = (await ctx.identity.findByEmail('typo@yaho.com'))!.id;

    const changed = await changeGuardianEmail(ctx, director, family.enrollmentId, 'right@yahoo.com');
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ account: 'invited', invites: [{ email: 'right@yahoo.com', status: 'sent' }] });
    expect(ctx.sent.at(-1)).toMatchObject({ kind: 'invite', email: 'right@yahoo.com' });
    expect((await ctx.identity.findByEmail('right@yahoo.com'))!.id).toBe(authId);

    const accepted = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('right@yahoo.com'), password });
    expect(accepted.status).toBe(200);
    expect(accepted.body.user).toMatchObject({ id: family.parent.id, childIds: [family.childId] });
  });

  it('refuses an email someone else already uses, here or at another center, and changes nothing', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    await openCenter(ctx, 'other-director@elm.test');
    const family = await enrolledFamily(ctx, director, 'parent@oak.test');

    for (const taken of ['rae@oak.test', 'RAE@oak.test', 'other-director@elm.test']) {
      const refused = await changeGuardianEmail(ctx, director, family.enrollmentId, taken);
      expect(refused.status).toBe(409);
    }
    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(director));
    expect(dashboard.body.enrollments[0].guardians[0].email).toBe('parent@oak.test');
    expect((dashboard.body.guardians as User[])[0]!.email).toBe('parent@oak.test');
    expect(await ctx.identity.findByEmail('parent@oak.test')).toBeDefined();

    expect((await changeGuardianEmail(ctx, director, family.enrollmentId, 'parent@oak.test')).status).toBe(409);
    expect((await changeGuardianEmail(ctx, director, family.enrollmentId, 'not an email')).status).toBe(400);
    expect((await changeGuardianEmail(ctx, director, family.enrollmentId, 'new@oak.test', 3)).status).toBe(404);
  });

  it('is for this center’s directors only', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    const otherDirector = await openCenter(ctx, 'other-director@elm.test');
    const family = await enrolledFamily(ctx, director, 'parent@oak.test');
    expect((await changeGuardianEmail(ctx, otherDirector, family.enrollmentId, 'new@oak.test')).status).toBe(404);
    const accepted = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('parent@oak.test'), password });
    expect((await changeGuardianEmail(ctx, accepted.body.token, family.enrollmentId, 'new@oak.test')).status).toBe(403);
    expect((await request(ctx.app).post(`/api/staff/${family.parent.id}/email`).set(auth(director)).send({ email: 'new@oak.test' })).status).toBe(404);
  });

  it('moves a team member to a new email the same way', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    const added = await request(ctx.app).post('/api/staff').set(auth(director)).send({ name: 'Keonna Scott', email: 'keonna@old.test' });
    expect(added.status).toBe(201);
    await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('keonna@old.test'), password });

    const changed = await request(ctx.app).post(`/api/staff/${added.body.id}/email`).set(auth(director)).send({ email: 'keonna@new.test' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ account: 'moved', user: { id: added.body.id, email: 'keonna@new.test' } });
    const login = await request(ctx.app).post('/api/auth/login').send({ email: 'keonna@new.test', password });
    expect(login.status).toBe(200);
    expect(login.body.user.id).toBe(added.body.id);
    expect((await request(ctx.app).post(`/api/staff/${added.body.id}/email`).set(auth(director)).send({ email: 'rae@oak.test' })).status).toBe(409);
  });

  it('leaves a parent’s email alone when the family file is saved with a different one', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    const family = await enrolledFamily(ctx, director, 'parent@oak.test');
    const saved = await request(ctx.app).patch(`/api/enrollments/${family.enrollmentId}`).set(auth(director)).send({
      guardians: [{ name: 'Alaysia Davis', relationship: 'Mother', phone: '555-0199', email: 'sneaky@oak.test' }],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.guardians[0]).toMatchObject({ phone: '555-0199', email: 'parent@oak.test' });
    expect(saved.body.invites).toBeUndefined();
  });

  it('gives a guardian without a login one at the corrected email', async () => {
    const ctx = setup();
    const director = await openCenter(ctx, 'rae@oak.test');
    const family = await enrolledFamily(ctx, director, 'parent@oak.test');
    // A second guardian added with an email that never became a login (e.g. a typo that failed checks).
    const file = await request(ctx.app).get('/api/dashboard').set(auth(director));
    const application = file.body.enrollments[0];
    await ctx.data.withCenter(application.centerId, async () => { store().enrollments[0]!.guardians.push({ name: 'Marcus Davis', relationship: 'Father', phone: '555-0101', email: 'marcus@@oak' }); });

    const changed = await changeGuardianEmail(ctx, director, family.enrollmentId, 'marcus@oak.test', 1);
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ account: 'invited', invites: [{ email: 'marcus@oak.test', status: 'sent' }] });
    const after = await request(ctx.app).get('/api/dashboard').set(auth(director));
    expect(after.body.children[0].guardianIds).toHaveLength(2);
  });
});

describe('changing a sign-in email without real sign-in (demo)', () => {
  beforeEach(() => resetDemoStore());

  it('changes the records only', async () => {
    const { app } = createApp(() => undefined, shop, { identity: undefined, files: undefined, payments: undefined, subscriptions: undefined, alerts: undefined });
    const admin = await request(app).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'demo123' });
    const changed = await request(app).post('/api/staff/user-teacher/email').set(auth(admin.body.token)).send({ email: 'jordan.new@compass.demo' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ account: 'none', invites: [], user: { email: 'jordan.new@compass.demo' } });
    expect((await request(app).post('/api/auth/login').send({ email: 'jordan.new@compass.demo', password: 'demo123' })).status).toBe(200);
  });
});

describe('Supabase Auth email change calls', () => {
  it('finds an account by its exact email and changes it in place with the service key', async () => {
    const fetchMock = vi.fn();
    const identity = supabaseIdentity('https://ref.supabase.co', 'sb_publishable_x', 'sb_secret_y', fetchMock as unknown as typeof fetch);

    // The filter matches parts of addresses, so only the exact one counts.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ users: [
      { id: 'u9', email: 'xdavis@yahoo.com', email_confirmed_at: '2026-12-01T00:00:00Z' },
      { id: 'u1', email: 'davis@yahoo.com', email_confirmed_at: null },
    ] }), { status: 200 }));
    expect(await identity.findByEmail(' Davis@Yahoo.com ')).toEqual({ id: 'u1', email: 'davis@yahoo.com', confirmed: false });
    const [findUrl, findInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(findUrl).toBe('https://ref.supabase.co/auth/v1/admin/users?page=1&per_page=1000&filter=davis%40yahoo.com');
    expect(findInit.headers).toMatchObject({ apikey: 'sb_secret_y' });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ users: [] }), { status: 200 }));
    expect(await identity.findByEmail('nobody@x.test')).toBeUndefined();

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'u1', email: 'new@x.test' }), { status: 200 }));
    await identity.changeEmail('u1', 'new@x.test', true);
    const [changeUrl, changeInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect(changeUrl).toBe('https://ref.supabase.co/auth/v1/admin/users/u1');
    expect(changeInit.method).toBe('PUT');
    expect(JSON.parse(String(changeInit.body))).toEqual({ email: 'new@x.test', email_confirm: true });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'u1' }), { status: 200 }));
    await identity.changeEmail('u1', 'other@x.test', false);
    expect(JSON.parse(String((fetchMock.mock.calls[3] as unknown as [string, RequestInit])[1].body))).toEqual({ email: 'other@x.test' });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error_code: 'email_exists', msg: 'A user with this email address has already been registered' }), { status: 422 }));
    await expect(identity.changeEmail('u1', 'taken@x.test', true)).rejects.toMatchObject({ status: 409, code: 'email_exists' });

    // If the filter were ignored, the lookup reads on through full pages.
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, email: `p${i}@x.test` }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ users: fullPage }), { status: 200 }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ users: [{ id: 'u7', email: 'late@x.test', email_confirmed_at: '2026-12-01T00:00:00Z' }] }), { status: 200 }));
    expect(await identity.findByEmail('late@x.test')).toEqual({ id: 'u7', email: 'late@x.test', confirmed: true });
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain('page=2&');
  });
});
