import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app';
import { resetDemoStore } from './store';
import { createThinkificShop } from './thinkific';
import { PaymentError, type ChargeRequest, type ChargeResult, type PaymentService } from './square';

async function login(app: ReturnType<typeof createApp>['app'], email: string) {
  const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
  return response.body.token as string;
}


// Two pages of Thinkific Admin API products, including ones the shop must hide.
const thinkificPages = [
  { items: [
    { id: 101, name: 'Kindergarten Readiness', slug: 'k-ready', status: 'published', hidden: false, private: false, position: 2, productable_type: 'Course', description: '<p>Get your child <strong>ready</strong> &amp; confident.</p><script>alert(1)</script>', card_image_url: 'https://cdn.thinkific.test/k.png', product_prices: [{ id: 9001, is_primary: true, price: '49.0', currency: 'USD', price_type: 'single' }] },
    { id: 102, name: 'Draft Course', slug: 'draft', status: 'draft', position: 1, productable_type: 'Course', product_prices: [] },
    { id: 103, name: 'Hidden Course', slug: 'hidden', status: 'published', hidden: true, position: 1, productable_type: 'Course', product_prices: [] },
  ], meta: { pagination: { current_page: 1, next_page: 2 } } },
  { items: [
    { id: 104, name: 'Parenting Toolkit Bundle', slug: 'toolkit', status: 'published', hidden: false, private: false, position: 1, productable_type: 'Bundle', description: 'Three courses in one.', card_image_url: 'http://insecure.test/x.png', product_prices: [{ id: 9002, is_primary: true, price: '19.0', currency: 'USD', price_type: 'subscription' }] },
    { id: 105, name: 'Free Sleep Guide', slug: 'sleep', status: 'published', hidden: false, private: false, position: 3, productable_type: 'Course', product_prices: [{ id: 9003, is_primary: true, price: '0.0', price_type: 'free' }] },
    { id: 106, name: 'Private Coaching', slug: 'coach', status: 'published', hidden: false, private: true, position: 4, productable_type: 'Course', product_prices: [] },
  ], meta: { pagination: { current_page: 2, next_page: null } } },
];

function fakeThinkific(options: { fail?: boolean } = {}) {
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
    if (options.fail) return new Response('{}', { status: 503 });
    const page = Number(new URL(String(url)).searchParams.get('page'));
    return new Response(JSON.stringify(thinkificPages[page - 1] ?? { items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return fetchMock;
}

const shopEnv = { THINKIFIC_API_KEY: 'secret-key-123', THINKIFIC_SUBDOMAIN: 'brightpath' };

describe('Child Care Compass API', () => {
  beforeEach(() => resetDemoStore());

  it('logs each demo role into a distinct scoped session', async () => {
    const { app } = createApp();
    for (const [email, role] of [
      ['admin@compass.demo', 'admin'],
      ['teacher@compass.demo', 'teacher'],
      ['parent@compass.demo', 'parent'],
    ] as const) {
      const response = await request(app).post('/api/auth/login').send({ email, password: 'demo123' });
      expect(response.status).toBe(200);
      expect(response.body.user.role).toBe(role);
      expect(response.body.token).toEqual(expect.any(String));
    }
  });

  it('rejects invalid credentials', async () => {
    const { app } = createApp();
    const response = await request(app).post('/api/auth/login').send({ email: 'admin@compass.demo', password: 'wrong' });
    expect(response.status).toBe(401);
  });

  it('allows teachers to check in a classroom child and updates dashboard totals', async () => {
    const { app } = createApp();
    const token = await login(app, 'teacher@compass.demo');
    const response = await request(app)
      .patch('/api/attendance/child-4')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'present' });
    expect(response.status).toBe(200);
    expect(response.body.attendanceStatus).toBe('present');

    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.stats.present).toBeGreaterThan(0);
  });

  it('prevents parents from changing attendance', async () => {
    const { app } = createApp();
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app)
      .patch('/api/attendance/child-1')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'went_home' });
    expect(response.status).toBe(403);
  });

  it('creates activities and exposes them to the linked parent', async () => {
    const { app } = createApp();
    const teacherToken = await login(app, 'teacher@compass.demo');
    const parentToken = await login(app, 'parent@compass.demo');
    const created = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${teacherToken}`)
      .send({ childIds: ['child-1'], type: 'meal', title: 'Lunch', body: 'Ate every bite', value: 'All' });
    expect(created.status).toBe(201);
    const parentDashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${parentToken}`);
    expect(parentDashboard.body.activities.some((activity: { id: string }) => activity.id === created.body.id)).toBe(true);
  });

  it('keeps parent invoices scoped to their family', async () => {
    const { app } = createApp();
    const token = await login(app, 'parent@compass.demo');
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.invoices.length).toBeGreaterThan(0);
    expect(dashboard.body.invoices.every((invoice: { guardianId: string }) => invoice.guardianId === 'user-parent')).toBe(true);
  });

  it('delivers a parent message to classroom staff', async () => {
    const { app } = createApp();
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${token}`)
      .send({ childId: 'child-1', body: 'Grandma will pick up today.' });
    expect(response.status).toBe(201);
    expect(response.body.recipientIds).toContain('user-teacher');
  });

  it('prevents a parent from messaging about another family’s child', async () => {
    const { app } = createApp();
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${token}`)
      .send({ childId: 'child-2', body: 'Hello' });
    expect(response.status).toBe(404);
  });

  it('prevents a teacher from messaging about a child outside their classrooms', async () => {
    const { app } = createApp();
    const token = await login(app, 'teacher@compass.demo');
    const response = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${token}`)
      .send({ childId: 'child-9', body: 'Hello' });
    expect(response.status).toBe(404);
  });

  it('hides activities from parents whose children are not tagged', async () => {
    const { app } = createApp();
    const token = await login(app, 'priya@compass.demo');
    const response = await request(app)
      .patch('/api/activities/activity-2/like')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });

  it('lets admins add a child who then appears on the roster', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const created = await request(app)
      .post('/api/children')
      .set('Authorization', `Bearer ${token}`)
      .send({ firstName: 'Sunny', lastName: 'Rae', birthday: '2023-02-14', classroomId: 'room-sunbeams', guardianName: 'Jo Rae', guardianPhone: '(614) 555-0999' });
    expect(created.status).toBe(201);
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.children.some((child: { id: string }) => child.id === created.body.id)).toBe(true);
  });

  it('keeps siblings on one family file and enrolls them all together', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    // The Bell family application starts with two children; a third sibling
    // joins the same file instead of a new application.
    const appended = await request(app)
      .post('/api/enrollments/enrollment-1/children')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Henry Bell', birthday: '2022-06-15', classroomId: 'room-meadow' });
    expect(appended.status).toBe(201);
    expect(appended.body.children).toHaveLength(3);

    const before = (await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`)).body;
    const response = await request(app)
      .patch('/api/enrollments/enrollment-1')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'enrolled' });
    expect(response.status).toBe(200);
    const after = (await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`)).body;
    expect(after.children.length).toBe(before.children.length + 3);
    const bells = after.children.filter((child: { lastName: string }) => child.lastName === 'Bell');
    expect(bells).toHaveLength(3);
    expect(new Set(bells.map((child: { guardianName: string }) => child.guardianName))).toEqual(new Set(['Jamie Bell']));
    // Every guardian on the family file is authorized for pickup.
    expect(bells[0].authorizedPickup).toEqual(['Jamie Bell', 'Marcus Bell']);
    // Each enrolled sibling is billed their room's registration fee.
    const registrations = after.invoices.filter((invoice: { childId: string; description: string }) => bells.some((child: { id: string }) => child.id === invoice.childId) && invoice.description.startsWith('Registration fee'));
    expect(registrations).toHaveLength(3);
    // Closed applications no longer accept new children.
    const closed = await request(app)
      .post('/api/enrollments/enrollment-1/children')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Late Bell', birthday: '2024-01-01', classroomId: 'room-nest' });
    expect(closed.status).toBe(409);
  });

  it('records a manual payment against an invoice', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const response = await request(app)
      .post('/api/invoices/invoice-3/record-payment')
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'Check' });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('paid');
    expect(response.body.method).toBe('Check');
  });

  it('applies a state subsidy payment with a reference # and adjusts to the amount received', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const response = await request(app)
      .post('/api/invoices/invoice-7/record-payment')
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'State subsidy (Title 20)', reference: 'ODJFS-PMT-90417', amount: 9500 });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('paid');
    expect(response.body.method).toBe('State subsidy (Title 20)');
    expect(response.body.reference).toBe('ODJFS-PMT-90417');
    expect(response.body.amount).toBe(9500);
  });

  it('keeps guardians on the Enrollment Corner family file and appends new ones', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const created = await request(app)
      .post('/api/enrollments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        homeAddress: '12 Orchard Way, Columbus, OH 43214',
        guardians: [
          { name: 'Dana Reyes', relationship: 'Mother', phone: '(614) 555-0442', email: 'dana.reyes@example.com', workAddress: 'Nationwide Plaza, 1 W Nationwide Blvd' },
          { name: 'Luis Reyes', relationship: 'Father', phone: '(614) 555-0443' },
        ],
        children: [{ name: 'Iris Reyes', birthday: '2023-10-30', classroomId: 'room-sunbeams' }],
        requestedStart: '2026-09-01',
      });
    expect(created.status).toBe(201);
    expect(created.body.guardians).toHaveLength(2);
    expect(created.body.homeAddress).toBe('12 Orchard Way, Columbus, OH 43214');

    const appended = await request(app)
      .post(`/api/enrollments/${created.body.id}/guardians`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Rosa Reyes', relationship: 'Grandmother', phone: '(614) 555-0444' });
    expect(appended.status).toBe(201);
    expect(appended.body.guardians).toHaveLength(3);

    // A closed file accepts no new guardians.
    await request(app).patch('/api/enrollments/enrollment-1').set('Authorization', `Bearer ${token}`).send({ status: 'enrolled' });
    const closed = await request(app)
      .post('/api/enrollments/enrollment-1/guardians')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Late Guardian', relationship: 'Aunt', phone: '(614) 555-0000' });
    expect(closed.status).toBe(409);
  });

  it('lets teachers upload and download documents but keeps staff files from parents', async () => {
    const { app } = createApp();
    const teacherToken = await login(app, 'teacher@compass.demo');
    const parentToken = await login(app, 'parent@compass.demo');
    const uploaded = await request(app)
      .post('/api/documents')
      .set('Authorization', `Bearer ${teacherToken}`)
      .send({ name: 'Weekly plan.txt', category: 'curriculum', contentType: 'text/plain', size: 11, dataUrl: 'data:text/plain;base64,aGVsbG8gdGhlcmU=' });
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.dataUrl).toBeUndefined();

    const downloaded = await request(app).get(`/api/documents/${uploaded.body.id}`).set('Authorization', `Bearer ${teacherToken}`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body.dataUrl).toBe('data:text/plain;base64,aGVsbG8gdGhlcmU=');

    const hidden = await request(app).get(`/api/documents/${uploaded.body.id}`).set('Authorization', `Bearer ${parentToken}`);
    expect(hidden.status).toBe(404);
  });

  it('blocks teachers from deleting documents they did not upload', async () => {
    const { app } = createApp();
    const teacherToken = await login(app, 'teacher@compass.demo');
    const adminToken = await login(app, 'admin@compass.demo');
    const denied = await request(app).delete('/api/documents/document-1').set('Authorization', `Bearer ${teacherToken}`);
    expect(denied.status).toBe(403);
    const allowed = await request(app).delete('/api/documents/document-1').set('Authorization', `Bearer ${adminToken}`);
    expect(allowed.status).toBe(200);
  });

  it('upserts CACFP meal counts per date and meal', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const date = new Date().toISOString().slice(0, 10);
    const first = await request(app).post('/api/meals').set('Authorization', `Bearer ${token}`).send({ date, meal: 'snack', childCount: 12, adultCount: 3 });
    expect(first.status).toBe(201);
    const second = await request(app).post('/api/meals').set('Authorization', `Bearer ${token}`).send({ date, meal: 'snack', childCount: 14, adultCount: 3 });
    expect(second.status).toBe(200);
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    const snacks = dashboard.body.meals.filter((record: { date: string; meal: string }) => record.date === date && record.meal === 'snack');
    expect(snacks).toHaveLength(1);
    expect(snacks[0].childCount).toBe(14);
  });

  it('keeps the attendance log in step with live check-ins', async () => {
    const { app } = createApp();
    const token = await login(app, 'teacher@compass.demo');
    const date = new Date().toISOString().slice(0, 10);
    await request(app).patch('/api/attendance/child-4').set('Authorization', `Bearer ${token}`).send({ status: 'present' });
    let dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.attendanceLog.some((entry: { date: string; childId: string; status: string }) => entry.date === date && entry.childId === 'child-4' && entry.status === 'present')).toBe(true);
    await request(app).patch('/api/attendance/child-4').set('Authorization', `Bearer ${token}`).send({ status: 'expected' });
    dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.attendanceLog.some((entry: { date: string; childId: string }) => entry.date === date && entry.childId === 'child-4')).toBe(false);
  });

  it('lets admins update the center profile', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const response = await request(app).patch('/api/center').set('Authorization', `Bearer ${token}`).send({ phone: '(614) 555-0400', capacity: 52 });
    expect(response.status).toBe(200);
    expect(response.body.phone).toBe('(614) 555-0400');
    expect(response.body.capacity).toBe(52);
  });

  it('runs the licensing lifecycle: inspection, violation, corrective action, drill, checklist', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const inspection = await request(app).post('/api/inspections').set('Authorization', `Bearer ${token}`)
      .send({ date: '2026-08-01', type: 'follow_up', inspector: 'D. Okafor, ODJFS', status: 'scheduled', findings: 0, notes: 'Verify surfacing fix.' });
    expect(inspection.status).toBe(201);
    const violation = await request(app).post('/api/violations').set('Authorization', `Bearer ${token}`)
      .send({ code: '5101:2-12-07', description: 'Posted menu missing substitution note.', severity: 'low', citedOn: '2026-07-18', inspectionId: inspection.body.id });
    expect(violation.status).toBe(201);
    const action = await request(app).post('/api/corrective-actions').set('Authorization', `Bearer ${token}`)
      .send({ violationId: violation.body.id, description: 'Post substitution note with weekly menu.', assignedTo: 'Sofia Martinez', dueDate: '2026-07-25' });
    expect(action.status).toBe(201);
    const completed = await request(app).patch(`/api/corrective-actions/${action.body.id}`).set('Authorization', `Bearer ${token}`).send({ status: 'completed' });
    expect(completed.body.status).toBe('completed');
    expect(completed.body.completedOn).toBeTruthy();
    const drill = await request(app).post('/api/drills').set('Authorization', `Bearer ${token}`)
      .send({ type: 'fire', date: new Date().toISOString().slice(0, 10), timeOfDay: '10:05 AM', durationMinutes: 4, participants: 18 });
    expect(drill.status).toBe(201);
    expect(drill.body.conductedBy).toBe('Sarah Johnson');
    const check = await request(app).patch('/api/compliance-checks/check-4').set('Authorization', `Bearer ${token}`).send({ status: 'compliant' });
    expect(check.body.status).toBe('compliant');
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.inspections.some((item: { id: string }) => item.id === inspection.body.id)).toBe(true);
    expect(dashboard.body.drills[0].id).toBe(drill.body.id);
  });

  it('keeps licensing data away from teachers and parents', async () => {
    const { app } = createApp();
    const teacherToken = await login(app, 'teacher@compass.demo');
    const parentToken = await login(app, 'parent@compass.demo');
    for (const token of [teacherToken, parentToken]) {
      const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
      expect(dashboard.body.inspections).toEqual([]);
      expect(dashboard.body.violations).toEqual([]);
      expect(dashboard.body.complianceChecks).toEqual([]);
      const denied = await request(app).post('/api/drills').set('Authorization', `Bearer ${token}`)
        .send({ type: 'fire', date: '2026-07-18', timeOfDay: '10:05 AM', durationMinutes: 4, participants: 18 });
      expect(denied.status).toBe(403);
    }
  });

  it('manages classroom tuition rates and creates classrooms', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const updated = await request(app).patch('/api/classrooms/room-sunbeams').set('Authorization', `Bearer ${token}`)
      .send({ rates: { registrationFee: 16000, weeklyTuition: 32500, lateFee: 3000, miscFee: 2000 } });
    expect(updated.status).toBe(200);
    expect(updated.body.rates.weeklyTuition).toBe(32500);
    const created = await request(app).post('/api/classrooms').set('Authorization', `Bearer ${token}`)
      .send({ name: 'Rainbow Room', ageRange: '4–5 years', capacity: 16, ratioLimit: 12, rates: { registrationFee: 15000, weeklyTuition: 26000, lateFee: 2500, miscFee: 1500 } });
    expect(created.status).toBe(201);
    expect(created.body.color).toMatch(/^#/);
    const teacherToken = await login(app, 'teacher@compass.demo');
    const denied = await request(app).patch('/api/classrooms/room-sunbeams').set('Authorization', `Bearer ${teacherToken}`).send({ rates: { registrationFee: 0, weeklyTuition: 0, lateFee: 0, miscFee: 0 } });
    expect(denied.status).toBe(403);
  });

  it('generates recurring weekly tuition invoices idempotently, splitting subsidy families into state + co-pay', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const before = (await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`)).body.invoices.length;
    const first = await request(app).post('/api/billing/run-weekly').set('Authorization', `Bearer ${token}`).send({});
    expect(first.status).toBe(200);
    // 16 private-pay children + 2 invoices for Zoe (Title 20 rate + co-pay) + 1 for Ezra (co-pay is $0).
    expect(first.body.created).toBe(19);
    const second = await request(app).post('/api/billing/run-weekly').set('Authorization', `Bearer ${token}`).send({});
    expect(second.body.created).toBe(0);
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.invoices.length).toBe(before + 19);
    const weekly = dashboard.body.invoices.find((invoice: { childId: string; description: string }) => invoice.childId === 'child-1' && invoice.description.startsWith('Weekly tuition'));
    expect(weekly.amount).toBe(31000);
    expect(weekly.description).toContain('Sunbeam Studio');
    // Zoe Davis is on Title 20: the state's invoice carries her subsidy rate and
    // the family's co-pay bills separately, replacing the classroom rate.
    const zoeInvoices = dashboard.body.invoices.filter((invoice: { childId: string; description: string }) => invoice.childId === 'child-6' && invoice.description.includes('week of'));
    expect(zoeInvoices).toHaveLength(2);
    expect(zoeInvoices.find((invoice: { description: string }) => invoice.description.includes('(Title 20)')).amount).toBe(26800);
    expect(zoeInvoices.find((invoice: { description: string }) => invoice.description.startsWith('Weekly co-pay')).amount).toBe(2500);
    const ezra = dashboard.body.invoices.filter((invoice: { childId: string; description: string }) => invoice.childId === 'child-10' && invoice.description.includes('week of'));
    expect(ezra).toHaveLength(1);
    expect(ezra[0].amount).toBe(24100);
  });

  it('stores a Title 20 subsidy on a child and clearing it restores the classroom rate', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const updated = await request(app)
      .patch('/api/children/child-3')
      .set('Authorization', `Bearer ${token}`)
      .send({ subsidy: { program: 'Title 20', caseNumber: 'ODJFS-2041-777', weeklyRate: 25000, weeklyCopay: 3000 } });
    expect(updated.status).toBe(200);
    expect(updated.body.subsidy.weeklyRate).toBe(25000);
    await request(app).post('/api/billing/run-weekly').set('Authorization', `Bearer ${token}`).send({});
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    const weekly = dashboard.body.invoices.filter((invoice: { childId: string; description: string }) => invoice.childId === 'child-3' && invoice.description.includes('week of'));
    expect(weekly.map((invoice: { amount: number }) => invoice.amount).sort()).toEqual([25000, 3000].sort());
    const cleared = await request(app)
      .patch('/api/children/child-3')
      .set('Authorization', `Bearer ${token}`)
      .send({ subsidy: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.subsidy).toBeUndefined();
  });

  it('runs weekly billing lazily when auto-billing is on and bills registration on enrollment', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    await request(app).patch('/api/center').set('Authorization', `Bearer ${token}`).send({ autoWeeklyBilling: true });
    const parentToken = await login(app, 'parent@compass.demo');
    const parentDashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${parentToken}`);
    expect(parentDashboard.body.invoices.some((invoice: { description: string }) => invoice.description.startsWith('Weekly tuition — Sunbeam Studio'))).toBe(true);
    const child = await request(app).post('/api/children').set('Authorization', `Bearer ${token}`)
      .send({ firstName: 'Reg', lastName: 'Fee', birthday: '2023-05-05', classroomId: 'room-nest' });
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    const registration = dashboard.body.invoices.find((invoice: { childId: string; description: string }) => invoice.childId === child.body.id && invoice.description.startsWith('Registration fee'));
    expect(registration.amount).toBe(17500);
  });

  it('runs the staff time clock: clock in, block double punch, clock out, scoped visibility', async () => {
    const { app } = createApp();
    const teacherToken = await login(app, 'sofia@compass.demo');
    const clockIn = await request(app).post('/api/time-clock/clock-in').set('Authorization', `Bearer ${teacherToken}`).send({});
    expect(clockIn.status).toBe(201);
    expect(clockIn.body.clockOut).toBeUndefined();
    const double = await request(app).post('/api/time-clock/clock-in').set('Authorization', `Bearer ${teacherToken}`).send({});
    expect(double.status).toBe(409);
    const clockOut = await request(app).post('/api/time-clock/clock-out').set('Authorization', `Bearer ${teacherToken}`).send({});
    expect(clockOut.status).toBe(200);
    expect(clockOut.body.clockOut).toBeTruthy();
    const teacherDashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${teacherToken}`);
    expect(teacherDashboard.body.timeEntries.every((entry: { userId: string }) => entry.userId === 'user-teacher-2')).toBe(true);
    const adminToken = await login(app, 'admin@compass.demo');
    const adminDashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${adminToken}`);
    expect(new Set(adminDashboard.body.timeEntries.map((entry: { userId: string }) => entry.userId)).size).toBeGreaterThan(1);
    const parentToken = await login(app, 'parent@compass.demo');
    const parentDashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${parentToken}`);
    expect(parentDashboard.body.timeEntries).toEqual([]);
    const parentDenied = await request(app).post('/api/time-clock/clock-in').set('Authorization', `Bearer ${parentToken}`).send({});
    expect(parentDenied.status).toBe(403);
  });

  it('lets admins add and remove manual time entries', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const created = await request(app).post('/api/time-clock/entries').set('Authorization', `Bearer ${token}`)
      .send({ userId: 'user-teacher-3', clockIn: '2026-07-15T08:00:00.000Z', clockOut: '2026-07-15T12:30:00.000Z' });
    expect(created.status).toBe(201);
    expect(created.body.date).toBe('2026-07-15');
    const invalid = await request(app).post('/api/time-clock/entries').set('Authorization', `Bearer ${token}`)
      .send({ userId: 'user-teacher-3', clockIn: '2026-07-15T12:00:00.000Z', clockOut: '2026-07-15T08:00:00.000Z' });
    expect(invalid.status).toBe(400);
    const removed = await request(app).delete(`/api/time-clock/entries/${created.body.id}`).set('Authorization', `Bearer ${token}`);
    expect(removed.status).toBe(200);
  });

  it('reports the shop as not configured until Thinkific credentials are set', async () => {
    const fetchMock = fakeThinkific();
    const { app } = createApp(undefined, createThinkificShop({}, fetchMock));
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app).get('/api/shop').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'not_configured', products: [] });
    expect(fetchMock).not.toHaveBeenCalled();
    const anonymous = await request(app).get('/api/shop');
    expect(anonymous.status).toBe(401);
  });

  it('serves the published Thinkific catalog with checkout links and keeps the key server-side', async () => {
    const fetchMock = fakeThinkific();
    const { app } = createApp(undefined, createThinkificShop(shopEnv, fetchMock));
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app).get('/api/shop').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('live');
    expect(response.body.storeUrl).toBe('https://brightpath.thinkific.com');
    // Draft, hidden, and private products are filtered out; order follows Thinkific's position.
    expect(response.body.products.map((product: { name: string }) => product.name)).toEqual(['Parenting Toolkit Bundle', 'Kindergarten Readiness', 'Free Sleep Guide']);
    const [bundle, course, free] = response.body.products;
    expect(course).toMatchObject({ kind: 'course', priceLabel: '$49.00', productUrl: 'https://brightpath.thinkific.com/courses/k-ready', checkoutUrl: 'https://brightpath.thinkific.com/enroll/101?price_id=9001', imageUrl: 'https://cdn.thinkific.test/k.png' });
    expect(course.description).toBe('Get your child ready & confident.');
    expect(bundle).toMatchObject({ kind: 'bundle', priceLabel: '$19.00 subscription', productUrl: 'https://brightpath.thinkific.com/bundles/toolkit' });
    expect(bundle.imageUrl).toBeUndefined();
    expect(free.priceLabel).toBe('Free');
    // Both pages were requested with the Thinkific auth headers.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers['X-Auth-API-Key']).toBe('secret-key-123');
    expect(headers['X-Auth-Subdomain']).toBe('brightpath');
    expect(JSON.stringify(response.body)).not.toContain('secret-key-123');
  });

  it('caches the catalog, lets only admins force a refresh, and uses a custom store domain', async () => {
    const fetchMock = fakeThinkific();
    const { app } = createApp(undefined, createThinkificShop({ ...shopEnv, THINKIFIC_STORE_URL: 'https://learn.brightpath.com/' }, fetchMock));
    const teacher = await login(app, 'teacher@compass.demo');
    const admin = await login(app, 'admin@compass.demo');
    const first = await request(app).get('/api/shop').set('Authorization', `Bearer ${teacher}`);
    expect(first.body.products[0].checkoutUrl.startsWith('https://learn.brightpath.com/enroll/')).toBe(true);
    await request(app).get('/api/shop?refresh=1').set('Authorization', `Bearer ${teacher}`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await request(app).get('/api/shop?refresh=1').set('Authorization', `Bearer ${admin}`);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('keeps the last good catalog when Thinkific is unreachable', async () => {
    let failing = false;
    const healthy = fakeThinkific();
    const down = fakeThinkific({ fail: true });
    const fetchMock = vi.fn((url: string | URL | Request) => failing ? down(url) : healthy(url));
    const { app } = createApp(undefined, createThinkificShop(shopEnv, fetchMock as unknown as typeof fetch));
    const admin = await login(app, 'admin@compass.demo');
    await request(app).get('/api/shop').set('Authorization', `Bearer ${admin}`);
    failing = true;
    const response = await request(app).get('/api/shop?refresh=1').set('Authorization', `Bearer ${admin}`);
    expect(response.body.status).toBe('unavailable');
    expect(response.body.products).toHaveLength(3);
  });

  it('strips document bytes from the dashboard payload', async () => {
    const { app } = createApp();
    const token = await login(app, 'admin@compass.demo');
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.documents.length).toBeGreaterThan(0);
    expect(dashboard.body.documents.every((document: Record<string, unknown>) => document.dataUrl === undefined)).toBe(true);
  });
});

describe('Invoice card payments', () => {
  beforeEach(() => resetDemoStore());

  const info = { provider: 'square' as const, environment: 'sandbox' as const, applicationId: 'sandbox-sq0idb-app', locationId: 'LOC123', currency: 'USD' };
  const card = { sourceId: 'cnon:card-nonce-ok', idempotencyKey: 'pay-key-0001' };

  function fakePayments(chargeImpl?: (request: ChargeRequest) => Promise<ChargeResult>) {
    const charge = vi.fn(chargeImpl ?? (async () => ({ paymentId: 'SQPAY-1', status: 'COMPLETED', receiptUrl: 'https://squareup.com/receipt/preview/SQPAY-1', cardBrand: 'VISA', last4: '1111' })));
    return { info, charge } satisfies PaymentService;
  }

  it('refuses to mark an invoice paid when card payments are not set up', async () => {
    const { app } = createApp(undefined, undefined, { payments: undefined });
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${token}`).send(card);
    expect(response.status).toBe(503);
    expect(response.body.error).toBe('payments_unavailable');
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.payments).toBeUndefined();
    expect(dashboard.body.invoices.find((item: { id: string }) => item.id === 'invoice-1').status).toBe('due');
  });

  it('charges the invoice amount through Square and records the card', async () => {
    const payments = fakePayments();
    const { app } = createApp(undefined, undefined, { payments });
    const token = await login(app, 'parent@compass.demo');
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.payments).toEqual(info);
    const response = await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${token}`).send({ ...card, amount: 1 });
    expect(response.status).toBe(200);
    expect(payments.charge).toHaveBeenCalledWith(expect.objectContaining({ sourceId: card.sourceId, idempotencyKey: card.idempotencyKey, amountCents: 124000, referenceId: 'invoice-1' }));
    expect(response.body).toMatchObject({ status: 'paid', method: 'Visa •••• 1111 (Square)', reference: 'SQPAY-1', receiptUrl: 'https://squareup.com/receipt/preview/SQPAY-1' });
  });

  it('keeps the invoice due when the card is declined', async () => {
    const { app } = createApp(undefined, undefined, { payments: fakePayments(async () => { throw new PaymentError('Your card was declined.', 'CARD_DECLINED', 402); }) });
    const token = await login(app, 'parent@compass.demo');
    const response = await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${token}`).send(card);
    expect(response.status).toBe(402);
    expect(response.body).toMatchObject({ error: 'payment_failed', code: 'CARD_DECLINED', message: 'Your card was declined.' });
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(dashboard.body.invoices.find((item: { id: string }) => item.id === 'invoice-1').status).toBe('due');
  });

  it('never charges twice, another family, or without a card token', async () => {
    const payments = fakePayments();
    const { app } = createApp(undefined, undefined, { payments });
    const token = await login(app, 'parent@compass.demo');
    expect((await request(app).post('/api/invoices/invoice-2/pay').set('Authorization', `Bearer ${token}`).send(card)).status).toBe(409);
    expect((await request(app).post('/api/invoices/invoice-3/pay').set('Authorization', `Bearer ${token}`).send(card)).status).toBe(404);
    expect((await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${token}`).send({})).status).toBe(400);
    const teacher = await login(app, 'teacher@compass.demo');
    expect((await request(app).post('/api/invoices/invoice-1/pay').set('Authorization', `Bearer ${teacher}`).send(card)).status).toBe(403);
    expect(payments.charge).not.toHaveBeenCalled();
  });

  it('blocks a second tap while the first charge is still going through', async () => {
    let finish!: () => void;
    const payments = fakePayments(() => new Promise(resolve => { finish = () => resolve({ paymentId: 'SQPAY-2', status: 'COMPLETED' }); }));
    const { app } = createApp(undefined, undefined, { payments });
    const token = await login(app, 'parent@compass.demo');
    const first = request(app).post('/api/invoices/invoice-5/pay').set('Authorization', `Bearer ${token}`).send(card).then(response => response);
    await vi.waitFor(() => expect(payments.charge).toHaveBeenCalledTimes(1));
    const second = await request(app).post('/api/invoices/invoice-5/pay').set('Authorization', `Bearer ${token}`).send({ ...card, idempotencyKey: 'pay-key-0002' });
    expect(second.status).toBe(409);
    finish();
    expect((await first).status).toBe(200);
  });
});
