import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from './app';
import { ticketSecret } from './auth';
import { createFileStorage, supabaseFileStorage, type FileStorage } from './files';
import { IdentityError, type Identity } from './identity';
import { createMemoryCenters } from './persistence';
import { resetDemoStore } from './store';
import { createThinkificShop } from './thinkific';

const shop = createThinkificShop({});
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const text = (body: string) => `data:text/plain;base64,${Buffer.from(body).toString('base64')}`;

async function login(app: ReturnType<typeof createApp>['app'], email: string) {
  const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

/** A stand-in for the private bucket: uploads land when the test says so. */
function memoryStorage(maxBytes = 25 * 1024 * 1024) {
  const objects = new Map<string, number>();
  const removed: string[] = [];
  const storage: FileStorage = {
    maxBytes,
    async createUpload(path) { return `https://storage.test/upload/${path}?token=one-time`; },
    async stat(path) { return objects.has(path) ? { size: objects.get(path)! } : undefined; },
    async downloadUrl(path, fileName) { return `https://storage.test/download/${path}?token=short&download=${encodeURIComponent(fileName)}`; },
    async remove(path) { objects.delete(path); removed.push(path); },
  };
  const put = (uploadUrl: string, size: number) => objects.set(decodeURIComponent(new URL(uploadUrl).pathname.replace('/upload/', '')), size);
  return { storage, objects, removed, put };
}

async function upload(app: ReturnType<typeof createApp>['app'], token: string, body: Record<string, unknown>) {
  return request(app).post('/api/documents').set(auth(token)).send({ category: 'other', contentType: 'text/plain', size: 5, dataUrl: text('hello'), ...body });
}

describe('center files', () => {
  beforeEach(() => resetDemoStore());

  it('shows each person only the files shared with them', async () => {
    const { app } = createApp();
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo'); // Sunbeams
    const meadowTeacher = await login(app, 'amara@compass.demo'); // Meadow
    const parent = await login(app, 'parent@compass.demo'); // Mia, Sunbeams
    const otherParent = await login(app, 'priya@compass.demo'); // Arlo, Sunbeams

    const files = {
      everyone: (await upload(app, admin, { name: 'Holiday hours.pdf', category: 'newsletters', audience: 'everyone' })).body.id,
      sunbeams: (await upload(app, admin, { name: 'Sunbeams supply list', audience: 'classroom', classroomId: 'room-sunbeams' })).body.id,
      mia: (await upload(app, admin, { name: 'Mia enrollment form', category: 'forms', audience: 'family', childId: 'child-1' })).body.id,
      staff: (await upload(app, admin, { name: 'Staff handbook', category: 'policies', audience: 'staff' })).body.id,
      directors: (await upload(app, admin, { name: 'Payroll notes', category: 'financial', audience: 'admins' })).body.id,
    };
    for (const id of Object.values(files)) expect(id).toEqual(expect.any(String));

    const visible = async (token: string) => {
      const dashboard = await request(app).get('/api/dashboard').set(auth(token));
      return (dashboard.body.documents as { id: string }[]).map(item => item.id);
    };
    const all = Object.values(files);
    expect(await visible(admin)).toEqual(expect.arrayContaining(all));
    expect(await visible(teacher)).toEqual(expect.arrayContaining([files.everyone, files.sunbeams, files.mia, files.staff]));
    expect(await visible(teacher)).not.toContain(files.directors);
    expect(await visible(meadowTeacher)).toEqual(expect.arrayContaining([files.everyone, files.staff]));
    expect(await visible(meadowTeacher)).not.toEqual(expect.arrayContaining([files.sunbeams]));
    expect(await visible(meadowTeacher)).not.toContain(files.mia);
    const created = async (token: string) => (await visible(token)).filter(id => all.includes(id)).sort();
    expect(await created(parent)).toEqual([files.everyone, files.sunbeams, files.mia].sort());
    expect(await created(otherParent)).toEqual([files.everyone, files.sunbeams].sort());
    // The demo's seeded family forms are shared with everyone.
    expect(await visible(parent)).toEqual(expect.arrayContaining(['document-2', 'document-8']));

    // Downloads follow the same rule; a hidden file reads as missing.
    const download = await request(app).get(`/api/documents/${files.mia}`).set(auth(parent));
    expect(download.status).toBe(200);
    expect(download.body.dataUrl).toBe(text('hello'));
    expect((await request(app).get(`/api/documents/${files.mia}`).set(auth(otherParent))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${files.staff}`).set(auth(parent))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${files.directors}`).set(auth(teacher))).status).toBe(404);

    // The seeded files have no audience, so they stay with staff.
    expect(await visible(parent)).not.toContain('document-1');
    expect(await visible(teacher)).toContain('document-1');
  });

  it('keeps dashboard file lists free of bytes and tells staff how large a file may be', async () => {
    const { app } = createApp();
    const admin = await login(app, 'admin@compass.demo');
    const parent = await login(app, 'parent@compass.demo');
    await upload(app, admin, { name: 'Welcome letter', audience: 'everyone' });
    const staffView = await request(app).get('/api/dashboard').set(auth(admin));
    expect(staffView.body.documents.every((item: Record<string, unknown>) => !('dataUrl' in item) && !('objectPath' in item))).toBe(true);
    expect(staffView.body.fileStorage).toEqual({ mode: 'inline', maxBytes: 3 * 1024 * 1024 });
    const parentView = await request(app).get('/api/dashboard').set(auth(parent));
    expect(parentView.body.fileStorage).toBeUndefined();
  });

  it('lets teachers share only with their own classrooms and families, and parents upload nothing', async () => {
    const { app } = createApp();
    const teacher = await login(app, 'teacher@compass.demo');
    const parent = await login(app, 'parent@compass.demo');
    expect((await upload(app, teacher, { name: 'Sunbeams plan', audience: 'classroom', classroomId: 'room-sunbeams' })).status).toBe(201);
    expect((await upload(app, teacher, { name: 'Note for Mia', audience: 'family', childId: 'child-1' })).status).toBe(201);
    expect((await upload(app, teacher, { name: 'For the director', audience: 'admins' })).status).toBe(201);
    expect((await upload(app, teacher, { name: 'Meadow plan', audience: 'classroom', classroomId: 'room-meadow' })).status).toBe(400);
    expect((await upload(app, teacher, { name: 'Meadow family', audience: 'family', childId: 'child-9' })).status).toBe(400);
    expect((await upload(app, teacher, { name: 'To all', audience: 'everyone' })).status).toBe(400);
    expect((await upload(app, teacher, { name: 'No room', audience: 'classroom' })).status).toBe(400);
    expect((await upload(app, parent, { name: 'From a parent', audience: 'everyone' })).status).toBe(403);
  });

  it('lets a teacher see and manage a file they shared with directors only', async () => {
    const { app } = createApp();
    const teacher = await login(app, 'teacher@compass.demo');
    const otherTeacher = await login(app, 'sofia@compass.demo');
    const uploaded = await upload(app, teacher, { name: 'Incident draft', audience: 'admins' });
    expect((await request(app).get(`/api/documents/${uploaded.body.id}`).set(auth(teacher))).status).toBe(200);
    expect((await request(app).get(`/api/documents/${uploaded.body.id}`).set(auth(otherTeacher))).status).toBe(404);
    const renamed = await request(app).patch(`/api/documents/${uploaded.body.id}`).set(auth(teacher)).send({ name: 'Incident report' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Incident report');
  });

  it('lets directors and uploaders change who can see a file, and no one else', async () => {
    const { app } = createApp();
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo');
    const parent = await login(app, 'parent@compass.demo');
    const id = (await upload(app, admin, { name: 'Draft newsletter', audience: 'staff' })).body.id;
    expect((await request(app).get(`/api/documents/${id}`).set(auth(parent))).status).toBe(404);

    expect((await request(app).patch(`/api/documents/${id}`).set(auth(teacher)).send({ audience: 'everyone' })).status).toBe(403);
    const shared = await request(app).patch(`/api/documents/${id}`).set(auth(admin)).send({ audience: 'family', childId: 'child-1', note: 'Please sign and return' });
    expect(shared.status).toBe(200);
    expect(shared.body).toMatchObject({ audience: 'family', childId: 'child-1', note: 'Please sign and return' });
    expect((await request(app).get(`/api/documents/${id}`).set(auth(parent))).status).toBe(200);

    const moved = await request(app).patch(`/api/documents/${id}`).set(auth(admin)).send({ audience: 'classroom', classroomId: 'room-meadow', note: '' });
    expect(moved.body.childId).toBeUndefined();
    expect(moved.body.note).toBeUndefined();
    expect((await request(app).get(`/api/documents/${id}`).set(auth(parent))).status).toBe(404);
    expect((await request(app).patch(`/api/documents/${id}`).set(auth(parent)).send({ name: 'x' })).status).toBe(403);
  });

  it('lets teachers remove their own files but not a director’s', async () => {
    const { app } = createApp();
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo');
    const mine = (await upload(app, teacher, { name: 'My plan', audience: 'staff' })).body.id;
    const theirs = (await upload(app, admin, { name: 'Director file', audience: 'staff' })).body.id;
    expect((await request(app).delete(`/api/documents/${theirs}`).set(auth(teacher))).status).toBe(403);
    expect((await request(app).delete(`/api/documents/${mine}`).set(auth(teacher))).status).toBe(200);
    expect((await request(app).delete(`/api/documents/${theirs}`).set(auth(admin))).status).toBe(200);
  });

  it('turns away files over the inline size limit', async () => {
    const { app } = createApp();
    const admin = await login(app, 'admin@compass.demo');
    const response = await upload(app, admin, { name: 'Huge', size: 4 * 1024 * 1024 });
    expect(response.status).toBe(413);
  });

  describe('with file storage', () => {
    it('uploads through a one-time link and downloads through a short-lived one', async () => {
      const bucket = memoryStorage();
      const { app } = createApp(undefined, shop, { files: bucket.storage });
      const admin = await login(app, 'admin@compass.demo');
      const parent = await login(app, 'parent@compass.demo');

      const dashboard = await request(app).get('/api/dashboard').set(auth(admin));
      expect(dashboard.body.fileStorage).toEqual({ mode: 'bucket', maxBytes: 25 * 1024 * 1024 });
      expect((await upload(app, admin, { name: 'Inline' })).status).toBe(409);

      const started = await request(app).post('/api/documents/uploads').set(auth(admin))
        .send({ name: 'Parent handbook 2027.pdf', category: 'policies', contentType: 'application/pdf', size: 8_000_000, audience: 'everyone' });
      expect(started.status).toBe(201);
      expect(started.body.uploadUrl).toContain('center-1/');
      expect(started.body.uploadUrl).toContain('Parent_handbook_2027.pdf');

      const early = await request(app).post('/api/documents/uploads/complete').set(auth(admin)).send({ ticket: started.body.ticket });
      expect(early.status).toBe(409);

      bucket.put(started.body.uploadUrl, 7_999_000);
      const done = await request(app).post('/api/documents/uploads/complete').set(auth(admin)).send({ ticket: started.body.ticket });
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ name: 'Parent handbook 2027.pdf', size: 7_999_000, storage: 'bucket', audience: 'everyone' });
      expect(done.body.objectPath).toBeUndefined();
      // Completing twice saves one file.
      expect((await request(app).post('/api/documents/uploads/complete').set(auth(admin)).send({ ticket: started.body.ticket })).status).toBe(200);
      const list = await request(app).get('/api/dashboard').set(auth(parent));
      expect(list.body.documents.filter((item: { id: string }) => item.id === done.body.id)).toHaveLength(1);

      const download = await request(app).get(`/api/documents/${done.body.id}`).set(auth(parent));
      expect(download.status).toBe(200);
      expect(download.body.url).toContain('download=Parent%20handbook%202027.pdf');
      expect(download.body.dataUrl).toBeUndefined();

      expect((await request(app).delete(`/api/documents/${done.body.id}`).set(auth(admin))).status).toBe(200);
      expect(bucket.removed).toHaveLength(1);
      expect(bucket.objects.size).toBe(0);
    });

    it('still serves files saved inline before storage was turned on', async () => {
      const bucket = memoryStorage();
      const { app } = createApp(undefined, shop, { files: bucket.storage });
      const admin = await login(app, 'admin@compass.demo');
      const download = await request(app).get('/api/documents/document-1').set(auth(admin));
      expect(download.status).toBe(200);
      expect(download.body.dataUrl).toMatch(/^data:/);
    });

    it('refuses tickets that were tampered with, belong to someone else, or ran over the size limit', async () => {
      const bucket = memoryStorage(1000);
      const { app } = createApp(undefined, shop, { files: bucket.storage });
      const admin = await login(app, 'admin@compass.demo');
      const teacher = await login(app, 'teacher@compass.demo');
      expect((await request(app).post('/api/documents/uploads').set(auth(admin)).send({ name: 'Big', category: 'other', contentType: 'text/plain', size: 5000 })).status).toBe(413);

      const started = await request(app).post('/api/documents/uploads').set(auth(admin)).send({ name: 'Small', category: 'other', contentType: 'text/plain', size: 500 });
      expect(started.status).toBe(201);
      expect((await request(app).post('/api/documents/uploads/complete').set(auth(teacher)).send({ ticket: started.body.ticket })).status).toBe(403);

      const forged = jwt.sign({ ...jwt.decode(started.body.ticket) as object, audience: 'everyone' }, 'wrong-secret');
      expect((await request(app).post('/api/documents/uploads/complete').set(auth(admin)).send({ ticket: forged })).status).toBe(400);
      // A ticket is not a session token.
      expect((await request(app).get('/api/dashboard').set(auth(started.body.ticket))).status).toBe(401);

      bucket.put(started.body.uploadUrl, 5000); // more than was declared and allowed
      expect((await request(app).post('/api/documents/uploads/complete').set(auth(admin)).send({ ticket: started.body.ticket })).status).toBe(413);
      expect(bucket.objects.size).toBe(0);
    });

    it('signs tickets with their own secret', () => {
      expect(ticketSecret()).not.toBe(process.env.JWT_SECRET);
    });
  });

  describe('Supabase Storage client', () => {
    function fakeSupabase() {
      const calls: { method: string; url: string; headers: Record<string, string>; body?: unknown }[] = [];
      const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const call = { method: init?.method ?? 'GET', url: String(url), headers: init?.headers as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : undefined };
        calls.push(call);
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
        if (call.url.includes('/object/upload/sign/')) return json({ url: '/object/upload/sign/center-files/center-1/doc-1/a.pdf?token=up' });
        if (call.url.includes('/object/list/')) return json([{ name: 'a.pdf', metadata: { size: 1234, mimetype: 'application/pdf' } }]);
        if (call.url.includes('/object/sign/')) return json({ signedURL: '/object/sign/center-files/center-1/doc-1/a.pdf?token=down' });
        if (call.method === 'DELETE') return json([{ name: 'center-1/doc-1/a.pdf' }]);
        return json({ message: 'nope' }, 400);
      });
      return { calls, fetchImpl };
    }

    it('talks to the private bucket with the service key', async () => {
      const fake = fakeSupabase();
      const storage = supabaseFileStorage({ url: 'https://proj.supabase.co/', serviceKey: 'sb_secret_abc', bucket: 'center-files' }, fake.fetchImpl as typeof fetch);
      expect(await storage.createUpload('center-1/doc-1/a.pdf')).toBe('https://proj.supabase.co/storage/v1/object/upload/sign/center-files/center-1/doc-1/a.pdf?token=up');
      expect(await storage.stat('center-1/doc-1/a.pdf')).toEqual({ size: 1234, contentType: 'application/pdf' });
      expect(fake.calls[1]!.body).toEqual({ prefix: 'center-1/doc-1', search: 'a.pdf', limit: 10 });
      expect(await storage.downloadUrl('center-1/doc-1/a.pdf', 'My file.pdf')).toBe('https://proj.supabase.co/storage/v1/object/sign/center-files/center-1/doc-1/a.pdf?token=down&download=My%20file.pdf');
      await storage.remove('center-1/doc-1/a.pdf');
      expect(fake.calls[3]).toMatchObject({ method: 'DELETE', url: 'https://proj.supabase.co/storage/v1/object/center-files', body: { prefixes: ['center-1/doc-1/a.pdf'] } });
      for (const call of fake.calls) {
        expect(call.headers.apikey).toBe('sb_secret_abc');
        expect(call.headers.Authorization).toBeUndefined();
      }
    });

    it('also sends a legacy service key as a bearer token', async () => {
      const fake = fakeSupabase();
      const storage = supabaseFileStorage({ url: 'https://proj.supabase.co', serviceKey: 'eyJlegacy', bucket: 'center-files' }, fake.fetchImpl as typeof fetch);
      await storage.createUpload('center-1/doc-1/a.pdf');
      expect(fake.calls[0]!.headers.Authorization).toBe('Bearer eyJlegacy');
    });

    it('reports storage failures as a plain error', async () => {
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: 'Bucket not found' }), { status: 404 }));
      const storage = supabaseFileStorage({ url: 'https://proj.supabase.co', serviceKey: 'k', bucket: 'missing' }, fetchImpl as typeof fetch);
      await expect(storage.createUpload('a/b/c')).rejects.toThrow('Bucket not found');

      const { app } = createApp(undefined, shop, { files: storage });
      const admin = await login(app, 'admin@compass.demo');
      const response = await request(app).post('/api/documents/uploads').set(auth(admin)).send({ name: 'x', category: 'other', contentType: 'text/plain', size: 10 });
      expect(response.status).toBe(502);
      expect(response.body.error).toBe('storage_failed');
    });

    it('turns on only when the bucket and Supabase keys are all set', () => {
      expect(createFileStorage({})).toBeUndefined();
      expect(() => createFileStorage({ COMPASS_FILES_BUCKET: 'center-files' })).toThrow();
      expect(createFileStorage({ COMPASS_FILES_BUCKET: 'center-files', SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' })?.maxBytes).toBe(25 * 1024 * 1024);
    });
  });
});

describe('center files across centers', () => {
  const previousSecret = process.env.JWT_SECRET;
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-that-is-not-the-demo-one'; });
  afterAll(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  beforeEach(() => resetDemoStore());

  it('never shows one center’s files to another', async () => {
    let token = '';
    const identity: Identity = {
      async signIn() { return { ok: false, reason: 'invalid' }; },
      async userForToken(value) { return value === token ? { id: '00000000-0000-4000-8000-000000000001', email: 'rae@oak.test' } : undefined; },
      async setPassword(value) { if (value !== token) throw new IdentityError('expired', 401, 'link_expired'); },
      async sendPasswordReset() { /* not used */ },
      async invite() { token = 'one-time-invite-link-token'; return '00000000-0000-4000-8000-000000000001'; },
      async findByEmail() { return undefined; },
      async changeEmail() { /* not used */ },
    };
    const { app } = createApp(undefined, shop, { data: createMemoryCenters(), identity, demoLogin: true, openSignup: true, appUrl: 'https://compass.test' });
    const demoAdmin = await login(app, 'admin@compass.demo');
    const shared = await upload(app, demoAdmin, { name: 'For every family', audience: 'everyone' });
    expect(shared.status).toBe(201);

    expect((await request(app).post('/api/centers').send({ centerName: 'Oak Tree', name: 'Rae Oak', email: 'rae@oak.test' })).status).toBe(201);
    const accepted = await request(app).post('/api/auth/accept').send({ accessToken: 'one-time-invite-link-token', password: 'correct horse battery' });
    expect(accepted.status).toBe(200);
    const oak = accepted.body.token as string;

    const dashboard = await request(app).get('/api/dashboard').set(auth(oak));
    expect(dashboard.body.documents).toEqual([]);
    expect((await request(app).get(`/api/documents/${shared.body.id}`).set(auth(oak))).status).toBe(404);
    expect((await request(app).delete(`/api/documents/${shared.body.id}`).set(auth(oak))).status).toBe(404);
  });
});
