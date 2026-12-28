import type { Express, Response } from 'express';
import { z } from 'zod';
import type { CacfpAuditEntry, CacfpClaim, CacfpException, CacfpExpense, CacfpMenu, CacfpProfile, CacfpServiceLog, CacfpServing, CacfpSettings, CacfpTask, ClaimMoney, ClaimStatus, ClaimVersion } from '@compass/shared';
import { CACFP_SERVICE_IDS, calculateClaim, cacfpSettingsOf, CLAIM_STATUS_LABEL, daysInMonthOf, EXPENSE_CATEGORIES, FLAG_TEXT, isValidTimeZone, MEAL_COMPONENTS, mayActOnClaims, ohioStarterTasks, OVERRIDABLE_FLAGS, serviceInfo, type CacfpContext } from '@compass/shared';
import { uid } from './accounts';
import { allow, authenticate, type AuthRequest } from './auth';
import { store, today } from './store';

// The CACFP module: per-child meal roster at service time, the site's program
// settings, children's CACFP enrollment and eligibility (directors only),
// menus, the food program's own ledger, renewals, and monthly claims with
// certified snapshots. Every change lands in an append-only audit history.

type Broadcast = (event: string, payload: unknown) => void;
type User = NonNullable<AuthRequest['user']>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-08-15.');
const optionalDate = z.union([isoDate, z.literal('')]).optional();
const clock = z.string().regex(/^\d{2}:\d{2}$/, 'Use a time like 11:30.');
const service = z.enum(CACFP_SERVICE_IDS);
const reason = z.string().trim().max(300).optional();

const settingsSchema = z.object({
  timeZone: z.string().max(60).refine(isValidTimeZone, 'Pick a time zone from the list.').optional(),
  siteId: z.string().trim().max(60).optional(), state: z.string().trim().min(2).max(2).optional(),
  programType: z.enum(['center', 'at_risk', 'outside_school_hours', 'head_start', 'family_home']).optional(),
  ownership: z.enum(['nonprofit', 'for_profit', 'public']).optional(), participation: z.enum(['direct', 'sponsored']).optional(),
  sponsorName: z.string().trim().max(120).optional(), programIds: z.string().trim().max(160).optional(),
  agreementStart: optionalDate, agreementEnd: optionalDate,
  operatingDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  closedDates: z.array(isoDate).max(400).optional(),
  approvedServices: z.array(z.object({ service, start: clock, end: clock })).max(6).optional(),
  claimingMethod: z.enum(['actual', 'percentages', 'blended']).optional(),
  claimingPercentages: z.object({ free: z.number().min(0).max(100), reduced: z.number().min(0).max(100), paid: z.number().min(0).max(100) }).optional(),
  percentageRounding: z.enum(['round_meals', 'round_amount']).optional(),
  blendedRates: z.object({ breakfast: z.number().int().min(0).max(5000), lunch: z.number().int().min(0).max(5000), snack: z.number().int().min(0).max(5000) }).optional(),
  rateRegion: z.enum(['contiguous', 'alaska', 'hawaii']).optional(),
  sponsorCutoffDay: z.number().int().min(0).max(31).optional(),
  filingDeadlineDays: z.number().int().min(1).max(365).optional(),
  requireEnrollmentForm: z.boolean().optional(),
  claimPreparerIds: z.array(z.string().max(80)).max(50).optional(),
  financialReviewerIds: z.array(z.string().max(80)).max(50).optional(),
  sourceNote: z.string().trim().max(300).optional(), effectiveFrom: optionalDate,
});
const servingSchema = z.object({ date: isoDate, service, classroomId: z.string().min(1).max(80), childIds: z.array(z.string().min(1).max(80)).min(1).max(200), served: z.boolean(), reason });
const serviceLogSchema = z.object({ date: isoDate, service, classroomId: z.string().min(1).max(80), adultCount: z.number().int().min(0).max(100), status: z.enum(['served', 'canceled']), cancelReason: reason, reason });
const exceptionSchema = z.object({ servingId: z.string().min(1).max(120), flag: z.enum(OVERRIDABLE_FLAGS as [typeof OVERRIDABLE_FLAGS[number], ...typeof OVERRIDABLE_FLAGS]), explanation: z.string().trim().min(10, 'Explain what happened in a sentence.').max(500) });
const profileSchema = z.object({
  enrollmentFormDate: optionalDate, effectiveDate: optionalDate, expiresOn: optionalDate,
  category: z.enum(['free', 'reduced', 'paid', 'pending']), determinationDate: optionalDate,
  certifiedBy: z.string().trim().max(80).optional(), titleXX: z.boolean(), documentId: z.string().max(120).optional(),
  infantFeeding: z.string().trim().max(500).optional(), accommodations: z.string().trim().max(500).optional(), notes: z.string().trim().max(500).optional(), reason,
});
const menuSchema = z.object({
  date: isoDate, service, ageGroup: z.string().trim().max(40).optional(), planned: z.string().trim().max(400), served: z.string().trim().max(400).optional(),
  components: z.array(z.enum(MEAL_COMPONENTS)).max(5), substitutions: z.string().trim().max(400).optional(), documentation: z.string().trim().max(400).optional(),
});
const expenseSchema = z.object({
  date: isoDate, kind: z.enum(['expense', 'income']), category: z.enum([...EXPENSE_CATEGORIES, 'program_income']), vendor: z.string().trim().min(1).max(120),
  amount: z.number().int().min(1).max(100_000_000), allocationPercent: z.number().min(0).max(100), receiptDocumentId: z.string().max(120).optional(),
  review: z.enum(['pending', 'allowable', 'not_allowable']).optional(), notes: z.string().trim().max(500).optional(),
});
const taskSchema = z.object({
  title: z.string().trim().min(1).max(160), kind: z.enum(['agreement', 'application', 'license', 'inspection', 'training', 'civil_rights', 'claim', 'other']),
  dueDate: isoDate, owner: z.string().trim().max(80), completedOn: optionalDate, evidenceDocumentId: z.string().max(120).optional(),
  evidence: z.string().trim().max(300).optional(), notes: z.string().trim().max(500).optional(), repeatsYearly: z.boolean(),
});
const claimCreateSchema = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/, 'Use a month like 2026-12.') });
const claimNotesSchema = z.object({ notes: z.string().trim().max(1000).optional(), adjustments: z.string().trim().max(1000).optional() });
const certifySchema = z.object({ acknowledgeWarnings: z.boolean().optional(), reason });
const money = z.object({ amount: z.number().int().min(0).max(100_000_000), date: isoDate, reference: z.string().trim().min(1, 'Add the confirmation or reference number.').max(80), notes: z.string().trim().max(500).optional() });
const statusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('needs_correction'), reason: z.string().trim().min(3).max(300) }),
  z.object({ status: z.literal('submitted') }).merge(money.partial({ amount: true })),
  z.object({ status: z.literal('approved'), adjustments: z.string().trim().max(1000).optional() }).merge(money),
  z.object({ status: z.literal('denied'), date: isoDate, reference: z.string().trim().min(1).max(80), notes: z.string().trim().max(500).optional() }),
  z.object({ status: z.literal('paid') }).merge(money),
]);
const reviseSchema = z.object({ reason: z.string().trim().min(5, 'Say why the claim is being revised.').max(300) });

function parse<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | undefined {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0]?.message;
    res.status(400).json({ error: 'invalid_request', message: first && !first.startsWith('Expected') && !first.startsWith('Invalid') ? first : 'Please check the highlighted information.', details: parsed.error.flatten() });
    return undefined;
  }
  return parsed.data;
}

const blankToUndefined = <T extends Record<string, unknown>>(value: T): T => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, item === '' ? undefined : item])) as T;
const nameOf = (childId: string) => { const child = store().children.find(item => item.id === childId); return child ? `${child.firstName} ${child.lastName}` : childId; };

export function cacfpContext(): CacfpContext {
  const data = store();
  return {
    settings: cacfpSettingsOf(data.center), today: today(), capacity: data.center.capacity,
    children: data.children, profiles: data.cacfpProfiles, servings: data.cacfpServings, serviceLogs: data.cacfpServiceLogs,
    exceptions: data.cacfpExceptions, menus: data.cacfpMenus, attendanceLog: data.attendanceLog,
  };
}

/** Appends to the audit history. Entries are never edited or removed. */
export function audit(user: User, entry: Omit<CacfpAuditEntry, 'id' | 'centerId' | 'at' | 'userId' | 'userName'>) {
  store().cacfpAudit.push({ id: uid('audit'), centerId: user.centerId, at: new Date().toISOString(), userId: user.id, userName: user.name, ...entry });
}

/** A month whose claim a director has certified or sent: changes to its records need a reason. */
const lockedMonth = (date: string) => store().cacfpClaims.some(claim => claim.month === date.slice(0, 7) && claim.status !== 'draft' && claim.status !== 'needs_correction' && (claim.versions?.length ?? 0) > 0);

function needsReason(date: string, given: string | undefined, res: Response): boolean {
  if (given?.trim()) return false;
  if (lockedMonth(date)) { res.status(400).json({ error: 'reason_required', message: 'This month’s claim is already certified. Say why you are changing its records.' }); return true; }
  if (date < today()) { res.status(400).json({ error: 'reason_required', message: 'Changes to an earlier day need a short reason.' }); return true; }
  return false;
}

const inRoom = (user: User, classroomId: string) => user.role === 'admin' || user.classroomIds.includes(classroomId);

/** The figure a claim shows as its amount: what was paid, approved, submitted or certified, whichever is latest. */
function officialAmount(claim: CacfpClaim): number {
  const paid = (claim.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0);
  if (claim.status === 'paid') return paid;
  if (claim.approved && claim.status === 'approved') return claim.approved.amount;
  if (claim.status === 'denied') return 0;
  if (claim.submitted) return claim.submitted.amount;
  return claim.versions?.at(-1)?.calculation.total ?? claim.amount;
}

export function registerCacfpRoutes(app: Express, broadcast: Broadcast) {
  const changed = (type: string, id: string) => broadcast('data:updated', { type, id });

  // ---- Settings ----
  app.put('/api/cacfp/settings', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(settingsSchema, req.body, res);
    if (!body) return;
    const center = store().center;
    const before = { timeZone: center.timeZone, ...cacfpSettingsOf(center) };
    const { timeZone, ...rest } = blankToUndefined(body);
    if (timeZone) center.timeZone = timeZone;
    if (rest.closedDates) rest.closedDates = [...new Set(rest.closedDates)].sort();
    if (rest.operatingDays) rest.operatingDays = [...new Set(rest.operatingDays)].sort();
    const next: Partial<CacfpSettings> = { ...(center.cacfp ?? {}), ...rest, updatedBy: req.user!.name, updatedAt: new Date().toISOString() };
    if (body.agreementStart === '') delete next.agreementStart;
    if (body.agreementEnd === '') delete next.agreementEnd;
    center.cacfp = next;
    audit(req.user!, { entity: 'settings', entityId: center.id, action: 'update', summary: 'CACFP site settings changed', before, after: { timeZone: center.timeZone, ...cacfpSettingsOf(center) } });
    changed('center', center.id);
    return res.json({ timeZone: center.timeZone, cacfp: cacfpSettingsOf(center) });
  });

  // ---- Meal roster: a teacher marks each child served at service time ----
  app.post('/api/cacfp/servings', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const body = parse(servingSchema, req.body, res);
    if (!body) return;
    const user = req.user!;
    if (!inRoom(user, body.classroomId)) return res.status(403).json({ error: 'forbidden', message: 'You can record meals only for your own classrooms.' });
    if (body.date > today()) return res.status(400).json({ error: 'future_date', message: `Meals can’t be recorded ahead of today (${today()} at the site).` });
    if (needsReason(body.date, body.reason, res)) return;
    const data = store();
    const created: CacfpServing[] = [];
    const removed: string[] = [];
    const duplicates: { childId: string; classroomId: string; recordedBy: string }[] = [];
    for (const childId of [...new Set(body.childIds)]) {
      const child = data.children.find(item => item.id === childId);
      if (!child) return res.status(404).json({ error: 'not_found', message: 'One of those children is not enrolled here.' });
      if (body.served && child.classroomId !== body.classroomId) return res.status(400).json({ error: 'wrong_classroom', message: `${nameOf(childId)} is in another classroom.` });
      const existing = data.cacfpServings.filter(item => item.childId === childId && item.date === body.date && item.service === body.service);
      if (body.served) {
        if (existing.length) { duplicates.push({ childId, classroomId: existing[0]!.classroomId, recordedBy: existing[0]!.recordedBy }); continue; }
        const serving: CacfpServing = { id: uid('serving'), centerId: user.centerId, date: body.date, service: body.service, childId, classroomId: body.classroomId, recordedById: user.id, recordedBy: user.name, recordedAt: new Date().toISOString() };
        data.cacfpServings.push(serving);
        created.push(serving);
        audit(user, { entity: 'serving', entityId: serving.id, action: 'create', summary: `${serviceInfo(body.service).label} ${body.date} · ${nameOf(childId)} marked served`, after: serving, reason: body.reason });
      } else {
        for (const serving of existing.filter(item => item.classroomId === body.classroomId)) {
          data.cacfpServings.splice(data.cacfpServings.indexOf(serving), 1);
          data.cacfpExceptions = data.cacfpExceptions.filter(item => item.servingId !== serving.id);
          removed.push(serving.id);
          audit(user, { entity: 'serving', entityId: serving.id, action: 'delete', summary: `${serviceInfo(body.service).label} ${body.date} · ${nameOf(childId)} unmarked`, before: serving, reason: body.reason });
        }
      }
    }
    changed('cacfp_serving', `${body.date}-${body.service}`);
    return res.json({ created, removed, duplicates: duplicates.map(item => ({ ...item, message: `${nameOf(item.childId)} is already marked served for ${serviceInfo(body.service).label.toLowerCase()} (by ${item.recordedBy}).` })) });
  });

  app.put('/api/cacfp/service-logs', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const body = parse(serviceLogSchema, req.body, res);
    if (!body) return;
    const user = req.user!;
    if (!inRoom(user, body.classroomId)) return res.status(403).json({ error: 'forbidden', message: 'You can record meals only for your own classrooms.' });
    if (body.date > today()) return res.status(400).json({ error: 'future_date', message: 'Meal services can’t be recorded ahead of today.' });
    if (body.status === 'canceled' && !body.cancelReason?.trim()) return res.status(400).json({ error: 'reason_required', message: 'Say why the meal service was canceled.' });
    if (needsReason(body.date, body.reason, res)) return;
    const logs = store().cacfpServiceLogs;
    const existing = logs.find(log => log.date === body.date && log.service === body.service && log.classroomId === body.classroomId);
    const before = existing ? { ...existing } : undefined;
    const log: CacfpServiceLog = { id: existing?.id ?? uid('service-log'), centerId: user.centerId, date: body.date, service: body.service, classroomId: body.classroomId, adultCount: body.adultCount, status: body.status, cancelReason: body.status === 'canceled' ? body.cancelReason : undefined, recordedBy: user.name, updatedAt: new Date().toISOString() };
    if (existing) Object.assign(existing, log); else logs.push(log);
    audit(user, { entity: 'service_log', entityId: log.id, action: existing ? 'update' : 'create', summary: `${serviceInfo(body.service).label} ${body.date} · ${body.status === 'canceled' ? `canceled (${body.cancelReason})` : `${body.adultCount} adult meals`}`, before, after: log, reason: body.reason });
    changed('cacfp_service_log', log.id);
    return res.json(log);
  });

  // ---- Exceptions: a director documents why a flagged serving should be claimed ----
  app.post('/api/cacfp/exceptions', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(exceptionSchema, req.body, res);
    if (!body) return;
    const data = store();
    const serving = data.cacfpServings.find(item => item.id === body.servingId);
    if (!serving) return res.status(404).json({ error: 'not_found', message: 'That meal record no longer exists.' });
    const exception: CacfpException = { id: uid('exception'), centerId: req.user!.centerId, servingId: serving.id, childId: serving.childId, date: serving.date, service: serving.service, flag: body.flag, explanation: body.explanation, approvedBy: req.user!.name, approvedById: req.user!.id, approvedAt: new Date().toISOString() };
    data.cacfpExceptions = data.cacfpExceptions.filter(item => !(item.servingId === serving.id && item.flag === body.flag));
    data.cacfpExceptions.push(exception);
    audit(req.user!, { entity: 'exception', entityId: exception.id, action: 'create', summary: `Exception approved: ${nameOf(serving.childId)} ${serviceInfo(serving.service).label} ${serving.date} (${FLAG_TEXT[body.flag]})`, after: exception, reason: body.explanation });
    changed('cacfp_exception', exception.id);
    return res.status(201).json(exception);
  });

  app.delete('/api/cacfp/exceptions/:id', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const data = store();
    const exception = data.cacfpExceptions.find(item => item.id === req.params.id);
    if (!exception) return res.status(404).json({ error: 'not_found', message: 'Exception not found.' });
    data.cacfpExceptions.splice(data.cacfpExceptions.indexOf(exception), 1);
    audit(req.user!, { entity: 'exception', entityId: exception.id, action: 'delete', summary: `Exception withdrawn: ${nameOf(exception.childId)} ${serviceInfo(exception.service).label} ${exception.date}`, before: exception, reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : undefined });
    changed('cacfp_exception', exception.id);
    return res.json({ removed: exception.id });
  });

  // ---- Child CACFP enrollment and eligibility (directors only) ----
  app.put('/api/cacfp/profiles/:childId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(profileSchema, req.body, res);
    if (!body) return;
    const data = store();
    const childId = String(req.params.childId);
    if (!data.children.some(child => child.id === childId)) return res.status(404).json({ error: 'not_found', message: 'Child not found.' });
    const existing = data.cacfpProfiles.find(item => item.childId === childId);
    if (existing && existing.category !== body.category && !body.reason?.trim() && existing.determinationDate) return res.status(400).json({ error: 'reason_required', message: 'Changing an eligibility category needs a reason (new application, correction, …).' });
    const { reason: why, ...fields } = blankToUndefined(body);
    const profile: CacfpProfile = { id: existing?.id ?? uid('cacfp-profile'), centerId: req.user!.centerId, childId, ...fields, updatedBy: req.user!.name, updatedAt: new Date().toISOString() };
    const before = existing ? { ...existing } : undefined;
    if (existing) { for (const key of Object.keys(existing)) delete (existing as unknown as Record<string, unknown>)[key]; Object.assign(existing, profile); } else data.cacfpProfiles.push(profile);
    audit(req.user!, { entity: 'profile', entityId: profile.id, action: existing ? 'update' : 'create', summary: `CACFP record for ${nameOf(childId)} ${existing ? 'updated' : 'added'}`, before, after: profile, reason: why });
    changed('cacfp_profile', profile.id);
    return res.json(profile);
  });

  // ---- Menus ----
  app.put('/api/cacfp/menus', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const body = parse(menuSchema, req.body, res);
    if (!body) return;
    const menus = store().cacfpMenus;
    const ageGroup = body.ageGroup || undefined;
    const existing = menus.find(menu => menu.date === body.date && menu.service === body.service && (menu.ageGroup || undefined) === ageGroup);
    if (req.user!.role === 'teacher' && body.date > today()) return res.status(403).json({ error: 'forbidden', message: 'Directors plan upcoming menus. You can record what was actually served.' });
    const menu: CacfpMenu = { id: existing?.id ?? uid('menu'), centerId: req.user!.centerId, ...body, ageGroup, served: body.served || undefined, updatedBy: req.user!.name, updatedAt: new Date().toISOString() };
    const before = existing ? { ...existing } : undefined;
    if (existing) Object.assign(existing, menu); else menus.push(menu);
    audit(req.user!, { entity: 'menu', entityId: menu.id, action: existing ? 'update' : 'create', summary: `Menu ${serviceInfo(body.service).label} ${body.date}${ageGroup ? ` (${ageGroup})` : ''} saved`, before, after: menu });
    changed('cacfp_menu', menu.id);
    return res.json(menu);
  });

  app.delete('/api/cacfp/menus/:id', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const menus = store().cacfpMenus;
    const menu = menus.find(item => item.id === req.params.id);
    if (!menu) return res.status(404).json({ error: 'not_found', message: 'Menu not found.' });
    if (menu.served && menu.date <= today()) return res.status(409).json({ error: 'menu_served', message: 'A menu that records what was served is part of the claim’s evidence. Correct it instead of removing it.' });
    menus.splice(menus.indexOf(menu), 1);
    audit(req.user!, { entity: 'menu', entityId: menu.id, action: 'delete', summary: `Planned menu ${serviceInfo(menu.service).label} ${menu.date} removed`, before: menu });
    changed('cacfp_menu', menu.id);
    return res.json({ removed: menu.id });
  });

  // ---- Food program ledger ----
  const financial = (req: AuthRequest, res: Response) => {
    if (mayActOnClaims(cacfpSettingsOf(store().center), req.user!, 'financial')) return true;
    res.status(403).json({ error: 'forbidden', message: 'Only the directors named as financial reviewers in CACFP settings can do this.' });
    return false;
  };
  app.post('/api/cacfp/expenses', authenticate, allow('admin'), (req: AuthRequest, res) => {
    if (!financial(req, res)) return;
    const body = parse(expenseSchema, req.body, res);
    if (!body) return;
    const expense: CacfpExpense = { id: uid('expense'), centerId: req.user!.centerId, ...body, review: body.review ?? 'pending', recordedBy: req.user!.name, updatedAt: new Date().toISOString() };
    store().cacfpExpenses.push(expense);
    audit(req.user!, { entity: 'expense', entityId: expense.id, action: 'create', summary: `${expense.kind === 'income' ? 'Income' : 'Expense'} ${expense.vendor} $${(expense.amount / 100).toFixed(2)} recorded`, after: expense });
    changed('cacfp_expense', expense.id);
    return res.status(201).json(expense);
  });
  app.patch('/api/cacfp/expenses/:id', authenticate, allow('admin'), (req: AuthRequest, res) => {
    if (!financial(req, res)) return;
    const body = parse(expenseSchema.partial().extend({ reason }), req.body, res);
    if (!body) return;
    const expense = store().cacfpExpenses.find(item => item.id === req.params.id);
    if (!expense) return res.status(404).json({ error: 'not_found', message: 'Ledger entry not found.' });
    const before = { ...expense };
    const { reason: why, ...fields } = body;
    Object.assign(expense, fields, { updatedAt: new Date().toISOString() });
    audit(req.user!, { entity: 'expense', entityId: expense.id, action: 'update', summary: `Ledger entry ${expense.vendor} updated`, before, after: { ...expense }, reason: why });
    changed('cacfp_expense', expense.id);
    return res.json(expense);
  });
  app.delete('/api/cacfp/expenses/:id', authenticate, allow('admin'), (req: AuthRequest, res) => {
    if (!financial(req, res)) return;
    const why = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (!why) return res.status(400).json({ error: 'reason_required', message: 'Say why this ledger entry is being removed.' });
    const list = store().cacfpExpenses;
    const expense = list.find(item => item.id === req.params.id);
    if (!expense) return res.status(404).json({ error: 'not_found', message: 'Ledger entry not found.' });
    list.splice(list.indexOf(expense), 1);
    audit(req.user!, { entity: 'expense', entityId: expense.id, action: 'delete', summary: `Ledger entry ${expense.vendor} removed`, before: expense, reason: why });
    changed('cacfp_expense', expense.id);
    return res.json({ removed: expense.id });
  });

  // ---- Renewals and compliance ----
  app.post('/api/cacfp/tasks', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(taskSchema, req.body, res);
    if (!body) return;
    const task: CacfpTask = { id: uid('cacfp-task'), centerId: req.user!.centerId, ...blankToUndefined(body) };
    store().cacfpTasks.push(task);
    audit(req.user!, { entity: 'task', entityId: task.id, action: 'create', summary: `Renewal item "${task.title}" added (due ${task.dueDate})`, after: task });
    changed('cacfp_task', task.id);
    return res.status(201).json(task);
  });
  app.post('/api/cacfp/tasks/starter', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const data = store();
    const now = today();
    const year = Number(now.slice(0, 4)) + (now.slice(5) > '10-15' ? 1 : 0);
    const added: CacfpTask[] = [];
    for (const item of ohioStarterTasks(year)) {
      if (data.cacfpTasks.some(task => task.title === item.title && !task.completedOn)) continue;
      const task: CacfpTask = { ...item, id: uid('cacfp-task'), centerId: req.user!.centerId };
      data.cacfpTasks.push(task);
      added.push(task);
    }
    if (added.length) audit(req.user!, { entity: 'task', entityId: 'starter', action: 'create', summary: `Ohio starter checklist added (${added.length} items)`, after: added });
    changed('cacfp_task', 'starter');
    return res.status(201).json({ added });
  });
  app.patch('/api/cacfp/tasks/:id', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(taskSchema.partial(), req.body, res);
    if (!body) return;
    const data = store();
    const task = data.cacfpTasks.find(item => item.id === req.params.id);
    if (!task) return res.status(404).json({ error: 'not_found', message: 'Renewal item not found.' });
    const before = { ...task };
    const fields = blankToUndefined(body);
    Object.assign(task, fields);
    if (body.completedOn === '') delete task.completedOn;
    let next: CacfpTask | undefined;
    // Completing a yearly item lines up next year's.
    if (task.completedOn && !before.completedOn && task.repeatsYearly) {
      const dueDate = `${Number(task.dueDate.slice(0, 4)) + 1}${task.dueDate.slice(4)}`;
      if (!data.cacfpTasks.some(item => item.title === task.title && item.dueDate === dueDate)) {
        next = { ...task, id: uid('cacfp-task'), dueDate, completedOn: undefined, evidence: undefined, evidenceDocumentId: undefined };
        data.cacfpTasks.push(next);
      }
    }
    audit(req.user!, { entity: 'task', entityId: task.id, action: 'update', summary: `Renewal item "${task.title}" ${task.completedOn && !before.completedOn ? 'completed' : 'updated'}`, before, after: { ...task } });
    changed('cacfp_task', task.id);
    return res.json({ task, next });
  });
  app.delete('/api/cacfp/tasks/:id', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const list = store().cacfpTasks;
    const task = list.find(item => item.id === req.params.id);
    if (!task) return res.status(404).json({ error: 'not_found', message: 'Renewal item not found.' });
    list.splice(list.indexOf(task), 1);
    audit(req.user!, { entity: 'task', entityId: task.id, action: 'delete', summary: `Renewal item "${task.title}" removed`, before: task });
    changed('cacfp_task', task.id);
    return res.json({ removed: task.id });
  });

  // ---- Monthly claims ----
  const findClaim = (req: AuthRequest, res: Response) => {
    const claim = store().cacfpClaims.find(item => item.id === req.params.claimId && item.centerId === req.user!.centerId);
    if (!claim) res.status(404).json({ error: 'not_found', message: 'Claim not found.' });
    return claim;
  };
  const wrongStep = (res: Response, claim: CacfpClaim, action: string) =>
    res.status(409).json({ error: 'wrong_status', message: `A claim that is ${CLAIM_STATUS_LABEL[claim.status].toLowerCase()} can’t be ${action}.` });

  app.post('/api/cacfp-claims', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(claimCreateSchema, req.body, res);
    if (!body) return;
    const data = store();
    if (data.cacfpClaims.some(claim => claim.month === body.month)) return res.status(409).json({ error: 'claim_exists', message: 'There is already a claim for that month.' });
    if (body.month > today().slice(0, 7)) return res.status(400).json({ error: 'future_month', message: 'A claim can start once its month begins.' });
    const rosterDays = new Set(data.cacfpServings.filter(item => item.date.startsWith(body.month)).map(item => item.date)).size;
    const legacyDays = new Set(data.meals.filter(meal => meal.date.startsWith(body.month)).map(meal => meal.date)).size;
    const claim: CacfpClaim = { id: uid('claim'), centerId: req.user!.centerId, month: body.month, status: 'draft', amount: 0, daysSubmitted: rosterDays || legacyDays, daysInMonth: daysInMonthOf(body.month), revision: 1, versions: [], payments: [] };
    data.cacfpClaims.push(claim);
    data.cacfpClaims.sort((a, b) => b.month.localeCompare(a.month));
    audit(req.user!, { entity: 'claim', entityId: claim.id, action: 'create', summary: `Claim for ${body.month} started` });
    changed('cacfp_claim', claim.id);
    return res.status(201).json(claim);
  });

  // Notes only. Status moves through the review steps below, never by editing.
  app.patch('/api/cacfp-claims/:claimId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    if (req.body && typeof req.body === 'object' && ('status' in req.body || 'amount' in req.body)) return res.status(409).json({ error: 'use_review', message: 'Claim status and amounts change through the claim review steps, with a reference for each.' });
    const body = parse(claimNotesSchema, req.body, res);
    if (!body) return;
    const claim = findClaim(req, res);
    if (!claim) return;
    const before = { notes: claim.notes, adjustments: claim.adjustments };
    Object.assign(claim, body);
    audit(req.user!, { entity: 'claim', entityId: claim.id, action: 'update', summary: `Claim ${claim.month} notes edited`, before, after: body });
    changed('cacfp_claim', claim.id);
    return res.json(claim);
  });

  app.post('/api/cacfp-claims/:claimId/certify', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(certifySchema, req.body ?? {}, res);
    if (!body) return;
    const claim = findClaim(req, res);
    if (!claim) return;
    const settings = cacfpSettingsOf(store().center);
    if (!mayActOnClaims(settings, req.user!, 'certify')) return res.status(403).json({ error: 'forbidden', message: 'Only the directors named as claim preparers in CACFP settings can certify claims.' });
    if (claim.status !== 'draft' && claim.status !== 'needs_correction') return wrongStep(res, claim, 'certified again');
    if (`${claim.month}-${String(daysInMonthOf(claim.month)).padStart(2, '0')}` >= today()) return res.status(409).json({ error: 'month_open', message: 'A claim can be certified once its month has ended. Until then it stays an internal draft.' });
    const calculation = calculateClaim(claim.month, cacfpContext());
    if (calculation.problems.some(problem => problem.startsWith('No USDA rate') || problem.startsWith('Only ordinary'))) return res.status(409).json({ error: 'cannot_calculate', message: calculation.problems.join(' ') });
    const warnings = calculation.missingServices.length + calculation.excludedTotal + Object.values(calculation.warningsByReason).reduce((sum, count) => sum + (count ?? 0), 0);
    if (warnings && !body.acknowledgeWarnings) {
      return res.status(409).json({ error: 'review_warnings', message: `Review the month first: ${calculation.missingServices.length} meal services were never recorded, ${calculation.excludedTotal} meals are excluded, and ${calculation.warningsByReason.menu_missing ?? 0} services have no actual menu.`, calculation });
    }
    const version: ClaimVersion = { revision: claim.revision ?? 1, certifiedBy: req.user!.name, certifiedById: req.user!.id, certifiedAt: new Date().toISOString(), reason: body.reason, warningsAcknowledged: Boolean(warnings), calculation };
    claim.versions = [...(claim.versions ?? []), version];
    claim.status = 'ready';
    claim.amount = calculation.total;
    claim.daysSubmitted = calculation.daysRecorded;
    audit(req.user!, { entity: 'claim', entityId: claim.id, action: 'certify', summary: `Claim ${claim.month} revision ${version.revision} certified for internal records: estimate $${(calculation.total / 100).toFixed(2)}`, after: { total: calculation.total, rateScheduleId: calculation.rateScheduleId, method: calculation.method }, reason: body.reason });
    changed('cacfp_claim', claim.id);
    return res.json(claim);
  });

  app.post('/api/cacfp-claims/:claimId/status', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(statusSchema, req.body, res);
    if (!body) return;
    const claim = findClaim(req, res);
    if (!claim) return;
    const settings = cacfpSettingsOf(store().center);
    const user = req.user!;
    const stamp = { recordedBy: user.name, recordedAt: new Date().toISOString() };
    const before: ClaimStatus = claim.status;
    if (body.status === 'needs_correction') {
      if (claim.status !== 'ready') return wrongStep(res, claim, 'sent back for correction');
      claim.status = 'needs_correction';
    } else if (body.status === 'submitted') {
      if (claim.status !== 'ready') return wrongStep(res, claim, 'marked submitted');
      if (!body.reference || !body.date) return res.status(400).json({ error: 'evidence_required', message: 'Add the date and the confirmation or reference number from the state or sponsor.' });
      const certified = claim.versions?.at(-1)?.calculation.total ?? claim.amount;
      claim.submitted = { amount: body.amount ?? certified, date: body.date, reference: body.reference, notes: body.notes, ...stamp };
      claim.status = 'submitted';
    } else if (body.status === 'approved') {
      if (claim.status !== 'submitted') return wrongStep(res, claim, 'marked approved');
      claim.approved = { amount: body.amount, date: body.date, reference: body.reference, notes: body.notes, ...stamp };
      if (body.adjustments) claim.adjustments = body.adjustments;
      claim.status = 'approved';
    } else if (body.status === 'denied') {
      if (claim.status !== 'submitted') return wrongStep(res, claim, 'marked denied');
      claim.denied = { date: body.date, reference: body.reference, notes: body.notes, ...stamp };
      claim.status = 'denied';
    } else {
      if (!mayActOnClaims(settings, user, 'financial')) return res.status(403).json({ error: 'forbidden', message: 'Only the directors named as financial reviewers in CACFP settings can record payments.' });
      if (claim.status !== 'approved' && claim.status !== 'paid') return wrongStep(res, claim, 'paid');
      const payment: ClaimMoney = { amount: body.amount, date: body.date, reference: body.reference, notes: body.notes, ...stamp };
      claim.payments = [...(claim.payments ?? []), payment];
      claim.status = 'paid';
    }
    claim.amount = officialAmount(claim);
    audit(user, { entity: 'claim', entityId: claim.id, action: 'status', summary: `Claim ${claim.month}: ${CLAIM_STATUS_LABEL[before]} → ${CLAIM_STATUS_LABEL[claim.status]}${'reference' in body && body.reference ? ` (ref ${body.reference})` : ''}`, before: before, after: body, reason: 'reason' in body ? body.reason : undefined });
    changed('cacfp_claim', claim.id);
    return res.json(claim);
  });

  // A correction after the claim left the center: a new revision, with every earlier version and outcome kept.
  app.post('/api/cacfp-claims/:claimId/revise', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const body = parse(reviseSchema, req.body, res);
    if (!body) return;
    const claim = findClaim(req, res);
    if (!claim) return;
    if (!['submitted', 'approved', 'denied', 'paid'].includes(claim.status)) return wrongStep(res, claim, 'revised');
    const last = claim.versions?.at(-1);
    if (last) last.outcome = { status: claim.status, submitted: claim.submitted, approved: claim.approved, denied: claim.denied, revisedBy: req.user!.name, revisedAt: new Date().toISOString(), reason: body.reason };
    delete claim.submitted; delete claim.approved; delete claim.denied;
    claim.revision = (claim.revision ?? 1) + 1;
    claim.status = 'draft';
    claim.amount = officialAmount(claim);
    audit(req.user!, { entity: 'claim', entityId: claim.id, action: 'revise', summary: `Claim ${claim.month} revision ${claim.revision} started`, reason: body.reason });
    changed('cacfp_claim', claim.id);
    return res.json(claim);
  });

  app.delete('/api/cacfp-claims/:claimId', authenticate, allow('admin'), (req: AuthRequest, res) => {
    const claims = store().cacfpClaims;
    const claim = findClaim(req, res);
    if (!claim) return;
    if (claim.status !== 'draft' || (claim.versions?.length ?? 0) > 0) return res.status(409).json({ error: 'claim_submitted', message: 'Only a draft claim that was never certified can be removed.' });
    claims.splice(claims.indexOf(claim), 1);
    audit(req.user!, { entity: 'claim', entityId: claim.id, action: 'delete', summary: `Draft claim ${claim.month} removed` });
    changed('cacfp_claim', claim.id);
    return res.json({ removed: claim.id });
  });
}
