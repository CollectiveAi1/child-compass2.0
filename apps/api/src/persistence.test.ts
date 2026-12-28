import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { signUser } from './auth';
import { createPersistence, createSupabasePersistence, memorySquareTokens, memorySubscriptionIndex, supabaseBackend, type Member, type StorageBackend } from './persistence';
import { createCenterStore, resetDemoStore } from './store';
import { createThinkificShop } from './thinkific';

interface StoredRow { c: string; i: string; d: unknown; x: boolean; rev: number }
interface StoredCenter { rows: Map<string, StoredRow>; revision: number }

// Mirrors compass_center_sync / compass_center_commit / compass_member_* in supabase/migrations.
function fakeDatabase() {
  const centers = new Map<string, StoredCenter>();
  const members = new Map<string, Member>();
  const failures = { sync: 0, commit: 0 };
  const backend: StorageBackend = {
    async sync(centerId, since) {
      if (failures.sync) { failures.sync -= 1; throw new Error('network down'); }
      const center = centers.get(centerId);
      if (!center) return { revision: 0, rows: [] };
      if (since >= center.revision) return { revision: center.revision, rows: [] };
      return { revision: center.revision, rows: [...center.rows.values()].filter(row => row.rev > since && (since > 0 || !row.x)).map(({ c, i, d, x }) => ({ c, i, d: structuredClone(d), x })) };
    },
    async commit(centerId, list, create = false) {
      if (failures.commit) { failures.commit -= 1; throw new Error('write rejected'); }
      let center = centers.get(centerId);
      if (create && center) return { revision: center.revision, previous: center.revision, applied: false };
      if (!center) {
        if (!create) throw new Error('unknown center');
        center = { rows: new Map(), revision: 0 };
        centers.set(centerId, center);
      }
      const previous = center.revision;
      center.revision += 1;
      for (const row of list) center.rows.set(`${row.c}\n${row.i}`, { c: row.c, i: row.i, d: row.json === null ? null : JSON.parse(row.json), x: row.json === null, rev: center.revision });
      return { revision: center.revision, previous, applied: true };
    },
    async member(authUserId) { return members.get(authUserId); },
    async putMember(member) {
      const existing = members.get(member.authUserId);
      if (existing) return existing.centerId === member.centerId && existing.userId === member.userId;
      members.set(member.authUserId, member);
      return true;
    },
    ...memorySubscriptionIndex(),
    ...memorySquareTokens(),
  };
  const demo = () => centers.get('center-1');
  return { backend, centers, members, failures, get rows() { return demo()?.rows ?? new Map<string, StoredRow>(); }, get revision() { return demo()?.revision ?? 0; } };
}

const shop = createThinkificShop({});
const appFor = (backend: StorageBackend, seedDemo = true) => createApp(undefined, shop, { data: createPersistence(backend, { seedDemo }), identity: undefined, demoLogin: true }).app;

async function adminToken(app: ReturnType<typeof appFor>) {
  const response = await request(app).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'demo123' });
  return response.body.token as string;
}

const newEvent = { title: 'Fall Family Picnic', date: '2026-10-02', time: '4:00 PM' };

describe('Supabase persistence', () => {
  beforeEach(() => resetDemoStore());

  it('creates the demo center on first sign-in and reports the storage in health', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.storage).toBe('supabase');
    expect(db.revision).toBe(0);
    expect(await adminToken(app)).toBeTruthy();
    expect(db.revision).toBe(1);
    expect(db.rows.get('children\nchild-1')?.d).toMatchObject({ id: 'child-1' });
  });

  it('never creates the demo center unless asked to', async () => {
    const db = fakeDatabase();
    const response = await request(appFor(db.backend, false)).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'demo123' });
    expect(response.status).not.toBe(200);
    expect(db.centers.size).toBe(0);
  });

  it('keeps changes through a restart, in their saved order', async () => {
    const db = fakeDatabase();
    const first = appFor(db.backend);
    const token = await adminToken(first);
    const created = await request(first).post('/api/events').set('Authorization', `Bearer ${token}`).send(newEvent);
    expect(created.status).toBe(201);
    const order = [...db.rows.get('__order\nchildren')!.d as string[]];

    resetDemoStore(); // a cold start
    const restarted = appFor(db.backend);
    const dashboard = await request(restarted).get('/api/dashboard').set('Authorization', `Bearer ${await adminToken(restarted)}`);
    expect(dashboard.body.events.some((event: { id: string }) => event.id === created.body.id)).toBe(true);
    expect(dashboard.body.children.map((child: { id: string }) => child.id)).toEqual(order);
  });

  it('applies another instance’s edits and deletions from its own baseline', async () => {
    const db = fakeDatabase();
    const a = appFor(db.backend);
    const b = appFor(db.backend);
    const tokenA = await adminToken(a);
    const tokenB = await adminToken(b); // b is loaded too
    const created = await request(a).post('/api/events').set('Authorization', `Bearer ${tokenA}`).send(newEvent);
    await request(a).delete(`/api/events/${created.body.id}`).set('Authorization', `Bearer ${tokenA}`);
    expect(db.rows.get(`events\n${created.body.id}`)?.x).toBe(true);

    const dashboard = await request(b).get('/api/dashboard').set('Authorization', `Bearer ${tokenB}`);
    expect(dashboard.body.events.some((event: { id: string }) => event.id === created.body.id)).toBe(false);
    const stored = [...db.rows.values()].filter(row => row.c === 'events' && !row.x).length;
    expect(dashboard.body.events.length).toBe(stored);
  });

  it('answers 503 and discards the change when the save fails', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const token = await adminToken(app);
    db.failures.commit = 1;
    const response = await request(app).post('/api/events').set('Authorization', `Bearer ${token}`).send(newEvent);
    expect(response.status).toBe(503);
    expect(response.body.error).toBe('storage_unavailable');
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.events.some((event: { title: string }) => event.title === newEvent.title)).toBe(false);
    expect([...db.rows.values()].filter(row => row.c === 'events' && (row.d as { title?: string }).title === newEvent.title)).toHaveLength(0);
  });

  it('answers 503 when the database cannot be read', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const token = await adminToken(app);
    db.failures.sync = 1;
    const response = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(503);
    expect(response.body.error).toBe('storage_unavailable');
  });

  it('saves concurrent requests one after another without losing either', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const token = await adminToken(app);
    const [one, two] = await Promise.all([
      request(app).post('/api/events').set('Authorization', `Bearer ${token}`).send({ ...newEvent, title: 'Book Fair' }),
      request(app).post('/api/events').set('Authorization', `Bearer ${token}`).send({ ...newEvent, title: 'Art Night' }),
    ]);
    expect(db.rows.get(`events\n${one.body.id}`)?.x).toBe(false);
    expect(db.rows.get(`events\n${two.body.id}`)?.x).toBe(false);
    expect(db.rows.get('__order\nevents')?.d).toEqual(expect.arrayContaining([one.body.id, two.body.id]));
  });

  it('writes nothing for read-only requests', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const token = await adminToken(app);
    const revision = db.revision;
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(db.revision).toBe(revision);
  });

  it('keeps each center’s records apart', async () => {
    const db = fakeDatabase();
    const data = createPersistence(db.backend, { seedDemo: true });
    const app = createApp(undefined, shop, { data, identity: undefined, demoLogin: true }).app;
    const demoToken = await adminToken(app);
    const director = { id: 'user-oak', centerId: 'center-oak', name: 'Rae Oak', email: 'rae@oak.test', role: 'admin' as const, avatar: 'RO', classroomIds: [], childIds: [] };
    expect(await data.createCenter(createCenterStore({ id: 'center-oak', name: 'Oak Tree', address: '', phone: '', license: '', capacity: 0, autoWeeklyBilling: false }, director))).toBe(true);
    const oakToken = signUser(director);

    await request(app).post('/api/events').set('Authorization', `Bearer ${oakToken}`).send({ ...newEvent, title: 'Oak Open House' });
    const oak = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${oakToken}`);
    const demo = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${demoToken}`);
    expect(oak.body.center.name).toBe('Oak Tree');
    expect(oak.body.children).toHaveLength(0);
    expect(oak.body.events.map((event: { title: string }) => event.title)).toEqual(['Oak Open House']);
    expect(demo.body.events.some((event: { title: string }) => event.title === 'Oak Open House')).toBe(false);
    expect(db.centers.get('center-oak')!.rows.has('children\nchild-1')).toBe(false);

    // A token from one center can never reach another center's records.
    const child = demo.body.children[0].id as string;
    const crossed = await request(app).patch(`/api/attendance/${child}`).set('Authorization', `Bearer ${oakToken}`).send({ status: 'present' });
    expect(crossed.status).toBe(404);
  });

  it('signs out a session whose center no longer exists', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const ghost = signUser({ id: 'user-x', centerId: 'center-gone', name: 'X', email: 'x@x.test', role: 'admin', avatar: 'X', classroomIds: [], childIds: [] });
    const response = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${ghost}`);
    expect(response.status).toBe(401);
  });
});

describe('Supabase settings', () => {
  it('stays in memory without settings and refuses a partial setup', () => {
    expect(createSupabasePersistence({})).toBeUndefined();
    expect(() => createSupabasePersistence({ SUPABASE_URL: 'https://x.supabase.co', COMPASS_DB_KEY: 'k' })).toThrow(/incomplete/);
    expect(() => createSupabasePersistence({ SUPABASE_URL: 'http://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'p', COMPASS_DB_KEY: 'k' })).toThrow(/incomplete/);
  });

  it('calls the key-guarded RPCs with the publishable key, the storage key and the center', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ revision: 3, previous: 2, applied: true }), { status: 200 }));
    const backend = supabaseBackend('https://ref.supabase.co', 'sb_publishable_x', 'storage-secret', fetchMock as unknown as typeof fetch);
    await backend.commit('center-1', [{ c: 'events', i: 'e1', json: '{"id":"e1","title":"Picnic"}' }, { c: 'events', i: 'e2', json: null }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ref.supabase.co/rest/v1/rpc/compass_center_commit');
    expect((init.headers as Record<string, string>).apikey).toBe('sb_publishable_x');
    expect(JSON.parse(String(init.body))).toEqual({ p_key: 'storage-secret', p_center: 'center-1', p_create: false, p_rows: [{ c: 'events', i: 'e1', d: { id: 'e1', title: 'Picnic' } }, { c: 'events', i: 'e2', d: null }] });

    fetchMock.mockResolvedValueOnce(new Response('null', { status: 200 }));
    expect(await backend.member('3f1c4ad2-0000-4000-8000-000000000000')).toBeUndefined();
    expect(JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ p_key: 'storage-secret', p_auth_user: '3f1c4ad2-0000-4000-8000-000000000000' });

    fetchMock.mockResolvedValueOnce(new Response('{"message":"invalid storage key"}', { status: 400 }));
    await expect(backend.sync('center-1', 0)).rejects.toThrow(/compass_center_sync failed with 400/);
  });

  it('keeps each center’s Square tokens through their own key-guarded RPCs', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('null', { status: 200 }));
    const backend = supabaseBackend('https://ref.supabase.co', 'sb_publishable_x', 'storage-secret', fetchMock as unknown as typeof fetch);
    expect(await backend.squareTokens('center-1')).toBeUndefined();
    await backend.putSquareTokens('center-1', { merchantId: 'M1', accessToken: 'v1.a.b.c', refreshToken: 'v1.d.e.f', expiresAt: '2027-01-27T00:00:00Z', scopes: 'PAYMENTS_WRITE' });
    fetchMock.mockResolvedValueOnce(new Response('{"merchantId":"M1","sharedWith":0}', { status: 200 }));
    expect(await backend.removeSquareTokens('center-1')).toEqual({ merchantId: 'M1', sharedWith: 0 });
    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url).split('/rpc/')[1], JSON.parse(String(init!.body))]);
    expect(calls).toEqual([
      ['compass_square_tokens_get', { p_key: 'storage-secret', p_center: 'center-1' }],
      ['compass_square_tokens_put', { p_key: 'storage-secret', p_center: 'center-1', p_merchant: 'M1', p_access: 'v1.a.b.c', p_refresh: 'v1.d.e.f', p_expires: '2027-01-27T00:00:00Z', p_scopes: 'PAYMENTS_WRITE' }],
      ['compass_square_tokens_delete', { p_key: 'storage-secret', p_center: 'center-1' }],
    ]);
  });
});
