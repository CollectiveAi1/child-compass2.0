import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import type { FileStorage } from './files';
import { resetDemoStore, store } from './store';
import { createThinkificShop } from './thinkific';

const shop = createThinkificShop({});

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
// The first bytes of a real JPEG, then filler: enough for the server's type check.
const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]).toString('base64')}`;

async function login(app: ReturnType<typeof createApp>['app'], email: string) {
  const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

function memoryStorage() {
  const objects = new Map<string, number>();
  const removed: string[] = [];
  const storage: FileStorage = {
    maxBytes: 25 * 1024 * 1024,
    async createUpload(path) { return `https://storage.test/upload/${path}?token=one-time`; },
    async stat(path) { return objects.has(path) ? { size: objects.get(path)! } : undefined; },
    async downloadUrl(path, fileName) { return `https://storage.test/download/${path}?token=short&download=${encodeURIComponent(fileName)}`; },
    async remove(path) { objects.delete(path); removed.push(path); },
  };
  const put = (uploadUrl: string, size: number) => objects.set(decodeURIComponent(new URL(uploadUrl).pathname.replace('/upload/', '')), size);
  return { storage, objects, removed, put };
}

const moment = (body: Record<string, unknown> = {}) => ({ childIds: ['child-1'], type: 'moment', title: 'Painting time', body: 'Mia painted a sun.', ...body });

describe('lesson plans', () => {
  beforeEach(() => resetDemoStore());

  it('lets a director write, edit and delete a lesson plan that the room’s teachers see', async () => {
    const { app } = createApp(undefined, shop, { files: undefined });
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo'); // Sunbeams
    const meadowTeacher = await login(app, 'amara@compass.demo'); // Meadow
    const parent = await login(app, 'parent@compass.demo');

    const plan = { classroomId: 'room-sunbeams', date: '2027-01-04', theme: 'Winter Wonders', goal: 'Notice how ice melts.', materials: ['Ice cubes', 'Trays'], schedule: [{ time: '9:00 AM', title: 'Circle time', detail: 'Weather song' }] };
    const created = await request(app).post('/api/curriculum').set(auth(admin)).send(plan);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ ...plan, updatedBy: expect.any(String) });
    const id = created.body.id as string;

    const plans = async (token: string) => ((await request(app).get('/api/dashboard').set(auth(token))).body.curriculum as { id: string }[]).map(item => item.id);
    expect(await plans(teacher)).toContain(id);
    expect(await plans(meadowTeacher)).not.toContain(id);
    expect(await plans(parent)).toEqual([]);

    const edited = await request(app).patch(`/api/curriculum/${id}`).set(auth(admin)).send({ theme: 'Winter Wonders, Week 2', schedule: [] });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ theme: 'Winter Wonders, Week 2', schedule: [], materials: ['Ice cubes', 'Trays'] });

    const removed = await request(app).delete(`/api/curriculum/${id}`).set(auth(admin));
    expect(removed.status).toBe(200);
    expect(await plans(admin)).not.toContain(id);
  });

  it('keeps lesson plan writing to directors and checks the details', async () => {
    const { app } = createApp(undefined, shop, { files: undefined });
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo');
    const plan = { classroomId: 'room-sunbeams', date: '2027-01-04', theme: 'Shapes', goal: '', materials: [], schedule: [] };
    expect((await request(app).post('/api/curriculum').set(auth(teacher)).send(plan)).status).toBe(403);
    expect((await request(app).patch('/api/curriculum/curriculum-1').set(auth(teacher)).send({ theme: 'x' })).status).toBe(403);
    expect((await request(app).post('/api/curriculum').set(auth(admin)).send({ ...plan, classroomId: 'room-nowhere' })).status).toBe(400);
    expect((await request(app).post('/api/curriculum').set(auth(admin)).send({ ...plan, theme: ' ' })).status).toBe(400);
    expect((await request(app).post('/api/curriculum').set(auth(admin)).send({ ...plan, date: 'next week' })).status).toBe(400);
    expect((await request(app).patch('/api/curriculum/nope').set(auth(admin)).send({ theme: 'x' })).status).toBe(404);
  });
});

describe('moment photos', () => {
  beforeEach(() => resetDemoStore());

  it('shows an inline photo only to the tagged child’s family and teachers', async () => {
    const { app } = createApp(undefined, shop, { files: undefined });
    const admin = await login(app, 'admin@compass.demo');
    const teacher = await login(app, 'teacher@compass.demo'); // Sunbeams: Mia's room
    const meadowTeacher = await login(app, 'amara@compass.demo');
    const parent = await login(app, 'parent@compass.demo'); // Mia
    const otherParent = await login(app, 'priya@compass.demo'); // Arlo, same room

    const created = await request(app).post('/api/activities').set(auth(teacher)).send(moment({ photoDataUrl: jpeg }));
    expect(created.status).toBe(201);
    expect(created.body.photo).toEqual({ contentType: 'image/jpeg', size: 68, storage: 'inline' });
    expect(created.body).not.toHaveProperty('photoDataUrl');
    const id = created.body.id as string;

    const dashboard = await request(app).get('/api/dashboard').set(auth(parent));
    const shown = (dashboard.body.activities as { id: string }[]).find(item => item.id === id);
    expect(shown).toMatchObject({ photo: { storage: 'inline' } });
    expect(JSON.stringify(dashboard.body)).not.toContain(jpeg.slice(30, 60));

    for (const token of [admin, teacher, parent]) {
      const photo = await request(app).get(`/api/activities/${id}/photo`).set(auth(token));
      expect(photo.status).toBe(200);
      expect(photo.body.url).toBe(jpeg);
    }
    for (const token of [otherParent, meadowTeacher]) {
      expect((await request(app).get(`/api/activities/${id}/photo`).set(auth(token))).status).toBe(404);
      const theirs = await request(app).get('/api/dashboard').set(auth(token));
      expect((theirs.body.activities as { id: string }[]).map(item => item.id)).not.toContain(id);
    }
  });

  it('refuses files that are not photos, and photos on anything but a moment', async () => {
    const { app } = createApp(undefined, shop, { files: undefined });
    const teacher = await login(app, 'teacher@compass.demo');
    const post = (body: Record<string, unknown>) => request(app).post('/api/activities').set(auth(teacher)).send(moment(body));
    expect((await post({ photoDataUrl: `data:text/html;base64,${Buffer.from('<script>').toString('base64')}` })).status).toBe(400);
    expect((await post({ photoDataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` })).status).toBe(400);
    expect((await post({ photoDataUrl: `data:image/jpeg;base64,${Buffer.from('not really a jpeg').toString('base64')}` })).status).toBe(400);
    expect((await post({ type: 'meal', photoDataUrl: jpeg })).status).toBe(400);
    // An arbitrary picture address is no longer accepted from the form.
    const linked = await post({ mediaUrl: 'https://tracker.example/pixel.png' });
    expect(linked.status).toBe(201);
    expect(linked.body.mediaUrl).toBeUndefined();
    expect(linked.body.photo).toBeUndefined();
  });

  it('uploads to file storage with a one-time ticket and serves a short-lived link', async () => {
    const files = memoryStorage();
    const { app } = createApp(undefined, shop, { files: files.storage });
    const teacher = await login(app, 'teacher@compass.demo');
    const otherTeacher = await login(app, 'sofia@compass.demo');
    const parent = await login(app, 'parent@compass.demo');
    const otherParent = await login(app, 'priya@compass.demo');

    // With storage on, inline photos are turned away.
    expect((await request(app).post('/api/activities').set(auth(teacher)).send(moment({ photoDataUrl: jpeg }))).status).toBe(409);
    expect((await request(app).post('/api/activities/photos/uploads').set(auth(teacher)).send({ contentType: 'image/svg+xml', size: 10 })).status).toBe(400);
    expect((await request(app).post('/api/activities/photos/uploads').set(auth(parent)).send({ contentType: 'image/jpeg', size: 10 })).status).toBe(403);

    const upload = await request(app).post('/api/activities/photos/uploads').set(auth(teacher)).send({ contentType: 'image/jpeg', size: 120_000 });
    expect(upload.status).toBe(201);
    expect(upload.body.uploadUrl).toMatch(/\/moments\//);
    const ticket = upload.body.ticket as string;

    // Not uploaded yet.
    expect((await request(app).post('/api/activities').set(auth(teacher)).send(moment({ photoTicket: ticket }))).status).toBe(409);
    files.put(upload.body.uploadUrl, 120_000);
    expect((await request(app).post('/api/activities').set(auth(otherTeacher)).send(moment({ photoTicket: ticket }))).status).toBe(403);
    const created = await request(app).post('/api/activities').set(auth(teacher)).send(moment({ photoTicket: ticket }));
    expect(created.status).toBe(201);
    expect(created.body.photo).toEqual({ contentType: 'image/jpeg', size: 120_000, storage: 'bucket' });
    expect(created.body).not.toHaveProperty('photoPath');
    // The same upload can't go on a second moment.
    expect((await request(app).post('/api/activities').set(auth(teacher)).send(moment({ photoTicket: ticket }))).status).toBe(409);

    const id = created.body.id as string;
    const link = await request(app).get(`/api/activities/${id}/photo`).set(auth(parent));
    expect(link.status).toBe(200);
    expect(link.body.url).toMatch(/^https:\/\/storage\.test\/download\/.+\/moments\/.+\.jpg\?token=short/);
    expect((await request(app).get(`/api/activities/${id}/photo`).set(auth(otherParent))).status).toBe(404);

    // The teacher who shared it can take it down, and the photo goes with it.
    const removed = await request(app).delete(`/api/activities/${id}`).set(auth(teacher));
    expect(removed.status).toBe(200);
    expect(files.removed).toHaveLength(1);
    expect(files.objects.size).toBe(0);
    expect(store().activities.some(item => item.id === id)).toBe(false);
  });

  it('lets directors remove any moment and teachers only their own', async () => {
    const { app } = createApp(undefined, shop, { files: undefined });
    const admin = await login(app, 'admin@compass.demo');
    const meadowTeacher = await login(app, 'amara@compass.demo');
    const parent = await login(app, 'parent@compass.demo');
    // activity-6 is Amara's; activity-1 is Jordan's (Sunbeams).
    expect((await request(app).delete('/api/activities/activity-1').set(auth(meadowTeacher))).status).toBe(404);
    expect((await request(app).delete('/api/activities/activity-1').set(auth(parent))).status).toBe(403);
    expect((await request(app).delete('/api/activities/activity-6').set(auth(meadowTeacher))).status).toBe(200);
    expect((await request(app).delete('/api/activities/activity-1').set(auth(admin))).status).toBe(200);
  });

  it('sends live updates about moments with the id only', async () => {
    const events: { event: string; payload: unknown }[] = [];
    const { app } = createApp((event, payload) => events.push({ event, payload }), shop, { files: undefined });
    const teacher = await login(app, 'teacher@compass.demo');
    const created = await request(app).post('/api/activities').set(auth(teacher)).send(moment({ photoDataUrl: jpeg }));
    await request(app).patch(`/api/activities/${created.body.id}/like`).set(auth(teacher));
    const momentEvents = events.filter(item => item.event.startsWith('activity:'));
    expect(momentEvents.map(item => item.payload)).toEqual([{ id: created.body.id }, { id: created.body.id }]);
  });
});
