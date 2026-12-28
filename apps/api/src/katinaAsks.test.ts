import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { User } from '@compass/shared';
import { createApp } from './app';
import { resetDemoStore, store } from './store';
import { createThinkificShop } from './thinkific';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const text = (body: string) => `data:text/plain;base64,${Buffer.from(body).toString('base64')}`;
const make = () => createApp(() => undefined, createThinkificShop({}), { identity: undefined, files: undefined, payments: undefined, subscriptions: undefined, alerts: undefined }).app;
async function login(app: ReturnType<typeof make>, email: string) {
  const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
  expect(response.status).toBe(200);
  return response.body as { token: string; user: User };
}

const privateRecord = { homeAddress: '12 Elm St, Columbus, OH 43215', payRate: 1650, payBasis: 'hour', medicalNotes: 'Bee sting allergy', immunizations: [{ name: 'Tdap', date: '2024-03-01' }], tbTestDate: '2026-01-10' };

describe('staff employment and private records', () => {
  beforeEach(() => resetDemoStore());

  it('saves hire and end dates, schedule, kinds of credential and the private record', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    const saved = await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({
      hiredOn: '2021-03-01', endedOn: '', employment: 'part_time',
      schedule: { mon: { start: '07:30', end: '15:30' }, wed: { start: '07:30', end: '15:30' } },
      credentials: [
        { kind: 'education', name: 'High school diploma', issued: '2015-06-01', expires: '2030-01-01' },
        { kind: 'training', name: 'Child abuse recognition', issued: '2026-01-05', expires: '' },
        { kind: 'credential', name: 'CPR & First Aid', issued: '2026-01-05', expires: '2028-01-05' },
      ],
      staffPrivate: privateRecord,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ hiredOn: '2021-03-01', employment: 'part_time', schedule: { mon: { start: '07:30', end: '15:30' } }, staffPrivate: privateRecord });
    expect(saved.body.endedOn).toBeUndefined();
    // A diploma never expires, whatever is sent.
    expect(saved.body.credentials[0]).toMatchObject({ kind: 'education', expires: '' });
    expect(saved.body.credentials[1]).toMatchObject({ kind: 'training', expires: '' });

    // Clearing fields: the private record is sent whole.
    const cleared = await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ employment: null, endedOn: '2027-01-15', staffPrivate: { homeAddress: '12 Elm St, Columbus, OH 43215', payBasis: 'hour' } });
    expect(cleared.body.employment).toBeUndefined();
    expect(cleared.body.endedOn).toBe('2027-01-15');
    expect(cleared.body.staffPrivate).toEqual({ homeAddress: '12 Elm St, Columbus, OH 43215' });

    expect((await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ schedule: { tue: { start: '15:00', end: '08:00' } } })).status).toBe(400);
    expect((await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ hiredOn: 'March' })).status).toBe(400);
  });

  it('takes the new fields when a team member is added', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    const added = await request(app).post('/api/staff').set(auth(admin)).send({ name: 'Dana Fox', email: 'dana@compass.demo', hiredOn: '2026-12-01', employment: 'full_time', staffPrivate: { payRate: 4200000, payBasis: 'year' } });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ hiredOn: '2026-12-01', employment: 'full_time', staffPrivate: { payRate: 4200000, payBasis: 'year' } });
  });

  it('shows home address, pay and health records to directors only', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    await request(app).patch('/api/staff/user-teacher').set(auth(admin)).send({ staffPrivate: privateRecord });
    await request(app).patch('/api/staff/user-teacher-2').set(auth(admin)).send({ staffPrivate: privateRecord });

    const directorView = await request(app).get('/api/dashboard').set(auth(admin));
    expect(directorView.body.staff.find((member: User) => member.id === 'user-teacher').staffPrivate).toEqual(privateRecord);

    // The staff member and their classroom colleague get no private record.
    const jordan = await login(app, 'teacher@compass.demo');
    expect(jordan.user.staffPrivate).toBeUndefined();
    const teacherView = await request(app).get('/api/dashboard').set(auth(jordan.token));
    expect(teacherView.body.staff.map((member: User) => member.id)).toEqual(expect.arrayContaining(['user-teacher', 'user-teacher-2']));
    expect(teacherView.body.staff.every((member: User) => member.staffPrivate === undefined)).toBe(true);
    expect((await request(app).get('/api/auth/me').set(auth(jordan.token))).body.user.staffPrivate).toBeUndefined();
    expect(JSON.stringify(teacherView.body)).not.toContain('Bee sting');

    const parent = await login(app, 'parent@compass.demo');
    const parentView = await request(app).get('/api/dashboard').set(auth(parent.token));
    expect(JSON.stringify(parentView.body)).not.toContain('12 Elm St');
    expect(JSON.stringify(parentView.body)).not.toContain('Bee sting');

    // Only directors can change staff records.
    expect((await request(app).patch('/api/staff/user-teacher').set(auth(jordan.token)).send({ staffPrivate: {} })).status).toBe(403);
  });
});

describe('family files: employer details and editing after enrollment', () => {
  beforeEach(() => resetDemoStore());

  it('keeps each guardian’s employer name and phone on a new application', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    const created = await request(app).post('/api/enrollments').set(auth(admin)).send({
      homeAddress: '1 Main St', requestedStart: '2027-01-04', notes: '',
      guardians: [{ name: 'Rae Lin', relationship: 'Mother', phone: '614-555-0400', email: 'rae@example.com', employer: 'Nationwide Children’s Hospital', employerPhone: '614-555-0500' }],
      children: [{ name: 'Kai Lin', birthday: '2023-05-05', classroomId: 'room-sunbeams' }],
    });
    expect(created.status).toBe(201);
    expect(created.body.guardians[0]).toMatchObject({ employer: 'Nationwide Children’s Hospital', employerPhone: '614-555-0500' });
  });

  it('edits an open file, children included', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    const edited = await request(app).patch('/api/enrollments/enrollment-2').set(auth(admin)).send({
      homeAddress: '99 Larkspur Ct, Gahanna, OH 43230',
      guardians: [{ name: 'Ana Cruz', relationship: 'Mother', phone: '(614) 555-0399', email: 'ana.cruz@example.com', employer: 'Easton', employerPhone: '614-555-0600' }],
      children: [{ name: 'Mateo Cruz', birthday: '2021-12-02', classroomId: 'room-sunbeams' }],
    });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ homeAddress: '99 Larkspur Ct, Gahanna, OH 43230', guardians: [{ phone: '(614) 555-0399', employer: 'Easton' }], children: [{ classroomId: 'room-sunbeams' }] });
    expect((await request(app).patch('/api/enrollments/enrollment-2').set(auth(admin)).send({ children: [{ name: 'X', birthday: '2022-01-01', classroomId: 'room-nowhere' }] })).status).toBe(404);
  });

  it('edits an enrolled family: guardians sync to the children, new emails get a parent login, children stay on the Children page', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ status: 'approved' });
    const enrolled = await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ status: 'enrolled' });
    expect(enrolled.body.childIds).toHaveLength(2);
    const guardians = enrolled.body.guardians as { name: string; email?: string; phone: string }[];

    const edited = await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({
      homeAddress: '2216 Juniper Ave, Columbus, OH 43209',
      guardians: [{ ...guardians[0], phone: '(614) 555-0999', employer: 'Riverside Methodist' }, guardians[1], { name: 'Ruth Bell', relationship: 'Grandmother', phone: '(614) 555-0777', email: 'ruth.bell@example.com' }],
    });
    expect(edited.status).toBe(200);
    for (const childId of enrolled.body.childIds as string[]) {
      const child = store().children.find(item => item.id === childId)!;
      expect(child.guardianPhone).toBe('(614) 555-0999');
      const ruth = store().users.find(user => user.email === 'ruth.bell@example.com')!;
      expect(child.guardianIds).toContain(ruth.id);
    }
    expect(store().users.filter(user => user.email === 'jamie.bell@example.com')).toHaveLength(1);

    expect((await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ children: [{ name: 'Harper Bell', birthday: '2023-04-11', classroomId: 'room-nest' }] })).status).toBe(409);
    expect((await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ guardians: [guardians[0]] })).status).toBe(409);
  });

  it('finds the children of a family enrolled before the link was kept', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ status: 'approved' });
    await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ status: 'enrolled' });
    const application = store().enrollments.find(item => item.id === 'enrollment-1')!;
    delete application.childIds;
    await request(app).patch('/api/enrollments/enrollment-1').set(auth(admin)).send({ guardians: application.guardians.map((guardian, index) => index === 0 ? { ...guardian, name: 'Jamie Bell-Ross' } : guardian) });
    expect(store().children.filter(child => child.lastName === 'Bell').every(child => child.guardianName === 'Jamie Bell-Ross')).toBe(true);
  });
});

describe('files on a child’s profile', () => {
  beforeEach(() => resetDemoStore());
  const upload = (app: ReturnType<typeof make>, token: string, body: Record<string, unknown>) =>
    request(app).post('/api/documents').set(auth(token)).send({ category: 'enrollment', contentType: 'text/plain', size: 5, dataUrl: text('hello'), ...body });

  it('keeps a directors-only file on the child, and shares a family file with that family and teacher only', async () => {
    const app = make();
    const { token: admin } = await login(app, 'admin@compass.demo');
    const birth = await upload(app, admin, { name: 'Mia birth certificate.pdf', audience: 'admins', childId: 'child-1' });
    expect(birth.status).toBe(201);
    expect(birth.body).toMatchObject({ audience: 'admins', childId: 'child-1' });
    const shots = await upload(app, admin, { name: 'Mia shot record.pdf', audience: 'family', childId: 'child-1' });

    const parent = await login(app, 'parent@compass.demo');
    const parentFiles = (await request(app).get('/api/dashboard').set(auth(parent.token))).body.documents.map((document: { id: string }) => document.id);
    expect(parentFiles).toContain(shots.body.id);
    expect(parentFiles).not.toContain(birth.body.id);
    expect((await request(app).get(`/api/documents/${birth.body.id}`).set(auth(parent.token))).status).toBe(404);

    const otherParent = await login(app, 'priya@compass.demo');
    expect((await request(app).get(`/api/documents/${shots.body.id}`).set(auth(otherParent.token))).status).toBe(404);

    const teacher = await login(app, 'teacher@compass.demo');
    const teacherFiles = (await request(app).get('/api/dashboard').set(auth(teacher.token))).body.documents.map((document: { id: string }) => document.id);
    expect(teacherFiles).toContain(shots.body.id);
    expect(teacherFiles).not.toContain(birth.body.id);

    // A teacher can't file a directors-only document on a child.
    const teacherUpload = await upload(app, teacher.token, { name: 'Note.txt', audience: 'admins', childId: 'child-1' });
    expect(teacherUpload.body.childId).toBeUndefined();
    expect((await upload(app, admin, { name: 'Nobody.txt', audience: 'admins', childId: 'child-nope' })).status).toBe(400);
  });
});
