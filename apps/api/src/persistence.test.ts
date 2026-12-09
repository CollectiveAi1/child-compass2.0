import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { createPersistence, createSupabasePersistence, supabaseBackend, type StorageBackend } from './persistence';
import { resetDemoStore, store } from './store';
import { createThinkificShop } from './thinkific';

interface StoredRow { c: string; i: string; d: unknown; x: boolean; rev: number }

// Mirrors compass_sync / compass_commit in supabase/migrations.
function fakeDatabase() {
  const rows = new Map<string, StoredRow>();
  let revision = 0;
  const failures = { sync: 0, commit: 0 };
  const backend: StorageBackend = {
    async sync(since) {
      if (failures.sync) { failures.sync -= 1; throw new Error('network down'); }
      if (since >= revision) return { revision, rows: [] };
      return { revision, rows: [...rows.values()].filter(row => row.rev > since && (since > 0 || !row.x)).map(({ c, i, d, x }) => ({ c, i, d: structuredClone(d), x })) };
    },
    async commit(list, seed = false) {
      if (failures.commit) { failures.commit -= 1; throw new Error('write rejected'); }
      if (seed && revision > 0) return { revision, previous: revision, applied: false };
      const previous = revision;
      revision += 1;
      for (const row of list) rows.set(`${row.c}\n${row.i}`, { c: row.c, i: row.i, d: row.json === null ? null : JSON.parse(row.json), x: row.json === null, rev: revision });
      return { revision, previous, applied: true };
    },
  };
  return { backend, rows, failures, get revision() { return revision; } };
}

const shop = createThinkificShop({});
const appFor = (backend: StorageBackend) => createApp(undefined, shop, createPersistence(backend)).app;

async function adminToken(app: ReturnType<typeof appFor>) {
  const response = await request(app).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'demo123' });
  return response.body.token as string;
}

const newEvent = { title: 'Fall Family Picnic', date: '2026-10-02', time: '4:00 PM' };

describe('Supabase persistence', () => {
  beforeEach(() => resetDemoStore());

  it('seeds an empty database on first use and reports the storage in health', async () => {
    const db = fakeDatabase();
    const health = await request(appFor(db.backend)).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.storage).toBe('supabase');
    expect(db.revision).toBe(1);
    expect(db.rows.get('children\nchild-1')?.d).toMatchObject({ id: 'child-1' });
    expect(db.rows.get('__order\nchildren')?.d).toEqual(store().children.map(child => child.id));
  });

  it('keeps changes through a restart, in their saved order', async () => {
    const db = fakeDatabase();
    const first = appFor(db.backend);
    const token = await adminToken(first);
    const created = await request(first).post('/api/events').set('Authorization', `Bearer ${token}`).send(newEvent);
    expect(created.status).toBe(201);
    const orderBefore = store().children.map(child => child.id);

    resetDemoStore(); // a cold start: memory is back to the seed
    const restarted = appFor(db.backend);
    const dashboard = await request(restarted).get('/api/dashboard').set('Authorization', `Bearer ${await adminToken(restarted)}`);
    expect(dashboard.body.events.some((event: { id: string }) => event.id === created.body.id)).toBe(true);
    expect(store().children.map(child => child.id)).toEqual(orderBefore);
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

    resetDemoStore(); // b's memory is stale; its next pull must rebuild from what it saw plus the changes
    const dashboard = await request(b).get('/api/dashboard').set('Authorization', `Bearer ${tokenB}`);
    expect(dashboard.body.events.some((event: { id: string }) => event.id === created.body.id)).toBe(false);
    expect(dashboard.body.events.length).toBe(store().events.length);
  });

  it('answers 503 and discards the change when the save fails', async () => {
    const db = fakeDatabase();
    const app = appFor(db.backend);
    const token = await adminToken(app);
    const eventsBefore = store().events.length;
    db.failures.commit = 1;
    const response = await request(app).post('/api/events').set('Authorization', `Bearer ${token}`).send(newEvent);
    expect(response.status).toBe(503);
    expect(response.body.error).toBe('storage_unavailable');
    expect(store().events.length).toBe(eventsBefore);
    expect([...db.rows.values()].filter(row => row.c === 'events' && (row.d as { title?: string }).title === newEvent.title)).toHaveLength(0);
  });

  it('answers 503 when the database cannot be read', async () => {
    const db = fakeDatabase();
    db.failures.sync = 1;
    const response = await request(appFor(db.backend)).get('/api/health');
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
});

describe('Supabase settings', () => {
  it('stays in memory without settings and refuses a partial setup', () => {
    expect(createSupabasePersistence({})).toBeUndefined();
    expect(() => createSupabasePersistence({ SUPABASE_URL: 'https://x.supabase.co', COMPASS_DB_KEY: 'k' })).toThrow(/incomplete/);
    expect(() => createSupabasePersistence({ SUPABASE_URL: 'http://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'p', COMPASS_DB_KEY: 'k' })).toThrow(/incomplete/);
  });

  it('calls the key-guarded RPCs with the publishable key and the storage key', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ revision: 3, previous: 2, applied: true }), { status: 200 }));
    const backend = supabaseBackend('https://ref.supabase.co', 'sb_publishable_x', 'storage-secret', fetchMock as unknown as typeof fetch);
    await backend.commit([{ c: 'events', i: 'e1', json: '{"id":"e1","title":"Picnic"}' }, { c: 'events', i: 'e2', json: null }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ref.supabase.co/rest/v1/rpc/compass_commit');
    expect((init.headers as Record<string, string>).apikey).toBe('sb_publishable_x');
    expect(JSON.parse(String(init.body))).toEqual({ p_key: 'storage-secret', p_seed: false, p_rows: [{ c: 'events', i: 'e1', d: { id: 'e1', title: 'Picnic' } }, { c: 'events', i: 'e2', d: null }] });

    fetchMock.mockResolvedValueOnce(new Response('{"message":"invalid storage key"}', { status: 400 }));
    await expect(backend.sync(0)).rejects.toThrow(/compass_sync failed with 400/);
  });
});
