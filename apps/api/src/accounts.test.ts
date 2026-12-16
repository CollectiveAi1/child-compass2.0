import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { IdentityError, supabaseIdentity, type Identity } from './identity';
import { createMemoryCenters } from './persistence';
import { resetDemoStore } from './store';
import { createThinkificShop } from './thinkific';

// Supabase Auth stand-in: invites create unconfirmed people with a link token;
// accepting sets the password and confirms them.
function fakeIdentity() {
  const people = new Map<string, { id: string; email: string; password?: string; token: string }>();
  const sent: { kind: 'invite' | 'reset'; email: string; redirectTo: string }[] = [];
  let next = 1;
  const byEmail = (email: string) => [...people.values()].find(person => person.email === email.toLowerCase());
  const identity: Identity = {
    async signIn(email, password) {
      const person = byEmail(email);
      if (!person) return { ok: false, reason: 'invalid' };
      if (!person.password) return { ok: false, reason: 'unconfirmed' };
      return person.password === password ? { ok: true, user: { id: person.id, email: person.email } } : { ok: false, reason: 'invalid' };
    },
    async userForToken(token) {
      const person = [...people.values()].find(item => item.token === token);
      return person && { id: person.id, email: person.email };
    },
    async setPassword(token, password) {
      const person = [...people.values()].find(item => item.token === token);
      if (!person) throw new IdentityError('This link has expired.', 401, 'link_expired');
      person.password = password;
    },
    async sendPasswordReset(email, redirectTo) { if (byEmail(email)) sent.push({ kind: 'reset', email, redirectTo }); },
    async invite(email, redirectTo, _name) {
      let person = byEmail(email);
      if (person?.password) throw new IdentityError('That email already has an account.', 409, 'email_exists');
      if (!person) {
        person = { id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`, email: email.toLowerCase(), token: `link-token-for-${email}-${next}` };
        next += 1;
        people.set(person.id, person);
      }
      sent.push({ kind: 'invite', email, redirectTo });
      return person.id;
    },
  };
  const linkFor = (email: string) => byEmail(email)!.token;
  return { identity, sent, linkFor };
}

const shop = createThinkificShop({});

function setup(options: { demoLogin?: boolean; openSignup?: boolean } = {}) {
  const auth = fakeIdentity();
  const data = createMemoryCenters();
  const { app } = createApp(undefined, shop, { data, identity: auth.identity, demoLogin: options.demoLogin ?? false, openSignup: options.openSignup ?? true, appUrl: 'https://compass.test' });
  return { app, data, ...auth };
}

async function openCenter(ctx: ReturnType<typeof setup>, email = 'rae@oak.test') {
  const signup = await request(ctx.app).post('/api/centers').send({ centerName: 'Oak Tree Learning', name: 'Rae Oak', email });
  expect(signup.status).toBe(201);
  const accepted = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor(email), password: 'correct horse battery' });
  expect(accepted.status).toBe(200);
  return accepted.body as { token: string; user: { id: string; centerId: string; role: string } };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('real accounts', () => {
  const previousSecret = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-that-is-not-the-demo-one'; });
  afterAll(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  beforeEach(() => resetDemoStore());

  it('tells the sign-in page which ways in are open', async () => {
    const ctx = setup();
    expect((await request(ctx.app).get('/api/auth/config')).body).toEqual({ demo: false, password: true, signup: true });
    const closed = setup({ openSignup: false, demoLogin: true });
    expect((await request(closed.app).get('/api/auth/config')).body).toEqual({ demo: true, password: true, signup: false });
  });

  it('opens a new, empty center whose director signs in after setting a password', async () => {
    const ctx = setup();
    const session = await openCenter(ctx);
    expect(ctx.sent[0]).toMatchObject({ kind: 'invite', email: 'rae@oak.test', redirectTo: 'https://compass.test/' });
    expect(session.user.role).toBe('admin');

    const dashboard = await request(ctx.app).get('/api/dashboard').set(auth(session.token));
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.center.name).toBe('Oak Tree Learning');
    expect(dashboard.body.children).toHaveLength(0);

    const login = await request(ctx.app).post('/api/auth/login').send({ email: 'rae@oak.test', password: 'correct horse battery' });
    expect(login.status).toBe(200);
    expect(login.body.user.centerId).toBe(session.user.centerId);
    expect((await request(ctx.app).post('/api/auth/login').send({ email: 'rae@oak.test', password: 'wrong' })).status).toBe(401);
  });

  it('turns away the demo password when demo sign-in is off', async () => {
    const ctx = setup();
    const response = await request(ctx.app).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'demo123' });
    expect(response.status).toBe(401);
  });

  it('refuses a second center for an email that already has an account', async () => {
    const ctx = setup();
    await openCenter(ctx);
    const again = await request(ctx.app).post('/api/centers').send({ centerName: 'Another', name: 'Rae Oak', email: 'rae@oak.test' });
    expect(again.status).toBe(409);
  });

  it('keeps signup closed when the owner turns it off', async () => {
    const ctx = setup({ openSignup: false });
    const response = await request(ctx.app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' });
    expect(response.status).toBe(403);
  });

  it('asks an invited person to set a password before signing in', async () => {
    const ctx = setup();
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' });
    const response = await request(ctx.app).post('/api/auth/login').send({ email: 'rae@oak.test', password: 'anything' });
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('email_not_confirmed');
  });

  it('invites new staff, who then sign in to the same center', async () => {
    const ctx = setup();
    const director = await openCenter(ctx);
    const staff = await request(ctx.app).post('/api/staff').set(auth(director.token)).send({ name: 'Lee Park', email: 'lee@oak.test' });
    expect(staff.status).toBe(201);
    expect(staff.body.invites).toEqual([{ email: 'lee@oak.test', status: 'sent' }]);

    const accepted = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('lee@oak.test'), password: 'a good long password' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.user).toMatchObject({ id: staff.body.id, centerId: director.user.centerId, role: 'teacher' });
  });

  it('gives each guardian on an enrolled family a parent login for every child', async () => {
    const ctx = setup();
    const director = await openCenter(ctx);
    const room = await request(ctx.app).post('/api/classrooms').set(auth(director.token)).send({ name: 'Acorns', ageRange: '2-3', capacity: 10, ratioLimit: 5, rates: { registrationFee: 5000, weeklyTuition: 20000, lateFee: 0, miscFee: 0 } });
    const application = await request(ctx.app).post('/api/enrollments').set(auth(director.token)).send({
      homeAddress: '1 Elm St', requestedStart: '2027-01-04',
      guardians: [{ name: 'Sam Rivera', relationship: 'Parent', phone: '555-0100', email: 'sam@family.test' }, { name: 'Jo Rivera', relationship: 'Parent', phone: '555-0101' }],
      children: [{ name: 'Mia Rivera', birthday: '2024-03-01', classroomId: room.body.id }, { name: 'Leo Rivera', birthday: '2024-03-01', classroomId: room.body.id }],
    });
    const enrolled = await request(ctx.app).patch(`/api/enrollments/${application.body.id}`).set(auth(director.token)).send({ status: 'enrolled' });
    expect(enrolled.status).toBe(200);
    expect(enrolled.body.invites).toEqual([{ email: 'sam@family.test', status: 'sent' }]);

    const parent = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('sam@family.test'), password: 'family password 1' });
    expect(parent.body.user.role).toBe('parent');
    const view = await request(ctx.app).get('/api/dashboard').set(auth(parent.body.token));
    expect(view.body.children.map((child: { firstName: string }) => child.firstName).sort()).toEqual(['Leo', 'Mia']);
    expect(view.body.invoices).toHaveLength(2); // both registration fees are now billed to the parent
  });

  it('adds a parent login to a child already on file', async () => {
    const ctx = setup();
    const director = await openCenter(ctx);
    const room = await request(ctx.app).post('/api/classrooms').set(auth(director.token)).send({ name: 'Acorns', ageRange: '2-3', capacity: 10, ratioLimit: 5, rates: { registrationFee: 0, weeklyTuition: 20000, lateFee: 0, miscFee: 0 } });
    const child = await request(ctx.app).post('/api/children').set(auth(director.token)).send({ firstName: 'Ava', lastName: 'Lin', birthday: '2023-05-05', classroomId: room.body.id });
    expect(child.body.notes).toContain('Oak Tree Learning');
    expect(child.body.guardianIds).toEqual([]);

    const added = await request(ctx.app).post(`/api/children/${child.body.id}/guardians`).set(auth(director.token)).send({ name: 'Kim Lin', email: 'kim@family.test' });
    expect(added.status).toBe(201);
    expect(added.body.child.guardianIds).toEqual([added.body.guardian.id]);
    expect(added.body.invites).toEqual([{ email: 'kim@family.test', status: 'sent' }]);

    const resend = await request(ctx.app).post(`/api/users/${added.body.guardian.id}/invite`).set(auth(director.token));
    expect(resend.body).toEqual({ email: 'kim@family.test', status: 'sent' });
    expect(ctx.sent.filter(item => item.email === 'kim@family.test')).toHaveLength(2);
  });

  it('only lets directors invite people', async () => {
    const ctx = setup();
    const director = await openCenter(ctx);
    await request(ctx.app).post('/api/staff').set(auth(director.token)).send({ name: 'Lee Park', email: 'lee@oak.test' });
    const teacher = await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('lee@oak.test'), password: 'a good long password' });
    const response = await request(ctx.app).post('/api/staff').set(auth(teacher.body.token)).send({ name: 'Someone', email: 'x@oak.test' });
    expect(response.status).toBe(403);
  });

  it('sends a reset email without saying whether the account exists', async () => {
    const ctx = setup();
    await openCenter(ctx);
    const known = await request(ctx.app).post('/api/auth/forgot').send({ email: 'rae@oak.test' });
    const unknown = await request(ctx.app).post('/api/auth/forgot').send({ email: 'nobody@oak.test' });
    expect(known.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    expect(ctx.sent.filter(item => item.kind === 'reset')).toHaveLength(1);
  });

  it('turns away an expired link and a short password', async () => {
    const ctx = setup();
    await request(ctx.app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' });
    expect((await request(ctx.app).post('/api/auth/accept').send({ accessToken: 'x'.repeat(40), password: 'long enough pw' })).status).toBe(401);
    expect((await request(ctx.app).post('/api/auth/accept').send({ accessToken: ctx.linkFor('rae@oak.test'), password: 'short' })).status).toBe(400);
  });

  it('slows down repeated sign-in attempts', async () => {
    const ctx = setup();
    const attempts = [];
    for (let i = 0; i < 12; i += 1) attempts.push((await request(ctx.app).post('/api/auth/login').send({ email: 'who@oak.test', password: 'guess' })).status);
    expect(attempts.slice(0, 10).every(status => status === 401)).toBe(true);
    expect(attempts.at(-1)).toBe(429);
  });
});

describe('without real accounts set up', () => {
  it('keeps demo sign-in and says real sign-in is unavailable', async () => {
    const { app } = createApp(undefined, shop, { data: createMemoryCenters(), identity: undefined });
    expect((await request(app).get('/api/auth/config')).body).toEqual({ demo: true, password: false, signup: false });
    expect((await request(app).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'demo123' })).status).toBe(200);
    expect((await request(app).post('/api/centers').send({ centerName: 'Oak', name: 'Rae', email: 'rae@oak.test' })).status).toBe(403);
  });
});

describe('Supabase Auth calls', () => {
  it('signs in with the publishable key and invites with the service key', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: 't', user: { id: 'u1', email: 'a@b.test' } }), { status: 200 }));
    const identity = supabaseIdentity('https://ref.supabase.co', 'sb_publishable_x', 'sb_secret_y', fetchMock as unknown as typeof fetch);
    expect(await identity.signIn('a@b.test', 'pw')).toEqual({ ok: true, user: { id: 'u1', email: 'a@b.test' } });
    const [signInUrl, signInInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(signInUrl).toBe('https://ref.supabase.co/auth/v1/token?grant_type=password');
    expect(signInInit.headers).toMatchObject({ apikey: 'sb_publishable_x' });
    expect((signInInit.headers as Record<string, string>).Authorization).toBeUndefined();

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'u2', email: 'c@d.test' }), { status: 200 }));
    expect(await identity.invite('c@d.test', 'https://compass.test/', 'C')).toBe('u2');
    const [inviteUrl, inviteInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(inviteUrl).toBe('https://ref.supabase.co/auth/v1/invite?redirect_to=https%3A%2F%2Fcompass.test%2F');
    expect(inviteInit.headers).toMatchObject({ apikey: 'sb_secret_y' });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }), { status: 400 }));
    expect(await identity.signIn('a@b.test', 'bad')).toEqual({ ok: false, reason: 'invalid' });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error_code: 'email_exists', msg: 'A user with this email address has already been registered' }), { status: 422 }));
    await expect(identity.invite('c@d.test', 'https://compass.test/', 'C')).rejects.toMatchObject({ status: 409 });
  });
});
