import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import type { EmailChangeResult, ActivityRecord, AttendanceStatus, CenterEvent, Child, Classroom, Complaint, ComplianceCheck, CorrectiveAction, Curriculum, EmergencyDrill, EnrollmentApplication, Inspection, Invoice, MealRecord, Message, TimeEntry, User, Violation } from '@compass/shared';
import { buildAdvancedReport, cacfpSettingsOf, isAdvancedReport, publicCacfpSettings, STANDARD_CHECKLISTS, subscriptionLock, weekMondayOf, withoutPrivate, type TrainingView } from '@compass/shared';
import { currentAccess, requireFeature, supportContact } from './planAccess';
import { allow, authenticate, bearerToken, centerScope, roleFromToken, type AuthRequest } from './auth';
import { store, today } from './store';
import { createThinkificShop, type ShopService } from './thinkific';
import { createMemoryCenters, createSupabasePersistence, type CenterData } from './persistence';
import { createSupabaseIdentity, type Identity } from './identity';
import { canSee, createFileStorage, fileMeta, fileStorageInfo, registerFileRoutes, storageErrors, type FileStorage } from './files';
import { createPaymentsFromEnv, describeCard, PaymentError, TOKEN_REJECTED, type PaymentService } from './square';
import { centerPayments, connectedPaymentsInfo, createSquareConnectFromEnv, markNeedsReconnect, registerSquareConnectPublicRoutes, registerSquareConnectRoutes, type SquareConnectService } from './squareConnect';
import { cardRouting, createStripeConnectFromEnv, registerStripeConnectRoutes, registerStripePublicRoutes, stripePaymentsInfo, type StripeConnectService } from './stripeConnect';
import { createAlertsFromEnv, type AdminAlerts } from './alerts';
import { createSubscriptionsFromEnv, lockedCenterGuard, overChildLimit, planOffers, registerSignupRoutes, registerSquareRoutes, registerSubscriptionRoutes, type SubscriptionService } from './subscriptionRoutes';
import { activityMeta, receivePhoto, registerMomentRoutes } from './moments';
import { registerCacfpRoutes } from './cacfp';
import { asyncRoute, changeLoginEmail, emailTaken, identityErrors, initials, inviteUser, linkGuardian, registerAccountRoutes, tryInvite, uid, type AccountContext, type InviteOutcome } from './accounts';

/** Sends a live update to everyone signed in to one center. */
type Broadcast = (event: string, payload: unknown, centerId: string) => void;
const attendanceSchema = z.object({ status: z.enum(['expected', 'present', 'went_home']), signature: z.string().optional() });
const activitySchema = z.object({ childIds: z.array(z.string()).min(1), type: z.enum(['moment', 'meal', 'nap', 'learning', 'note', 'incident']), title: z.string().min(1).max(80), body: z.string().min(1).max(600), value: z.string().max(80).optional(),
  // A moment's real photo: a ticket from POST /api/activities/photos/uploads, or (before file storage) the photo inline.
  photoTicket: z.string().max(4000).optional(), photoDataUrl: z.string().max(2_100_000).optional() });
const messageSchema = z.object({ childId: z.string(), body: z.string().min(1).max(1000) });
const immunizationSchema = z.object({ name: z.string().min(1).max(60), date: z.string(), status: z.enum(['complete', 'due', 'overdue']) });
const medicalSchema = z.object({
  physician: z.string().max(80), physicianPhone: z.string().max(30), conditions: z.string().max(400), medications: z.string().max(400), lastPhysical: z.string().max(20),
  immunizations: z.array(immunizationSchema).max(30), emergencyContacts: z.array(z.object({ name: z.string().min(1).max(80), relation: z.string().max(40), phone: z.string().max(30) })).max(10),
});
const childCreateSchema = z.object({
  firstName: z.string().min(1).max(40), lastName: z.string().min(1).max(40), birthday: z.string().min(4).max(20), classroomId: z.string(),
  guardianName: z.string().max(80).optional(), guardianPhone: z.string().max(30).optional(), allergies: z.array(z.string().max(40)).max(12).optional(),
  // With an email, the guardian gets a parent account and an invite to sign in.
  guardianEmail: z.string().trim().email().max(120).optional().or(z.literal('').transform(() => undefined)),
  notes: z.string().max(400).optional(), authorizedPickup: z.array(z.string().max(80)).max(8).optional(),
});
// A new sign-in email for a staff member or a family's guardian.
const emailChangeSchema = z.object({ email: z.string().trim().email('Enter a full email address, like name@example.com.').max(120) });
const guardianInviteSchema = z.object({ name: z.string().trim().min(1).max(80), email: z.string().trim().email().max(120) });
const subsidySchema = z.object({ program: z.string().min(1).max(60), caseNumber: z.string().max(40), weeklyRate: z.number().int().min(0).max(10_000_000), weeklyCopay: z.number().int().min(0).max(10_000_000) });
const childUpdateSchema = z.object({
  firstName: z.string().min(1).max(40).optional(), lastName: z.string().min(1).max(40).optional(), classroomId: z.string().optional(),
  guardianName: z.string().max(80).optional(), guardianPhone: z.string().max(30).optional(), allergies: z.array(z.string().max(40)).max(12).optional(),
  notes: z.string().max(400).optional(), authorizedPickup: z.array(z.string().max(80)).max(8).optional(), medical: medicalSchema.optional(),
  // null clears the subsidy and returns the child to the classroom rate.
  subsidy: subsidySchema.nullable().optional(),
});
const enrollmentChildSchema = z.object({ name: z.string().min(1).max(80), birthday: z.string().min(4).max(20), classroomId: z.string() });
const enrollmentGuardianSchema = z.object({ name: z.string().trim().min(1).max(80), relationship: z.string().trim().min(1).max(40), phone: z.string().max(30), email: z.string().trim().max(120).optional(), employer: z.string().trim().max(120).optional(), employerPhone: z.string().trim().max(30).optional(), workAddress: z.string().trim().max(160).optional() });
const enrollmentCreateSchema = z.object({
  homeAddress: z.string().max(160), guardians: z.array(enrollmentGuardianSchema).min(1).max(4),
  children: z.array(enrollmentChildSchema).min(1).max(8), requestedStart: z.string().max(20), notes: z.string().max(400).optional(),
});
const enrollmentUpdateSchema = z.object({
  status: z.enum(['inquiry', 'toured', 'waitlist', 'approved', 'enrolled', 'declined']).optional(), notes: z.string().max(400).optional(),
  // Editing the family file, before or after enrollment.
  homeAddress: z.string().max(160).optional(), requestedStart: z.string().max(20).optional(),
  guardians: z.array(enrollmentGuardianSchema).min(1).max(4).optional(), children: z.array(enrollmentChildSchema).min(1).max(8).optional(),
});
const credentialSchema = z.object({ name: z.string().trim().min(1).max(80), issued: z.string().max(20), expires: z.string().max(20), kind: z.enum(['education', 'credential', 'training']).optional() })
  // A diploma or degree never expires.
  .transform(credential => credential.kind === 'education' ? { ...credential, expires: '' } : credential);
const dateOrBlank = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-08-15.'), z.literal('')]);
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 07:30.');
const shiftSchema = z.object({ start: clockTime, end: clockTime }).refine(shift => shift.end > shift.start, 'A shift has to end after it starts.');
const scheduleSchema = z.object({ mon: shiftSchema, tue: shiftSchema, wed: shiftSchema, thu: shiftSchema, fri: shiftSchema, sat: shiftSchema, sun: shiftSchema }).partial();
const staffPrivateSchema = z.object({
  homeAddress: z.string().trim().max(200).optional(),
  payRate: z.number().int().min(0).max(100_000_000).optional(), payBasis: z.enum(['hour', 'year']).optional(),
  medicalNotes: z.string().trim().max(1000).optional(),
  immunizations: z.array(z.object({ name: z.string().trim().min(1).max(80), date: dateOrBlank })).max(20).optional(),
  tbTestDate: dateOrBlank.optional(),
});
const staffDetailsSchema = z.object({
  title: z.string().max(60).optional(), phone: z.string().max(30).optional(), classroomIds: z.array(z.string()).max(6).optional(), credentials: z.array(credentialSchema).max(30).optional(),
  hiredOn: dateOrBlank.optional(), endedOn: dateOrBlank.optional(), employment: z.enum(['full_time', 'part_time']).nullable().optional(),
  schedule: scheduleSchema.optional(), staffPrivate: staffPrivateSchema.optional(),
});
const staffCreateSchema = staffDetailsSchema.extend({ name: z.string().trim().min(1).max(80), email: z.string().trim().email() });
const staffUpdateSchema = staffDetailsSchema.extend({ name: z.string().trim().min(1).max(80).optional() });
const mealSchema = z.object({ date: z.string().min(8).max(10), meal: z.enum(['breakfast', 'lunch', 'snack']), childCount: z.number().int().min(0).max(500), adultCount: z.number().int().min(0).max(100) });
const eventSchema = z.object({ title: z.string().min(1).max(120), date: z.string().min(8).max(10), time: z.string().max(40).optional(), detail: z.string().max(300).optional(), attendees: z.number().int().min(0).max(1000).optional() });
// dataUrl length cap keeps uploads under Vercel's serverless body limit (~4.5 MB).
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-08-15.');
const centerSchema = z.object({ name: z.string().min(1).max(100).optional(), address: z.string().max(160).optional(), phone: z.string().max(30).optional(), license: z.string().max(40).optional(), capacity: z.number().int().min(1).max(500).optional(), autoWeeklyBilling: z.boolean().optional(), cacfpRenewalDate: z.union([isoDate, z.literal('')]).optional() });
// Lesson plans: one classroom's plan for a day or week, written by its director.
const lessonPlanSchema = z.object({
  classroomId: z.string().min(1).max(80), date: isoDate,
  theme: z.string().trim().min(1, 'Give the plan a theme.').max(100), goal: z.string().trim().max(400),
  materials: z.array(z.string().trim().min(1).max(80)).max(30),
  schedule: z.array(z.object({ time: z.string().trim().min(1).max(20), title: z.string().trim().min(1).max(80), detail: z.string().trim().max(400) })).max(24),
});
const lessonPlanUpdateSchema = lessonPlanSchema.partial();
const ratesSchema = z.object({ registrationFee: z.number().int().min(0).max(10_000_000), weeklyTuition: z.number().int().min(0).max(10_000_000), lateFee: z.number().int().min(0).max(10_000_000), miscFee: z.number().int().min(0).max(10_000_000) });
const classroomCreateSchema = z.object({ name: z.string().min(1).max(60), ageRange: z.string().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), capacity: z.number().int().min(1).max(100), ratioLimit: z.number().int().min(1).max(30), rates: ratesSchema });
const classroomUpdateSchema = z.object({ name: z.string().min(1).max(60).optional(), ageRange: z.string().min(1).max(40).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), capacity: z.number().int().min(1).max(100).optional(), ratioLimit: z.number().int().min(1).max(30).optional(), rates: ratesSchema.optional() });
const paySchema = z.object({ sourceId: z.string().min(1).max(512), idempotencyKey: z.string().min(8).max(45), verificationToken: z.string().max(2048).optional() });
const invoiceCreateSchema = z.object({ childId: z.string(), amount: z.number().int().min(1).max(10_000_000), dueDate: z.string().min(8).max(10), description: z.string().min(1).max(120) });
const timeEntrySchema = z.object({ userId: z.string(), clockIn: z.string().datetime({ offset: true }), clockOut: z.string().datetime({ offset: true }) }).refine(body => new Date(body.clockOut).getTime() > new Date(body.clockIn).getTime(), { message: 'Clock-out must be after clock-in.' });
// Optional amount adjusts the invoice to what was actually received (state
// subsidy checks rarely match to the cent); reference stores the payment # / ID.
const recordPaymentSchema = z.object({ method: z.string().min(1).max(60), reference: z.string().max(60).optional(), amount: z.number().int().min(1).max(10_000_000).optional() });
const inspectionCreateSchema = z.object({ date: z.string().min(8).max(10), type: z.enum(['annual', 'renewal', 'monitoring', 'follow_up', 'complaint']), inspector: z.string().min(1).max(80), status: z.enum(['scheduled', 'passed', 'findings', 'failed']), findings: z.number().int().min(0).max(200), notes: z.string().max(500) });
const inspectionUpdateSchema = inspectionCreateSchema.partial();
const complaintCreateSchema = z.object({ receivedOn: z.string().min(8).max(10), source: z.enum(['parent', 'staff', 'anonymous', 'state']), summary: z.string().min(1).max(500) });
const complaintUpdateSchema = z.object({ status: z.enum(['open', 'investigating', 'resolved', 'unfounded']).optional(), resolution: z.string().max(500).optional() });
const violationCreateSchema = z.object({ code: z.string().min(1).max(40), description: z.string().min(1).max(400), severity: z.enum(['low', 'moderate', 'serious']), citedOn: z.string().min(8).max(10), inspectionId: z.string().optional() });
const violationUpdateSchema = z.object({ status: z.enum(['open', 'corrected', 'verified']) });
const actionCreateSchema = z.object({ violationId: z.string().optional(), description: z.string().min(1).max(400), assignedTo: z.string().min(1).max(80), dueDate: z.string().min(8).max(10) });
const actionUpdateSchema = z.object({ status: z.enum(['open', 'in_progress', 'completed', 'verified']) });
const drillCreateSchema = z.object({ type: z.enum(['fire', 'tornado', 'lockdown', 'evacuation']), date: z.string().min(8).max(10), timeOfDay: z.string().min(1).max(20), durationMinutes: z.number().int().min(1).max(240), participants: z.number().int().min(0).max(500), notes: z.string().max(300).optional() });
const complianceCheckUpdateSchema = z.object({ status: z.enum(['compliant', 'action_needed', 'pending']) });
const checklistCategorySchema = z.enum(['monitoring', 'health_safety']);
const complianceCheckCreateSchema = z.object({ category: checklistCategorySchema, item: z.string().trim().min(1).max(160) });
const standardChecklistSchema = z.object({ category: checklistCategorySchema });
// A child is "in someone's care" when the admin runs the center, the teacher
// covers the child's classroom, or the parent is one of the child's guardians.
function inCareOf(user: NonNullable<AuthRequest['user']>, child: { classroomId: string; guardianIds: string[] }): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'teacher') return user.classroomIds.includes(child.classroomId);
  return child.guardianIds.includes(user.id);
}

// Keeps today's row in the attendance history in step with the live check-in board.
function syncTodayAttendanceLog(child: Child) {
  const log = store().attendanceLog;
  const index = log.findIndex(entry => entry.date === today() && entry.childId === child.id);
  if (child.attendanceStatus === 'expected') {
    if (index >= 0) log.splice(index, 1);
    return;
  }
  const entry = { id: `attendance-${today()}-${child.id}`, centerId: child.centerId, childId: child.id, date: today(), status: 'present' as const, checkedInAt: child.checkedInAt, checkedOutAt: child.checkedOutAt };
  if (index >= 0) log[index] = entry; else log.push(entry);
}

// Generates this week's tuition invoices for every enrolled child. Subsidized
// families (Title 20) split into the state's weekly rate plus the family
// co-pay; everyone else is billed their classroom's weekly rate. Idempotent:
// charges already invoiced for the week are skipped, so it can run on demand
// or lazily on every dashboard load.
function runWeeklyBilling(centerId: string): { week: string; created: Invoice[] } {
  const data = store();
  const week = weekMondayOf();
  const weekLabel = new Date(`${week}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const dueDate = new Date(`${week}T12:00:00`);
  dueDate.setDate(dueDate.getDate() + 4);
  const created: Invoice[] = [];
  for (const child of data.children.filter(item => item.centerId === centerId)) {
    const room = data.classrooms.find(item => item.id === child.classroomId);
    if (!room) continue;
    const charges = child.subsidy
      ? [
          { amount: child.subsidy.weeklyRate, description: `Weekly tuition (${child.subsidy.program}) — ${room.name} (week of ${weekLabel})` },
          { amount: child.subsidy.weeklyCopay, description: `Weekly co-pay — ${room.name} (week of ${weekLabel})` },
        ]
      : [{ amount: room.rates.weeklyTuition, description: `Weekly tuition — ${room.name} (week of ${weekLabel})` }];
    for (const charge of charges) {
      if (charge.amount <= 0 || data.invoices.some(invoice => invoice.childId === child.id && invoice.description === charge.description)) continue;
      const invoice: Invoice = { id: uid('invoice'), centerId, guardianId: child.guardianIds[0] ?? '', childId: child.id, amount: charge.amount, dueDate: dueDate.toISOString().slice(0, 10), status: 'due', description: charge.description };
      data.invoices.push(invoice);
      created.push(invoice);
    }
  }
  return { week, created };
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, res: express.Response): T | undefined {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_request', message: 'Please check the highlighted information.', details: parsed.error.flatten() });
    return undefined;
  }
  return parsed.data;
}

function scopedDashboard(user: NonNullable<AuthRequest['user']>, files: FileStorage | undefined, payments?: PaymentService, plansAvailable = false, connect?: SquareConnectService, stripe?: StripeConnectService) {
  const data = store();
  const childIds = user.role === 'parent' ? user.childIds : [];
  const classrooms = user.role === 'teacher' ? data.classrooms.filter(room => user.classroomIds.includes(room.id)) : user.role === 'parent' ? data.classrooms.filter(room => data.children.some(child => childIds.includes(child.id) && child.classroomId === room.id)) : data.classrooms;
  const roomIds = classrooms.map(room => room.id);
  const children = user.role === 'parent' ? data.children.filter(child => childIds.includes(child.id)) : user.role === 'teacher' ? data.children.filter(child => roomIds.includes(child.classroomId)) : data.children;
  const visibleChildIds = children.map(child => child.id);
  // A moment goes only to people who can see a tagged child, and never with its photo's bytes or storage path.
  const activities = data.activities.filter(activity => activity.childIds.some(id => visibleChildIds.includes(id))).map(activityMeta);
  const messages = data.messages.filter(message => user.role === 'admin' || message.senderId === user.id || message.recipientIds.includes(user.id) || visibleChildIds.includes(message.childId));
  const invoices = user.role === 'admin' ? data.invoices : user.role === 'parent' ? data.invoices.filter(invoice => invoice.guardianId === user.id) : [];
  const curriculum = user.role === 'parent' ? [] : data.curriculum.filter(item => user.role === 'admin' || roomIds.includes(item.classroomId));
  // Home address, pay and health records (staffPrivate) go to directors only.
  const staff = user.role === 'admin' ? data.users.filter(item => item.role !== 'parent') : data.users.filter(item => (user.role === 'teacher' && item.id === user.id) || (item.role === 'teacher' && item.classroomIds.some(id => roomIds.includes(id)))).map(withoutPrivate);
  const revenueCollected = invoices.filter(invoice => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  const revenueOutstanding = invoices.filter(invoice => invoice.status !== 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  const enrollments = user.role === 'admin' ? data.enrollments : [];
  const meals = user.role === 'parent' ? [] : data.meals;
  const cacfpClaims = user.role === 'admin' ? data.cacfpClaims : [];
  const isAdmin = user.role === 'admin';
  // Teachers see the meal roster of their own classrooms and the menus, never eligibility, money or the audit history.
  const cacfp = user.role === 'parent' ? {} : {
    cacfpServings: data.cacfpServings.filter(item => isAdmin || roomIds.includes(item.classroomId)),
    cacfpServiceLogs: data.cacfpServiceLogs.filter(item => isAdmin || roomIds.includes(item.classroomId)),
    cacfpMenus: data.cacfpMenus,
    ...(isAdmin ? { cacfpProfiles: data.cacfpProfiles, cacfpExceptions: data.cacfpExceptions, cacfpExpenses: data.cacfpExpenses, cacfpTasks: data.cacfpTasks, cacfpAudit: data.cacfpAudit } : {}),
  };
  // Only the files shared with this person, without their bytes; GET /documents/:id serves those.
  const documents = data.documents.filter(document => canSee(user, document)).map(fileMeta);
  const attendanceLog = data.attendanceLog.filter(entry => visibleChildIds.includes(entry.childId));
  const timeEntries = isAdmin ? data.timeEntries : user.role === 'teacher' ? data.timeEntries.filter(entry => entry.userId === user.id) : [];
  const lock = subscriptionLock(data.center.subscription);
  // Square and Stripe account details are the director's; everyone else sees the center profile only.
  const { subscription: _subscription, cacfp: _cacfp, squareConnection: _squareConnection, stripeConnection: _stripeConnection, cardProvider: _cardProvider, ...centerProfile } = data.center;
  // A center that linked its own Square or Stripe account takes cards only into its own accounts, never the server's.
  const routing = cardRouting(data.center, Boolean(connect), stripe);
  const paymentsInfo = routing.provider === 'stripe' ? stripePaymentsInfo(stripe!, data.center)
    : routing.provider === 'square' ? connectedPaymentsInfo(connect!, data.center)
    : routing.ownLink ? undefined : payments?.info;
  const staffCenter = user.role === 'teacher' ? { ...centerProfile, cacfp: publicCacfpSettings(cacfpSettingsOf(data.center)) } : centerProfile;
  return {
    center: isAdmin ? data.center : staffCenter, classrooms, children, activities: [...activities].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    messages: [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), invoices, curriculum, staff,
    guardians: isAdmin ? data.users.filter(item => item.role === 'parent') : [],
    enrollments, events: data.events, meals, cacfpClaims, ...cacfp, documents, attendanceLog,
    ...(user.role === 'parent' ? {} : { fileStorage: fileStorageInfo(files) }),
    ...(paymentsInfo && user.role !== 'teacher' ? { payments: paymentsInfo } : {}),
    ...(isAdmin && connect ? { squareConnect: connect.info } : {}),
    ...(isAdmin && stripe ? { stripeConnect: stripe.info } : {}),
    ...(lock ? { lock } : {}),
    ...(isAdmin && plansAvailable ? { plansAvailable: true } : {}),
    access: currentAccess(), support: supportContact(),
    inspections: isAdmin ? data.inspections : [], complaints: isAdmin ? data.complaints : [],
    violations: isAdmin ? data.violations : [], correctiveActions: isAdmin ? data.correctiveActions : [],
    drills: isAdmin ? data.drills : [], complianceChecks: isAdmin ? data.complianceChecks : [],
    timeEntries,
    stats: {
      present: children.filter(child => child.attendanceStatus === 'present').length,
      expected: children.filter(child => child.attendanceStatus === 'expected').length,
      wentHome: children.filter(child => child.attendanceStatus === 'went_home').length,
      capacity: classrooms.reduce((sum, room) => sum + room.capacity, 0),
      staffOnSite: staff.filter(item => item.role === 'teacher').length,
      unreadMessages: messages.filter(message => !message.readBy.includes(user.id) && message.senderId !== user.id).length,
      revenueCollected, revenueOutstanding,
    },
  };
}

type StaffDetails = z.infer<typeof staffDetailsSchema>;

/**
 * The child records an enrolled family file made. Files enrolled before
 * childIds was kept are matched by each child's full name and birthday.
 */
function enrolledChildren(application: EnrollmentApplication): Child[] {
  const children = store().children.filter(child => child.centerId === application.centerId);
  if (application.childIds?.length) return children.filter(child => application.childIds!.includes(child.id));
  const key = (name: string, birthday: string) => `${name.replace(/\s+/g, ' ').trim().toLowerCase()}|${birthday}`;
  const wanted = new Set(application.children.map(child => key(child.name, child.birthday)));
  return children.filter(child => wanted.has(key(`${child.firstName} ${child.lastName === '—' ? '' : child.lastName}`, child.birthday)));
}

/** Copies the staff details a director sent onto the team member. Blank dates and text clear the field. */
function applyStaffDetails(member: User, body: StaffDetails) {
  if (body.title !== undefined) member.title = body.title;
  if (body.phone !== undefined) member.phone = body.phone;
  if (body.credentials !== undefined) member.credentials = body.credentials;
  if (body.hiredOn !== undefined) { if (body.hiredOn) member.hiredOn = body.hiredOn; else delete member.hiredOn; }
  if (body.endedOn !== undefined) { if (body.endedOn) member.endedOn = body.endedOn; else delete member.endedOn; }
  if (body.employment !== undefined) { if (body.employment) member.employment = body.employment; else delete member.employment; }
  if (body.schedule !== undefined) { if (Object.keys(body.schedule).length) member.schedule = body.schedule; else delete member.schedule; }
  // The private record is sent whole, so a field left out is cleared.
  if (body.staffPrivate !== undefined) {
    const next = { ...body.staffPrivate };
    for (const key of Object.keys(next) as (keyof typeof next)[]) {
      const value = next[key];
      if (value === '' || value === undefined || (Array.isArray(value) && !value.length)) delete next[key];
    }
    if (next.payRate === undefined) delete next.payBasis;
    if (Object.keys(next).length) member.staffPrivate = next; else delete member.staffPrivate;
  }
}

export interface AppOptions {
  /** Where each center's records live. Defaults to Supabase when it is configured, otherwise memory. */
  data?: CenterData;
  /** Supabase Auth. Defaults to it when SUPABASE_SERVICE_ROLE_KEY is set. */
  identity?: Identity;
  /** Demo sign-in with the shared demo password. Defaults to on in memory mode, or with COMPASS_DEMO_LOGIN=1. */
  demoLogin?: boolean;
  /** Anyone may open a new center from the sign-in page. Defaults to on unless COMPASS_OPEN_SIGNUP=0. */
  openSignup?: boolean;
  /** The web app's address for invite and reset emails. Defaults to APP_URL, then Vercel's production address. */
  appUrl?: string;
  /** Private file storage for large uploads. Defaults to the Supabase bucket named in COMPASS_FILES_BUCKET; without it, files are kept inline up to 3 MB. */
  files?: FileStorage;
  /** Square card payments. Defaults to the SQUARE_* environment variables; without them, families can't pay online. */
  payments?: PaymentService;
  /** Each center linking its own Square account. Defaults to SQUARE_APPLICATION_SECRET and COMPASS_SQUARE_TOKEN_KEY; without them, it's off. */
  squareConnect?: SquareConnectService;
  /** Each center adding its own Stripe account. Defaults to STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY; without them, it's off. */
  stripeConnect?: StripeConnectService;
  /** Center subscriptions through Square. Defaults to the SQUARE_WEBHOOK_* and SQUARE_PLAN_* variables; without them, centers have no plan. */
  subscriptions?: SubscriptionService;
  /** Alert emails to the people who run Child Care Compass. Defaults to COMPASS_ALERT_EMAILS and the COMPASS_SMTP_* variables; without them, no alerts. */
  alerts?: AdminAlerts;
}

const envDemo = () => process.env.COMPASS_DEMO_LOGIN === '1';

export function createApp(send: Broadcast = () => undefined, shop: ShopService = createThinkificShop(), options: AppOptions = {}) {
  const data = options.data ?? createSupabasePersistence(process.env, fetch, { seedDemo: envDemo() }) ?? createMemoryCenters();
  const identity = 'identity' in options ? options.identity : createSupabaseIdentity();
  const files = 'files' in options ? options.files : (() => {
    try { return createFileStorage(); } catch (error) { console.error(error); return undefined; }
  })();
  const subscriptions = 'subscriptions' in options ? options.subscriptions : (() => {
    try { return createSubscriptionsFromEnv(); } catch (error) { console.error(error); return undefined; }
  })();
  // Family card payments charge into the one Square account set here. Once
  // centers subscribe (many centers, one Square account), that would send every
  // center's tuition to the platform's account, so it stays off unless
  // SQUARE_FAMILY_PAYMENTS=on says this server runs one center's own Square.
  const payments = 'payments' in options ? options.payments : (() => {
    if (subscriptions && process.env.SQUARE_FAMILY_PAYMENTS?.trim().toLowerCase() !== 'on') return undefined;
    try { return createPaymentsFromEnv(); } catch (error) { console.error(error); return undefined; }
  })();
  const connect = 'squareConnect' in options ? options.squareConnect : (() => {
    try { return createSquareConnectFromEnv(); } catch (error) { console.error(error); return undefined; }
  })();
  const stripe = 'stripeConnect' in options ? options.stripeConnect : (() => {
    try { return createStripeConnectFromEnv(); } catch (error) { console.error(error); return undefined; }
  })();
  // Invoices with a card charge in flight, so a double tap can't charge twice.
  const charging = new Set<string>();
  const configuredUrl = options.appUrl ?? process.env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined);
  const accounts: AccountContext = {
    data, identity,
    demoLogin: options.demoLogin ?? (data.kind === 'memory' || envDemo()),
    // Once centers subscribe through Square, new centers come from a paid checkout,
    // so the free sign-up form is off unless COMPASS_OPEN_SIGNUP=1 turns it back on.
    openSignup: options.openSignup ?? (process.env.COMPASS_OPEN_SIGNUP === '1' || (process.env.COMPASS_OPEN_SIGNUP !== '0' && !subscriptions)),
    plans: () => subscriptions ? planOffers(subscriptions).filter(plan => plan.checkoutUrl) : [],
    subscribePlans: () => subscriptions ? planOffers(subscriptions) : [],
    appUrl: req => (configuredUrl ?? `${req.protocol}://${req.get('host')}`).replace(/\/+$/, ''),
    alerts: 'alerts' in options ? options.alerts : createAlertsFromEnv(),
    alertTimeZone: process.env.COMPASS_ALERT_TIME_ZONE?.trim() || 'America/New_York',
  };
  // Every live update goes only to the center whose records changed.
  const broadcast = (event: string, payload: unknown) => send(event, payload, store().center.id);

  const app = express();
  app.set('trust proxy', 1);
  app.use(cors({ origin: true, credentials: true }));
  // Square's webhook is signed over the raw body, so it comes before the JSON parser.
  registerSquareRoutes(app, accounts, subscriptions, send);
  // Connect Square's form post and Square's redirect back carry no session header.
  registerSquareConnectPublicRoutes(app, accounts, connect);
  // Stripe's webhook is signed over the raw body and carries no session header.
  registerStripePublicRoutes(app, accounts, stripe, send);
  app.use(express.json({ limit: '6mb' }));
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Child Care Compass', storage: data.kind }));
  registerAccountRoutes(app, accounts);
  registerSignupRoutes(app, accounts, subscriptions);
  // Everything after this works on the signed-in user's center only.
  app.use('/api', centerScope, data.middleware);
  // A center whose subscription has lapsed is read-only for its director and closed to everyone else.
  app.use('/api', lockedCenterGuard(req => { const token = bearerToken(req); return token ? roleFromToken(token) : undefined; }));
  registerSubscriptionRoutes(app, accounts, subscriptions, (event, payload) => broadcast(event, payload));
  registerSquareConnectRoutes(app, accounts, connect, (event, payload) => broadcast(event, payload));
  registerStripeConnectRoutes(app, accounts, stripe, Boolean(connect), charging, (event, payload) => broadcast(event, payload));

  app.get('/api/auth/me', authenticate, (req: AuthRequest, res) => res.json({ user: withoutPrivate(req.user!) }));
  app.get('/api/dashboard', authenticate, (req: AuthRequest, res) => {
    // Recurring billing: with auto-billing on, the week's tuition invoices
    // materialize lazily on any dashboard load — no scheduler required.
    if (store().center.autoWeeklyBilling && !subscriptionLock(store().center.subscription)) {
      const { created } = runWeeklyBilling(req.user!.centerId);
      if (created.length) broadcast('invoice:updated', { generated: created.length });
    }
    return res.json(scopedDashboard(req.user!, files, payments, Boolean(subscriptions), connect, stripe));
  });

  // Professional's advanced reports, built here so other plans never receive them.
  app.get('/api/reports/:reportId', authenticate, allow('admin'), (req: AuthRequest, res, next) => {
    if (!isAdvancedReport(String(req.params.reportId))) return res.status(404).json({ error: 'not_found', message: 'There is no report by that name.' });
    return next();
  }, requireFeature('advanced_reports'), (req: AuthRequest, res) => {
    const data = store();
    const reportId = String(req.params.reportId);
    if (!isAdvancedReport(reportId)) return res.status(404).json({ error: 'not_found', message: 'There is no report by that name.' });
    return res.json(buildAdvancedReport(reportId, { ...data, staff: data.users.filter(user => user.role !== 'parent') }));
  });

  // Professional's training resources: the files in the storage bucket's
  // training folder, each with a five-minute download link.
  app.get('/api/training', authenticate, allow('admin'), requireFeature('training'), asyncRoute(async (_req: AuthRequest, res) => {
    if (!files?.list) return res.json({ storage: false, resources: [] } satisfies TrainingView);
    const listed = await files.list('training');
    const resources = await Promise.all(listed.map(async item => ({
      name: item.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim(),
      fileName: item.name, size: item.size,
      url: await files.downloadUrl(`training/${item.name}`, item.name),
    })));
    return res.json({ storage: true, resources } satisfies TrainingView);
  }));

  // Thinkific storefront for every portal. Only admins may bypass the cache.
  app.get('/api/shop', authenticate, async (req: AuthRequest, res) => {
    const refresh = req.query.refresh === '1' && req.user!.role === 'admin';
    return res.json(await shop.catalog({ refresh }));
  });

  app.patch('/api/attendance/:childId', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const body = parseBody(attendanceSchema, req.body, res);
    if (!body) return;
    const child = store().children.find(item => item.id === req.params.childId && item.centerId === req.user!.centerId);
    if (!child || (req.user!.role === 'teacher' && !req.user!.classroomIds.includes(child.classroomId))) return res.status(404).json({ error: 'not_found', message: 'Child not found in your classroom.' });
    child.attendanceStatus = body.status as AttendanceStatus;
    if (body.status === 'present') { child.checkedInAt = new Date().toISOString(); child.checkedOutAt = undefined; }
    if (body.status === 'went_home') child.checkedOutAt = new Date().toISOString();
    if (body.status === 'expected') { child.checkedInAt = undefined; child.checkedOutAt = undefined; }
    syncTodayAttendanceLog(child);
    broadcast('attendance:updated', child);
    return res.json(child);
  });

  app.post('/api/activities', authenticate, allow('admin', 'teacher'), asyncRoute<AuthRequest>(async (req, res) => {
    const body = parseBody(activitySchema, req.body, res);
    if (!body) return;
    const children = store().children.filter(child => body.childIds.includes(child.id) && child.centerId === req.user!.centerId);
    if (children.length !== body.childIds.length || (req.user!.role === 'teacher' && children.some(child => !req.user!.classroomIds.includes(child.classroomId)))) return res.status(403).json({ error: 'forbidden', message: 'One or more selected children are outside your classroom.' });
    if ((body.photoTicket || body.photoDataUrl) && body.type !== 'moment') return res.status(400).json({ error: 'invalid_request', message: 'Photos go on moments.' });
    const received = await receivePhoto(req.user!, body, files);
    if (received && 'error' in received) return res.status(received.status).json({ error: received.error, message: received.message });
    const activity: ActivityRecord = {
      id: uid('activity'), centerId: req.user!.centerId, classroomId: children[0]!.classroomId, childIds: body.childIds, authorId: req.user!.id, authorName: req.user!.name,
      type: body.type, title: body.title, body: body.body, value: body.value, createdAt: new Date().toISOString(), likedBy: [],
      ...(received ? { photo: received.photo, ...(received.photoPath ? { photoPath: received.photoPath } : {}), ...(received.photoDataUrl ? { photoDataUrl: received.photoDataUrl } : {}) } : {}),
    };
    store().activities.unshift(activity);
    // Live updates reach every screen at the center, so they carry the id only; each screen reloads what it may see.
    broadcast('activity:created', { id: activity.id });
    return res.status(201).json(activityMeta(activity));
  }));
  app.patch('/api/activities/:activityId/like', authenticate, (req: AuthRequest, res) => {
    const activity = store().activities.find(item => item.id === req.params.activityId && item.centerId === req.user!.centerId);
    const visible = activity && (req.user!.role === 'admin'
      || (req.user!.role === 'teacher' && req.user!.classroomIds.includes(activity.classroomId))
      || (req.user!.role === 'parent' && activity.childIds.some(id => req.user!.childIds.includes(id))));
    if (!activity || !visible) return res.status(404).json({ error: 'not_found', message: 'Moment not found.' });
    activity.likedBy = activity.likedBy.includes(req.user!.id) ? activity.likedBy.filter(id => id !== req.user!.id) : [...activity.likedBy, req.user!.id];
    broadcast('activity:updated', { id: activity.id });
    return res.json(activityMeta(activity));
  });

  app.post('/api/messages', authenticate, (req: AuthRequest, res) => {
    const body = parseBody(messageSchema, req.body, res);
    if (!body) return;
    const child = store().children.find(item => item.id === body.childId && item.centerId === req.user!.centerId);
    if (!child || !inCareOf(req.user!, child)) return res.status(404).json({ error: 'not_found', message: 'Child conversation not found.' });
    const classroom = store().classrooms.find(room => room.id === child.classroomId);
    const recipientIds = req.user!.role === 'parent' ? classroom?.teacherIds ?? [] : child.guardianIds;
    const message: Message = { id: uid('message'), centerId: req.user!.centerId, childId: child.id, senderId: req.user!.id, recipientIds, body: body.body, createdAt: new Date().toISOString(), readBy: [req.user!.id] };
    store().messages.push(message);
    broadcast('message:created', message);
    return res.status(201).json(message);
  });
  app.patch('/api/messages/:messageId/read', authenticate, (req: AuthRequest, res) => {
    const message = store().messages.find(item => item.id === req.params.messageId && item.centerId === req.user!.centerId);
    const involved = message && (req.user!.role === 'admin' || message.senderId === req.user!.id || message.recipientIds.includes(req.user!.id));
    if (!message || !involved) return res.status(404).json({ error: 'not_found', message: 'Message not found.' });
    if (!message.readBy.includes(req.user!.id)) message.readBy.push(req.user!.id);
    return res.json(message);
  });

  // A family (or the director at the desk) pays an invoice by card through
  // Square. The browser sends only Square's one-time card token; the amount
  // always comes from the invoice itself.
  app.post('/api/invoices/:invoiceId/pay', authenticate, allow('admin', 'parent'), asyncRoute(async (req: AuthRequest, res) => {
    const invoice = store().invoices.find(item => item.id === req.params.invoiceId && item.centerId === req.user!.centerId && (req.user!.role === 'admin' || item.guardianId === req.user!.id));
    if (!invoice) return res.status(404).json({ error: 'not_found', message: 'Invoice not found.' });
    const body = parseBody(paySchema, req.body, res);
    if (!body) return;
    if (invoice.status === 'paid') return res.status(409).json({ error: 'already_paid', message: 'This invoice is already paid.' });
    const key = `${invoice.centerId}:${invoice.id}`;
    if (charging.has(key)) return res.status(409).json({ error: 'payment_in_progress', message: 'A payment for this invoice is already going through.' });
    charging.add(key);
    try {
      // A center that linked its own Square or Stripe account is charged only into its own accounts; otherwise the server's account, if it takes family payments.
      const routing = cardRouting(store().center, Boolean(connect), stripe);
      if (routing.provider === 'stripe') return res.status(409).json({ error: 'use_stripe', message: 'This center takes card payments through Stripe now. Please reload and try again.' });
      const linked = routing.ownLink;
      const own = routing.provider === 'square' ? await centerPayments(connect!, data.squareTokens) : undefined;
      const service = linked ? own?.payments : payments;
      if (!service) return res.status(503).json({ error: 'payments_unavailable', message: 'Online card payments aren’t set up for this center yet. Please pay the center office directly.' });
      const result = await service.charge({
        sourceId: body.sourceId, idempotencyKey: body.idempotencyKey, verificationToken: body.verificationToken,
        amountCents: invoice.amount, referenceId: invoice.id, note: `${store().center.name}: ${invoice.description}`,
        ...(own ? { appFeeCents: own.appFeeCents(invoice.amount) } : {}),
      });
      invoice.status = 'paid';
      invoice.paidAt = new Date().toISOString();
      invoice.method = describeCard(result);
      invoice.reference = result.paymentId;
      if (result.receiptUrl) invoice.receiptUrl = result.receiptUrl;
      broadcast('invoice:updated', invoice);
      return res.json(invoice);
    } catch (error) {
      if (error instanceof PaymentError && connect && store().center.squareConnection && TOKEN_REJECTED.has(error.code)) {
        // The center's Square account no longer accepts this app (revoked in Square, or the link lapsed).
        markNeedsReconnect();
        broadcast('data:updated', { squareConnection: true });
        return res.status(503).json({ error: 'payments_unavailable', message: 'Card payments for this center are paused. Nothing was charged; please pay the center office directly.' });
      }
      if (error instanceof PaymentError) return res.status(error.status).json({ error: 'payment_failed', code: error.code, message: error.message });
      throw error;
    } finally {
      charging.delete(key);
    }
  }));

  app.post('/api/invoices', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(invoiceCreateSchema, req.body, res);
    if (!body) return;
    const child = store().children.find(item => item.id === body.childId && item.centerId === req.user!.centerId);
    if (!child) return res.status(404).json({ error: 'not_found', message: 'Child not found.' });
    const invoice: Invoice = { id: uid('invoice'), centerId: req.user!.centerId, guardianId: child.guardianIds[0] ?? '', childId: child.id, amount: body.amount, dueDate: body.dueDate, status: 'due', description: body.description };
    store().invoices.push(invoice);
    broadcast('invoice:updated', invoice);
    return res.status(201).json(invoice);
  });

  app.post('/api/invoices/:invoiceId/record-payment', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(recordPaymentSchema, req.body, res);
    if (!body) return;
    const invoice = store().invoices.find(item => item.id === req.params.invoiceId && item.centerId === req.user!.centerId);
    if (!invoice) return res.status(404).json({ error: 'not_found', message: 'Invoice not found.' });
    invoice.status = 'paid';
    invoice.paidAt = new Date().toISOString();
    invoice.method = body.method;
    if (body.amount !== undefined) invoice.amount = body.amount;
    if (body.reference) invoice.reference = body.reference;
    broadcast('invoice:updated', invoice);
    return res.json(invoice);
  });

  app.post('/api/children', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const body = parseBody(childCreateSchema, req.body, res);
    if (!body) return;
    const classroom = store().classrooms.find(room => room.id === body.classroomId && room.centerId === req.user!.centerId);
    if (!classroom) return res.status(404).json({ error: 'not_found', message: 'Classroom not found.' });
    const overLimit = overChildLimit(1);
    if (overLimit) return res.status(409).json({ error: 'plan_limit', message: overLimit });
    const child: Child = {
      id: uid('child'), centerId: req.user!.centerId, classroomId: classroom.id, guardianIds: [],
      firstName: body.firstName, lastName: body.lastName, birthday: body.birthday, avatar: 'sky',
      allergies: body.allergies ?? [], notes: body.notes ?? `New to ${store().center.name} — getting settled in.`,
      attendanceStatus: 'expected', authorizedPickup: body.authorizedPickup?.length ? body.authorizedPickup : [body.guardianName || 'Guardian'],
      enrolledOn: today(), guardianName: body.guardianName, guardianPhone: body.guardianPhone,
      medical: { physician: '', physicianPhone: '', conditions: body.allergies?.length ? `Allergy: ${body.allergies.join(', ')}` : 'None reported', medications: 'None', lastPhysical: '', immunizations: [], emergencyContacts: body.guardianName ? [{ name: body.guardianName, relation: 'Parent', phone: body.guardianPhone ?? '' }] : [] },
    };
    store().children.push(child);
    // New enrollments are billed their classroom's registration fee automatically.
    if (classroom.rates.registrationFee > 0) {
      const due = new Date(); due.setDate(due.getDate() + 14);
      store().invoices.push({ id: uid('invoice'), centerId: req.user!.centerId, guardianId: '', childId: child.id, amount: classroom.rates.registrationFee, dueDate: due.toISOString().slice(0, 10), status: 'due', description: `Registration fee — ${classroom.name}` });
    }
    let invite: InviteOutcome | undefined;
    if (body.guardianEmail) {
      const { user, created } = linkGuardian(child, { name: body.guardianName || 'Parent', email: body.guardianEmail });
      if (created) invite = await tryInvite(accounts, req, user);
    }
    broadcast('data:updated', { type: 'child', id: child.id });
    return res.status(201).json(invite ? { ...child, invites: [invite] } : child);
  }));

  // Gives a parent a login for a child already on file, and invites them.
  app.post('/api/children/:childId/guardians', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const body = parseBody(guardianInviteSchema, req.body, res);
    if (!body) return;
    const child = store().children.find(item => item.id === req.params.childId && item.centerId === req.user!.centerId);
    if (!child) return res.status(404).json({ error: 'not_found', message: 'Child not found.' });
    const existing = store().users.find(item => item.email.toLowerCase() === body.email.toLowerCase());
    if (existing && existing.role !== 'parent') return res.status(409).json({ error: 'conflict', message: 'That email belongs to a team member, not a parent.' });
    const { user, created } = linkGuardian(child, body);
    const invite = created ? await tryInvite(accounts, req, user) : undefined;
    broadcast('data:updated', { type: 'child', id: child.id });
    return res.status(201).json({ child, guardian: user, invites: invite ? [invite] : [] });
  }));

  // Sends a staff member or parent a fresh invite email to set their password.
  app.post('/api/users/:userId/invite', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const user = store().users.find(item => item.id === req.params.userId && item.centerId === req.user!.centerId);
    if (!user) return res.status(404).json({ error: 'not_found', message: 'Person not found.' });
    if (user.id === req.user!.id) return res.status(409).json({ error: 'conflict', message: 'You are already signed in.' });
    const status = await inviteUser(accounts, req, user);
    if (status === 'skipped') return res.status(503).json({ error: 'signin_unavailable', message: 'Invites are not set up on this server yet.' });
    return res.json({ email: user.email, status });
  }));

  app.patch('/api/children/:childId', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const body = parseBody(childUpdateSchema, req.body, res);
    if (!body) return;
    const child = store().children.find(item => item.id === req.params.childId && item.centerId === req.user!.centerId);
    if (!child || (req.user!.role === 'teacher' && !req.user!.classroomIds.includes(child.classroomId))) return res.status(404).json({ error: 'not_found', message: 'Child not found in your classroom.' });
    if (body.classroomId && !store().classrooms.some(room => room.id === body.classroomId && room.centerId === req.user!.centerId)) return res.status(404).json({ error: 'not_found', message: 'Classroom not found.' });
    const { subsidy, ...rest } = body;
    Object.assign(child, rest);
    if (subsidy !== undefined) child.subsidy = subsidy ?? undefined;
    broadcast('data:updated', { type: 'child', id: child.id });
    return res.json(child);
  });

  app.post('/api/enrollments', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(enrollmentCreateSchema, req.body, res);
    if (!body) return;
    if (!body.children.every(child => store().classrooms.some(room => room.id === child.classroomId && room.centerId === req.user!.centerId))) return res.status(404).json({ error: 'not_found', message: 'Classroom not found.' });
    const application: EnrollmentApplication = { id: uid('enrollment'), centerId: req.user!.centerId, status: 'inquiry', submittedAt: new Date().toISOString(), notes: body.notes ?? '', ...body };
    store().enrollments.unshift(application);
    broadcast('data:updated', { type: 'enrollment', id: application.id });
    return res.status(201).json(application);
  });

  // A sibling joins the family's existing application instead of starting a new one.
  app.post('/api/enrollments/:enrollmentId/children', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(enrollmentChildSchema, req.body, res);
    if (!body) return;
    const application = store().enrollments.find(item => item.id === req.params.enrollmentId && item.centerId === req.user!.centerId);
    if (!application) return res.status(404).json({ error: 'not_found', message: 'Application not found.' });
    if (application.status === 'enrolled' || application.status === 'declined') return res.status(409).json({ error: 'conflict', message: 'This application is closed — start a new one for this family.' });
    if (!store().classrooms.some(room => room.id === body.classroomId && room.centerId === req.user!.centerId)) return res.status(404).json({ error: 'not_found', message: 'Classroom not found.' });
    application.children.push(body);
    broadcast('data:updated', { type: 'enrollment', id: application.id });
    return res.status(201).json(application);
  });

  // Another guardian — dad, grandma, a second household — joins the same family file.
  app.post('/api/enrollments/:enrollmentId/guardians', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(enrollmentGuardianSchema, req.body, res);
    if (!body) return;
    const application = store().enrollments.find(item => item.id === req.params.enrollmentId && item.centerId === req.user!.centerId);
    if (!application) return res.status(404).json({ error: 'not_found', message: 'Application not found.' });
    if (application.status === 'enrolled' || application.status === 'declined') return res.status(409).json({ error: 'conflict', message: 'This application is closed — start a new one for this family.' });
    if (application.guardians.length >= 4) return res.status(409).json({ error: 'conflict', message: 'This family file already has four guardians.' });
    application.guardians.push(body);
    broadcast('data:updated', { type: 'enrollment', id: application.id });
    return res.status(201).json(application);
  });

  app.patch('/api/enrollments/:enrollmentId', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const body = parseBody(enrollmentUpdateSchema, req.body, res);
    if (!body) return;
    const application = store().enrollments.find(item => item.id === req.params.enrollmentId && item.centerId === req.user!.centerId);
    if (!application) return res.status(404).json({ error: 'not_found', message: 'Application not found.' });
    if (body.status === 'enrolled' && application.status !== 'enrolled') {
      const overLimit = overChildLimit(application.children.length);
      if (overLimit) return res.status(409).json({ error: 'plan_limit', message: overLimit });
    }
    const enrolled = application.status === 'enrolled';
    // Children's details move to their own child records once the family is enrolled.
    if (body.children && enrolled) return res.status(409).json({ error: 'conflict', message: 'This family is enrolled. Change each child’s details on the Children page.' });
    if (body.children && !body.children.every(child => store().classrooms.some(room => room.id === child.classroomId && room.centerId === req.user!.centerId))) return res.status(404).json({ error: 'not_found', message: 'Classroom not found.' });
    // A guardian on an enrolled family may have a parent login, so the file keeps every guardian it has.
    if (body.guardians && enrolled && body.guardians.length < application.guardians.length) return res.status(409).json({ error: 'conflict', message: 'An enrolled family keeps every guardian on file. You can change their details or add another.' });
    if (body.notes !== undefined) application.notes = body.notes;
    if (body.homeAddress !== undefined) application.homeAddress = body.homeAddress;
    if (body.requestedStart !== undefined) application.requestedStart = body.requestedStart;
    if (body.children) application.children = body.children;
    const invites: InviteOutcome[] = [];
    if (body.guardians) {
      const knownEmails = new Set(application.guardians.map(guardian => guardian.email?.trim().toLowerCase()).filter(Boolean));
      // On an enrolled family a guardian's email may be a parent's sign-in, so
      // it only changes through POST …/guardians/:index/email, never here.
      const before = application.guardians;
      application.guardians = enrolled ? body.guardians.map((guardian, index) => before[index]?.email?.trim() ? { ...guardian, email: before[index]!.email } : guardian) : body.guardians;
      if (enrolled) {
        // Keep the family's child records in step, and give a guardian who
        // now has an email a parent login, as enrolling would have.
        const primary = application.guardians[0]!;
        for (const child of enrolledChildren(application)) {
          child.guardianName = primary.name;
          child.guardianPhone = primary.phone;
          for (const guardian of application.guardians) {
            const email = guardian.email?.trim() ?? '';
            if (!email || knownEmails.has(email.toLowerCase()) || !z.string().email().safeParse(email).success) continue;
            const { user, created } = linkGuardian(child, { name: guardian.name, email });
            if (created) invites.push(await tryInvite(accounts, req, user));
          }
          broadcast('data:updated', { type: 'child', id: child.id });
        }
      }
    }
    if (body.status && body.status !== application.status) {
      application.status = body.status;
      // Enrolling the family creates a record for every child on the
      // application, each in their requested room, billed their room's
      // registration fee, and all sharing the same guardian file.
      if (body.status === 'enrolled') {
        const primary = application.guardians[0]!;
        application.childIds = [];
        for (const enrollee of application.children) {
          const [firstName, ...rest] = enrollee.name.split(' ');
          const child: Child = {
            id: uid('child'), centerId: req.user!.centerId, classroomId: enrollee.classroomId, guardianIds: [],
            firstName: firstName || enrollee.name, lastName: rest.join(' ') || '—', birthday: enrollee.birthday, avatar: 'mint',
            allergies: [], notes: 'Newly enrolled — welcome packet in progress.', attendanceStatus: 'expected',
            authorizedPickup: application.guardians.map(guardian => guardian.name), enrolledOn: today(), guardianName: primary.name, guardianPhone: primary.phone,
            medical: { physician: '', physicianPhone: '', conditions: 'None reported', medications: 'None', lastPhysical: '', immunizations: [], emergencyContacts: application.guardians.map(guardian => ({ name: guardian.name, relation: guardian.relationship, phone: guardian.phone })) },
          };
          store().children.push(child);
          application.childIds.push(child.id);
          const room = store().classrooms.find(item => item.id === enrollee.classroomId);
          if (room && room.rates.registrationFee > 0) {
            const due = new Date(); due.setDate(due.getDate() + 14);
            store().invoices.push({ id: uid('invoice'), centerId: req.user!.centerId, guardianId: '', childId: child.id, amount: room.rates.registrationFee, dueDate: due.toISOString().slice(0, 10), status: 'due', description: `Registration fee — ${room.name}` });
          }
          // Every guardian with an email gets a parent login for the family's children.
          for (const guardian of application.guardians) {
            if (!guardian.email || !z.string().email().safeParse(guardian.email.trim()).success) continue;
            const { user, created } = linkGuardian(child, { name: guardian.name, email: guardian.email });
            if (created) invites.push(await tryInvite(accounts, req, user));
          }
        }
      }
    }
    broadcast('data:updated', { type: 'enrollment', id: application.id });
    return res.json(invites.length ? { ...application, invites } : application);
  }));

  // Corrects a guardian's email on a family file. When it is a parent's
  // sign-in, the parent keeps the same account and signs in with the new
  // address (see changeLoginEmail); otherwise the file just takes the new
  // address, and on an enrolled family it gets a parent login and an invite.
  app.post('/api/enrollments/:enrollmentId/guardians/:index/email', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const body = parseBody(emailChangeSchema, req.body, res);
    if (!body) return;
    const application = store().enrollments.find(item => item.id === req.params.enrollmentId && item.centerId === req.user!.centerId);
    const index = Number(req.params.index);
    const guardian = application && Number.isInteger(index) ? application.guardians[index] : undefined;
    if (!application || !guardian) return res.status(404).json({ error: 'not_found', message: 'Guardian not found on this family file.' });
    const previous = guardian.email?.trim() ?? '';
    if (!previous) return res.status(409).json({ error: 'conflict', message: 'This guardian has no email yet. Type it in and save the family file.' });
    if (previous.toLowerCase() === body.email.toLowerCase()) return res.status(409).json({ error: 'conflict', message: 'That is already this guardian’s email.' });
    const person = store().users.find(item => item.centerId === req.user!.centerId && item.email.trim().toLowerCase() === previous.toLowerCase());
    if (person && person.role !== 'parent') return res.status(409).json({ error: 'conflict', message: 'That email is a team member’s sign-in. Change it on the Staff page instead.' });
    let result: EmailChangeResult;
    if (person) {
      result = await changeLoginEmail(accounts, req, person, body.email);
    } else {
      if (emailTaken(body.email)) return res.status(409).json({ error: 'email_exists', message: 'Someone else at this center already signs in with that email.' });
      guardian.email = body.email;
      const invites: InviteOutcome[] = [];
      if (application.status === 'enrolled') {
        let parent: User | undefined;
        for (const child of enrolledChildren(application)) {
          const { user, created } = linkGuardian(child, { name: guardian.name, email: body.email });
          if (created) parent = user;
          broadcast('data:updated', { type: 'child', id: child.id });
        }
        if (parent) invites.push(await tryInvite(accounts, req, parent));
      }
      result = { email: body.email, previousEmail: previous, account: invites.some(invite => invite.status !== 'skipped') ? 'invited' : 'none', invites };
    }
    broadcast('data:updated', { type: 'enrollment', id: application.id });
    return res.json({ ...result, application });
  }));

  app.post('/api/staff', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const body = parseBody(staffCreateSchema, req.body, res);
    if (!body) return;
    if (store().users.some(user => user.email.toLowerCase() === body.email.toLowerCase())) return res.status(409).json({ error: 'conflict', message: 'A team member with that email already exists.' });
    const member: User = {
      id: uid('user'), centerId: req.user!.centerId, name: body.name, email: body.email, role: 'teacher',
      avatar: initials(body.name),
      classroomIds: body.classroomIds ?? [], childIds: [], title: body.title ?? 'Teacher', phone: body.phone, hiredOn: body.hiredOn || today(), credentials: body.credentials ?? [],
    };
    applyStaffDetails(member, { ...body, hiredOn: undefined, classroomIds: undefined, title: undefined, phone: undefined, credentials: undefined });
    store().users.push(member);
    member.classroomIds.forEach(roomId => { const room = store().classrooms.find(item => item.id === roomId); if (room && !room.teacherIds.includes(member.id)) room.teacherIds.push(member.id); });
    const invite = await tryInvite(accounts, req, member);
    broadcast('data:updated', { type: 'staff', id: member.id });
    return res.status(201).json({ ...member, invites: [invite] });
  }));

  app.patch('/api/staff/:staffId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(staffUpdateSchema, req.body, res);
    if (!body) return;
    const member = store().users.find(user => user.id === req.params.staffId && user.centerId === req.user!.centerId && user.role !== 'parent');
    if (!member) return res.status(404).json({ error: 'not_found', message: 'Team member not found.' });
    if (body.classroomIds) {
      store().classrooms.forEach(room => { room.teacherIds = room.teacherIds.filter(id => id !== member.id); if (body.classroomIds!.includes(room.id)) room.teacherIds.push(member.id); });
      member.classroomIds = body.classroomIds;
    }
    if (body.name !== undefined && body.name !== member.name) { member.name = body.name; member.avatar = initials(body.name); }
    applyStaffDetails(member, body);
    broadcast('data:updated', { type: 'staff', id: member.id });
    return res.json(member);
  });

  // Changes the email a team member signs in with; they keep the same account.
  app.post('/api/staff/:staffId/email', authenticate, allow('admin'), asyncRoute(async (req: AuthRequest, res) => {
    const body = parseBody(emailChangeSchema, req.body, res);
    if (!body) return;
    const member = store().users.find(user => user.id === req.params.staffId && user.centerId === req.user!.centerId && user.role !== 'parent');
    if (!member) return res.status(404).json({ error: 'not_found', message: 'Team member not found.' });
    if (member.email.trim().toLowerCase() === body.email.toLowerCase()) return res.status(409).json({ error: 'conflict', message: 'That is already their email.' });
    const result = await changeLoginEmail(accounts, req, member, body.email);
    broadcast('data:updated', { type: 'staff', id: member.id });
    return res.json({ ...result, user: member });
  }));

  app.post('/api/meals', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const body = parseBody(mealSchema, req.body, res);
    if (!body) return;
    const meals = store().meals;
    const existing = meals.find(record => record.date === body.date && record.meal === body.meal && record.centerId === req.user!.centerId);
    const record: MealRecord = { id: existing?.id ?? uid('meal'), centerId: req.user!.centerId, date: body.date, meal: body.meal, childCount: body.childCount, adultCount: body.adultCount, recordedBy: req.user!.name };
    if (existing) Object.assign(existing, record); else meals.push(record);
    broadcast('data:updated', { type: 'meal', id: record.id });
    return res.status(existing ? 200 : 201).json(record);
  });

  app.post('/api/events', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(eventSchema, req.body, res);
    if (!body) return;
    const event: CenterEvent = { id: uid('event'), centerId: req.user!.centerId, ...body };
    store().events.push(event);
    store().events.sort((a, b) => a.date.localeCompare(b.date));
    broadcast('data:updated', { type: 'event', id: event.id });
    return res.status(201).json(event);
  });

  app.delete('/api/events/:eventId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const events = store().events;
    const index = events.findIndex(event => event.id === req.params.eventId && event.centerId === req.user!.centerId);
    if (index < 0) return res.status(404).json({ error: 'not_found', message: 'Event not found.' });
    const [removed] = events.splice(index, 1);
    broadcast('data:updated', { type: 'event', id: removed!.id });
    return res.json(removed);
  });

  registerFileRoutes(app, broadcast, files);
  registerMomentRoutes(app, broadcast, files);

  // Lesson plans (Curriculum): directors write them; teachers see their classrooms' plans.
  app.post('/api/curriculum', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(lessonPlanSchema, req.body, res);
    if (!body) return;
    if (!store().classrooms.some(room => room.id === body.classroomId)) return res.status(400).json({ error: 'invalid_request', message: 'Pick the classroom this plan is for.' });
    const plan: Curriculum = { id: uid('curriculum'), centerId: req.user!.centerId, ...body, updatedBy: req.user!.name, updatedAt: new Date().toISOString() };
    store().curriculum.push(plan);
    broadcast('data:updated', { type: 'curriculum', id: plan.id });
    return res.status(201).json(plan);
  });
  app.patch('/api/curriculum/:planId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const plan = store().curriculum.find(item => item.id === req.params.planId && item.centerId === req.user!.centerId);
    if (!plan) return res.status(404).json({ error: 'not_found', message: 'Lesson plan not found.' });
    const body = parseBody(lessonPlanUpdateSchema, req.body, res);
    if (!body) return;
    if (body.classroomId && !store().classrooms.some(room => room.id === body.classroomId)) return res.status(400).json({ error: 'invalid_request', message: 'Pick the classroom this plan is for.' });
    Object.assign(plan, body, { updatedBy: req.user!.name, updatedAt: new Date().toISOString() });
    broadcast('data:updated', { type: 'curriculum', id: plan.id });
    return res.json(plan);
  });
  app.delete('/api/curriculum/:planId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const plans = store().curriculum;
    const index = plans.findIndex(item => item.id === req.params.planId && item.centerId === req.user!.centerId);
    if (index < 0) return res.status(404).json({ error: 'not_found', message: 'Lesson plan not found.' });
    const [removed] = plans.splice(index, 1);
    broadcast('data:updated', { type: 'curriculum', id: removed!.id });
    return res.json(removed);
  });

  app.post('/api/inspections', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(inspectionCreateSchema, req.body, res);
    if (!body) return;
    const inspection: Inspection = { id: uid('inspection'), centerId: req.user!.centerId, ...body };
    store().inspections.push(inspection);
    store().inspections.sort((a, b) => b.date.localeCompare(a.date));
    broadcast('data:updated', { type: 'inspection', id: inspection.id });
    return res.status(201).json(inspection);
  });

  app.patch('/api/inspections/:inspectionId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(inspectionUpdateSchema, req.body, res);
    if (!body) return;
    const inspection = store().inspections.find(item => item.id === req.params.inspectionId && item.centerId === req.user!.centerId);
    if (!inspection) return res.status(404).json({ error: 'not_found', message: 'Inspection not found.' });
    Object.assign(inspection, body);
    broadcast('data:updated', { type: 'inspection', id: inspection.id });
    return res.json(inspection);
  });

  app.post('/api/complaints', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(complaintCreateSchema, req.body, res);
    if (!body) return;
    const complaint: Complaint = { id: uid('complaint'), centerId: req.user!.centerId, status: 'open', resolution: '', ...body };
    store().complaints.unshift(complaint);
    broadcast('data:updated', { type: 'complaint', id: complaint.id });
    return res.status(201).json(complaint);
  });

  app.patch('/api/complaints/:complaintId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(complaintUpdateSchema, req.body, res);
    if (!body) return;
    const complaint = store().complaints.find(item => item.id === req.params.complaintId && item.centerId === req.user!.centerId);
    if (!complaint) return res.status(404).json({ error: 'not_found', message: 'Complaint not found.' });
    Object.assign(complaint, body);
    broadcast('data:updated', { type: 'complaint', id: complaint.id });
    return res.json(complaint);
  });

  app.post('/api/violations', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(violationCreateSchema, req.body, res);
    if (!body) return;
    const violation: Violation = { id: uid('violation'), centerId: req.user!.centerId, status: 'open', ...body };
    store().violations.unshift(violation);
    broadcast('data:updated', { type: 'violation', id: violation.id });
    return res.status(201).json(violation);
  });

  app.patch('/api/violations/:violationId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(violationUpdateSchema, req.body, res);
    if (!body) return;
    const violation = store().violations.find(item => item.id === req.params.violationId && item.centerId === req.user!.centerId);
    if (!violation) return res.status(404).json({ error: 'not_found', message: 'Violation not found.' });
    violation.status = body.status;
    broadcast('data:updated', { type: 'violation', id: violation.id });
    return res.json(violation);
  });

  app.post('/api/corrective-actions', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(actionCreateSchema, req.body, res);
    if (!body) return;
    const action: CorrectiveAction = { id: uid('action'), centerId: req.user!.centerId, status: 'open', ...body };
    store().correctiveActions.unshift(action);
    broadcast('data:updated', { type: 'corrective_action', id: action.id });
    return res.status(201).json(action);
  });

  app.patch('/api/corrective-actions/:actionId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(actionUpdateSchema, req.body, res);
    if (!body) return;
    const action = store().correctiveActions.find(item => item.id === req.params.actionId && item.centerId === req.user!.centerId);
    if (!action) return res.status(404).json({ error: 'not_found', message: 'Corrective action not found.' });
    action.status = body.status;
    action.completedOn = body.status === 'completed' || body.status === 'verified' ? (action.completedOn ?? today()) : undefined;
    broadcast('data:updated', { type: 'corrective_action', id: action.id });
    return res.json(action);
  });

  app.post('/api/drills', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(drillCreateSchema, req.body, res);
    if (!body) return;
    const drill: EmergencyDrill = { id: uid('drill'), centerId: req.user!.centerId, conductedBy: req.user!.name, ...body };
    store().drills.unshift(drill);
    store().drills.sort((a, b) => b.date.localeCompare(a.date));
    broadcast('data:updated', { type: 'drill', id: drill.id });
    return res.status(201).json(drill);
  });

  app.patch('/api/compliance-checks/:checkId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(complianceCheckUpdateSchema, req.body, res);
    if (!body) return;
    const check = store().complianceChecks.find(item => item.id === req.params.checkId && item.centerId === req.user!.centerId);
    if (!check) return res.status(404).json({ error: 'not_found', message: 'Checklist item not found.' });
    check.status = body.status;
    check.lastChecked = today();
    broadcast('data:updated', { type: 'compliance_check', id: check.id });
    return res.json(check);
  });

  // Checklists start empty for a new center: load the standard items, add
  // the center's own, and remove what doesn't apply.
  app.post('/api/compliance-checks', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(complianceCheckCreateSchema, req.body, res);
    if (!body) return;
    const checks = store().complianceChecks;
    if (checks.filter(item => item.category === body.category).length >= 100) return res.status(409).json({ error: 'too_many', message: 'A checklist can hold up to 100 items.' });
    const check: ComplianceCheck = { id: uid('check'), centerId: req.user!.centerId, category: body.category, item: body.item, status: 'pending', lastChecked: '' };
    checks.push(check);
    broadcast('data:updated', { type: 'compliance_check', id: check.id });
    return res.status(201).json(check);
  });

  app.post('/api/compliance-checks/standard', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(standardChecklistSchema, req.body, res);
    if (!body) return;
    const checks = store().complianceChecks;
    const have = new Set(checks.filter(item => item.category === body.category).map(item => item.item.toLowerCase()));
    const added: ComplianceCheck[] = STANDARD_CHECKLISTS[body.category]
      .filter(item => !have.has(item.toLowerCase()))
      .map(item => ({ id: uid('check'), centerId: req.user!.centerId, category: body.category, item, status: 'pending', lastChecked: '' }));
    checks.push(...added);
    if (added.length) broadcast('data:updated', { type: 'compliance_check', count: added.length });
    return res.status(added.length ? 201 : 200).json({ added });
  });

  app.delete('/api/compliance-checks/:checkId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const checks = store().complianceChecks;
    const index = checks.findIndex(item => item.id === req.params.checkId && item.centerId === req.user!.centerId);
    if (index < 0) return res.status(404).json({ error: 'not_found', message: 'Checklist item not found.' });
    const [removed] = checks.splice(index, 1);
    broadcast('data:updated', { type: 'compliance_check', id: removed!.id });
    return res.json({ removed: req.params.checkId ?? req.params.claimId });
  });

  registerCacfpRoutes(app, broadcast);

  app.post('/api/time-clock/clock-in', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const open = store().timeEntries.find(entry => entry.userId === req.user!.id && !entry.clockOut);
    if (open) return res.status(409).json({ error: 'conflict', message: 'You are already on the clock — clock out first.' });
    const entry: TimeEntry = { id: uid('time'), centerId: req.user!.centerId, userId: req.user!.id, date: today(), clockIn: new Date().toISOString() };
    store().timeEntries.push(entry);
    broadcast('data:updated', { type: 'time_entry', id: entry.id });
    return res.status(201).json(entry);
  });

  app.post('/api/time-clock/clock-out', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const open = store().timeEntries.find(entry => entry.userId === req.user!.id && !entry.clockOut);
    if (!open) return res.status(409).json({ error: 'conflict', message: 'You are not clocked in right now.' });
    open.clockOut = new Date().toISOString();
    broadcast('data:updated', { type: 'time_entry', id: open.id });
    return res.json(open);
  });

  // Admin corrections: add a missed shift or remove a bad punch.
  app.post('/api/time-clock/entries', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(timeEntrySchema, req.body, res);
    if (!body) return;
    const member = store().users.find(user => user.id === body.userId && user.centerId === req.user!.centerId && user.role !== 'parent');
    if (!member) return res.status(404).json({ error: 'not_found', message: 'Team member not found.' });
    const entry: TimeEntry = { id: uid('time'), centerId: req.user!.centerId, userId: member.id, date: body.clockIn.slice(0, 10), clockIn: body.clockIn, clockOut: body.clockOut };
    store().timeEntries.push(entry);
    broadcast('data:updated', { type: 'time_entry', id: entry.id });
    return res.status(201).json(entry);
  });

  app.delete('/api/time-clock/entries/:entryId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const entries = store().timeEntries;
    const index = entries.findIndex(entry => entry.id === req.params.entryId && entry.centerId === req.user!.centerId);
    if (index < 0) return res.status(404).json({ error: 'not_found', message: 'Time entry not found.' });
    const [removed] = entries.splice(index, 1);
    broadcast('data:updated', { type: 'time_entry', id: removed!.id });
    return res.json(removed);
  });

  app.post('/api/classrooms', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(classroomCreateSchema, req.body, res);
    if (!body) return;
    const palette = ['#f2789f', '#14b8a6', '#5a8dee', '#8b5cf6', '#f59e0b', '#22c55e'];
    const room: Classroom = { id: uid('room'), centerId: req.user!.centerId, teacherIds: [], color: body.color ?? palette[store().classrooms.length % palette.length]!, ...body };
    store().classrooms.push(room);
    broadcast('data:updated', { type: 'classroom', id: room.id });
    return res.status(201).json(room);
  });

  app.patch('/api/classrooms/:classroomId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(classroomUpdateSchema, req.body, res);
    if (!body) return;
    const room = store().classrooms.find(item => item.id === req.params.classroomId && item.centerId === req.user!.centerId);
    if (!room) return res.status(404).json({ error: 'not_found', message: 'Classroom not found.' });
    Object.assign(room, body);
    broadcast('data:updated', { type: 'classroom', id: room.id });
    return res.json(room);
  });

  app.post('/api/billing/run-weekly', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const { week, created } = runWeeklyBilling(req.user!.centerId);
    if (created.length) broadcast('invoice:updated', { generated: created.length });
    return res.json({ week, created: created.length });
  });

  app.patch('/api/center', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parseBody(centerSchema, req.body, res);
    if (!body) return;
    Object.assign(store().center, body);
    broadcast('data:updated', { type: 'center', id: store().center.id });
    return res.json(store().center);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found', message: 'That route does not exist.' }));
  app.use(identityErrors);
  app.use(storageErrors);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(error);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong. Please try again.' });
  });
  return { app };
}
