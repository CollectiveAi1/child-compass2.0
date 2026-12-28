// CACFP (Child and Adult Care Food Program) recordkeeping and claim
// preparation for ordinary child care centers.
//
// Everything here is pure: the API and the web app both call it, so the
// estimate a director sees is the one the server snapshots when a claim is
// certified. This is claim preparation, not a certification of compliance:
// official claims are still filed with the state agency or sponsor (in Ohio,
// through CRRS), and every rule here should be checked against the site's
// sponsor/state agreement before production use.

export const DEFAULT_TIME_ZONE = 'America/New_York';

/** The calendar date (YYYY-MM-DD) it is right now at the site, never the viewer's or the server's. */
export function siteToday(timeZone: string = DEFAULT_TIME_ZONE, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
}

/** The local clock time (HH:MM, 24-hour) at the site. */
export function siteClock(timeZone: string = DEFAULT_TIME_ZONE, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  } catch {
    return now.toISOString().slice(11, 16);
  }
}

export function isValidTimeZone(timeZone: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone }); return true; } catch { return false; }
}

export const US_TIME_ZONES: { id: string; label: string }[] = [
  { id: 'America/New_York', label: 'Eastern (New York, Columbus)' },
  { id: 'America/Chicago', label: 'Central (Chicago)' },
  { id: 'America/Denver', label: 'Mountain (Denver)' },
  { id: 'America/Phoenix', label: 'Mountain, no DST (Phoenix)' },
  { id: 'America/Los_Angeles', label: 'Pacific (Los Angeles)' },
  { id: 'America/Anchorage', label: 'Alaska (Anchorage)' },
  { id: 'Pacific/Honolulu', label: 'Hawaii (Honolulu)' },
  { id: 'America/Puerto_Rico', label: 'Atlantic (Puerto Rico)' },
];

// ---- Meal services ----

export type CacfpService = 'breakfast' | 'am_snack' | 'lunch' | 'pm_snack' | 'supper' | 'evening_snack';
export type RateType = 'breakfast' | 'lunch' | 'snack';
export type EligibilityCategory = 'free' | 'reduced' | 'paid';

export const CACFP_SERVICES: { id: CacfpService; label: string; kind: 'meal' | 'snack'; rateType: RateType }[] = [
  { id: 'breakfast', label: 'Breakfast', kind: 'meal', rateType: 'breakfast' },
  { id: 'am_snack', label: 'AM snack', kind: 'snack', rateType: 'snack' },
  { id: 'lunch', label: 'Lunch', kind: 'meal', rateType: 'lunch' },
  { id: 'pm_snack', label: 'PM snack', kind: 'snack', rateType: 'snack' },
  { id: 'supper', label: 'Supper', kind: 'meal', rateType: 'lunch' },
  { id: 'evening_snack', label: 'Evening snack', kind: 'snack', rateType: 'snack' },
];
export const CACFP_SERVICE_IDS = CACFP_SERVICES.map(service => service.id) as [CacfpService, ...CacfpService[]];
export const serviceInfo = (id: CacfpService) => CACFP_SERVICES.find(service => service.id === id)!;
export const RATE_TYPE_LABEL: Record<RateType, string> = { breakfast: 'Breakfast', lunch: 'Lunch / supper', snack: 'Snack' };
export const CATEGORY_LABEL: Record<EligibilityCategory, string> = { free: 'Free', reduced: 'Reduced-price', paid: 'Paid' };

// ---- Site settings ----

export type ClaimingMethod = 'actual' | 'percentages' | 'blended';
export type RateRegion = 'contiguous' | 'alaska' | 'hawaii';

export interface ApprovedService { service: CacfpService; start: string; end: string }

export interface CacfpSettings {
  /** The site's ID with the state agency or sponsor. */
  siteId?: string;
  state: string;
  /** Only ordinary child care centers are calculated today; other types need their own rules. */
  programType: 'center' | 'at_risk' | 'outside_school_hours' | 'head_start' | 'family_home';
  ownership: 'nonprofit' | 'for_profit' | 'public';
  participation: 'direct' | 'sponsored';
  sponsorName?: string;
  /** Program identifiers such as the Ohio IRN or agreement number. */
  programIds?: string;
  agreementStart?: string;
  agreementEnd?: string;
  /** 0 = Sunday … 6 = Saturday. */
  operatingDays: number[];
  /** Holidays and other closed days. */
  closedDates: string[];
  approvedServices: ApprovedService[];
  claimingMethod: ClaimingMethod;
  /** Percent of meals per category, as the state approved them (claiming percentage method). */
  claimingPercentages?: Record<EligibilityCategory, number>;
  /** How the state rounds the percentage method: whole meals per category, or the dollar amount. */
  percentageRounding?: 'round_meals' | 'round_amount';
  /** Cents per meal, as the state approved them (blended rate method). */
  blendedRates?: Record<RateType, number>;
  rateRegion: RateRegion;
  /** Day of the month after the claim month by which the sponsor wants it, if earlier than the federal deadline. */
  sponsorCutoffDay?: number;
  /** Days after month end for an original claim (60 under federal rules). */
  filingDeadlineDays: number;
  /** Claim only children with a CACFP enrollment form on file. */
  requireEnrollmentForm: boolean;
  /** Directors who may certify claims; empty means every director. */
  claimPreparerIds: string[];
  /** Directors who may record payments and expenses; empty means every director. */
  financialReviewerIds: string[];
  /** Where the settings came from (agreement, sponsor letter), and since when they apply. */
  sourceNote?: string;
  effectiveFrom?: string;
  updatedBy?: string;
  updatedAt?: string;
}

export const DEFAULT_CACFP_SETTINGS: CacfpSettings = {
  state: 'OH', programType: 'center', ownership: 'nonprofit', participation: 'direct',
  operatingDays: [1, 2, 3, 4, 5], closedDates: [],
  approvedServices: [
    { service: 'breakfast', start: '07:30', end: '08:30' },
    { service: 'lunch', start: '11:30', end: '12:30' },
    { service: 'pm_snack', start: '15:00', end: '15:30' },
  ],
  claimingMethod: 'actual', percentageRounding: 'round_meals', rateRegion: 'contiguous',
  filingDeadlineDays: 60, requireEnrollmentForm: true, claimPreparerIds: [], financialReviewerIds: [],
};

export function cacfpSettingsOf(center: { cacfp?: Partial<CacfpSettings> }): CacfpSettings {
  return { ...DEFAULT_CACFP_SETTINGS, ...(center.cacfp ?? {}) };
}

/** What teachers and families may see of the settings: when meals are served, never how claims are paid. */
export function publicCacfpSettings(settings: CacfpSettings): Partial<CacfpSettings> {
  return { operatingDays: settings.operatingDays, closedDates: settings.closedDates, approvedServices: settings.approvedServices, programType: settings.programType };
}

/** Whether a director may certify claims (or, with 'financial', record payments and expenses). */
export function mayActOnClaims(settings: CacfpSettings, user: { id: string; role: string }, duty: 'certify' | 'financial'): boolean {
  if (user.role !== 'admin') return false;
  const list = duty === 'certify' ? settings.claimPreparerIds : settings.financialReviewerIds;
  return !list.length || list.includes(user.id);
}

// ---- Records ----

/** One child marked as actually served one meal service, at service time. */
export interface CacfpServing {
  id: string;
  centerId: string;
  date: string;
  service: CacfpService;
  childId: string;
  classroomId: string;
  recordedById: string;
  recordedBy: string;
  /** When it was marked (UTC). The service date above is the site's local date. */
  recordedAt: string;
}

/** A classroom's meal service on one day: adult meals (never claimed), and whether it was canceled. */
export interface CacfpServiceLog {
  id: string;
  centerId: string;
  date: string;
  service: CacfpService;
  classroomId: string;
  adultCount: number;
  status: 'served' | 'canceled';
  cancelReason?: string;
  recordedBy: string;
  updatedAt: string;
}

/** A director's documented approval to claim a serving that a rule flagged (e.g. attendance not marked). */
export interface CacfpException {
  id: string;
  centerId: string;
  servingId: string;
  childId: string;
  date: string;
  service: CacfpService;
  flag: CacfpFlagCode;
  explanation: string;
  approvedBy: string;
  approvedById: string;
  approvedAt: string;
}

/** A child's CACFP enrollment and income-eligibility record. Directors only. */
export interface CacfpProfile {
  id: string;
  centerId: string;
  childId: string;
  enrollmentFormDate?: string;
  effectiveDate?: string;
  /** When the enrollment or eligibility runs out and must be renewed. */
  expiresOn?: string;
  category: EligibilityCategory | 'pending';
  determinationDate?: string;
  certifiedBy?: string;
  titleXX: boolean;
  /** A file in the center's Files with the signed form or income application. */
  documentId?: string;
  infantFeeding?: string;
  accommodations?: string;
  notes?: string;
  updatedBy: string;
  updatedAt: string;
}

export const MEAL_COMPONENTS = ['milk', 'fruit', 'vegetable', 'grain', 'meat_alternate'] as const;
export type MealComponent = typeof MEAL_COMPONENTS[number];
export const COMPONENT_LABEL: Record<MealComponent, string> = { milk: 'Milk', fruit: 'Fruit', vegetable: 'Vegetable', grain: 'Grain', meat_alternate: 'Meat / alternate' };

export interface CacfpMenu {
  id: string;
  centerId: string;
  date: string;
  service: CacfpService;
  /** e.g. "1–2 years", "3–5 years"; empty for the whole site. */
  ageGroup?: string;
  planned: string;
  served?: string;
  /** Components actually served. */
  components: MealComponent[];
  substitutions?: string;
  /** Nutrition labels, CN labels or product formulation statements on file. */
  documentation?: string;
  updatedBy: string;
  updatedAt: string;
}

export const EXPENSE_CATEGORIES = ['food', 'milk', 'labor', 'supplies', 'contracted_meals', 'equipment', 'other'] as const;
export type ExpenseCategory = typeof EXPENSE_CATEGORIES[number];
export const EXPENSE_LABEL: Record<ExpenseCategory, string> = { food: 'Food', milk: 'Milk', labor: 'Food service labor', supplies: 'Supplies', contracted_meals: 'Contracted meals', equipment: 'Equipment', other: 'Other' };

/** One line of the food program's own ledger, kept apart from tuition. */
export interface CacfpExpense {
  id: string;
  centerId: string;
  date: string;
  kind: 'expense' | 'income';
  category: ExpenseCategory | 'program_income';
  vendor: string;
  amount: number;
  /** Share of a mixed cost charged to the food program, in percent. */
  allocationPercent: number;
  receiptDocumentId?: string;
  /** Recording an expense never makes it allowable; a reviewer decides. */
  review: 'pending' | 'allowable' | 'not_allowable';
  notes?: string;
  recordedBy: string;
  updatedAt: string;
}

export type CacfpTaskKind = 'agreement' | 'application' | 'license' | 'inspection' | 'training' | 'civil_rights' | 'claim' | 'other';
export const TASK_KIND_LABEL: Record<CacfpTaskKind, string> = { agreement: 'Agreement', application: 'Annual application', license: 'License', inspection: 'Inspection', training: 'Staff training', civil_rights: 'Civil rights training', claim: 'Claim deadline', other: 'Other' };

/** A renewal, training or deadline the program has to keep up with. */
export interface CacfpTask {
  id: string;
  centerId: string;
  title: string;
  kind: CacfpTaskKind;
  dueDate: string;
  owner: string;
  completedOn?: string;
  /** Proof of completion: a file in Files, or a note. */
  evidenceDocumentId?: string;
  evidence?: string;
  notes?: string;
  repeatsYearly: boolean;
}

export interface CacfpAuditEntry {
  id: string;
  centerId: string;
  at: string;
  userId: string;
  userName: string;
  entity: 'settings' | 'serving' | 'service_log' | 'exception' | 'profile' | 'menu' | 'expense' | 'task' | 'claim';
  entityId: string;
  action: 'create' | 'update' | 'delete' | 'certify' | 'status' | 'revise';
  /** One line a director can read, e.g. "Lunch · Mia Johnson unmarked". */
  summary: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
}

// ---- Claims ----

export type ClaimStatus = 'draft' | 'needs_correction' | 'ready' | 'submitted' | 'approved' | 'denied' | 'paid';
export const CLAIM_STATUS_LABEL: Record<ClaimStatus, string> = {
  draft: 'Internal draft', needs_correction: 'Needs correction', ready: 'Ready for submission', submitted: 'Submitted externally',
  approved: 'Approved', denied: 'Denied', paid: 'Paid',
};

export interface ClaimMoney { amount: number; date: string; reference: string; notes?: string; recordedBy: string; recordedAt: string }

/** The calculation as it stood when a director certified it. Never changed afterwards. */
export interface ClaimVersion {
  revision: number;
  certifiedBy: string;
  certifiedById: string;
  certifiedAt: string;
  reason?: string;
  warningsAcknowledged: boolean;
  calculation: ClaimCalculation;
  /** What became of this version outside the center, kept when a later revision replaced it. */
  outcome?: { status: ClaimStatus; submitted?: ClaimMoney; approved?: ClaimMoney; denied?: Omit<ClaimMoney, 'amount'>; revisedBy: string; revisedAt: string; reason: string };
}

export interface CacfpClaimRecord {
  /** 1 for the original claim; each correction after submission adds one. */
  revision?: number;
  versions?: ClaimVersion[];
  submitted?: ClaimMoney;
  approved?: ClaimMoney;
  denied?: Omit<ClaimMoney, 'amount'>;
  payments?: ClaimMoney[];
  adjustments?: string;
  notes?: string;
}

// ---- Rates ----

export interface RateSchedule {
  id: string;
  label: string;
  effectiveFrom: string;
  effectiveTo: string;
  source: string;
  /** Cents per meal. */
  rates: Record<RateRegion, Record<RateType, Record<EligibilityCategory, number>>>;
}

// USDA national average payment rates for child care centers. Federal rates
// change each July 1. Cash-in-lieu of USDA Foods is announced separately and
// is not included in these estimates.
export const RATE_SCHEDULES: RateSchedule[] = [
  {
    id: 'usda-centers-2025-26', label: 'USDA centers, July 2025 – June 2026', effectiveFrom: '2025-07-01', effectiveTo: '2026-06-30',
    source: 'USDA FNS notice, Federal Register July 24, 2025 (CACFP national average payment rates)',
    rates: {
      contiguous: { breakfast: { free: 246, reduced: 216, paid: 40 }, lunch: { free: 460, reduced: 420, paid: 44 }, snack: { free: 126, reduced: 63, paid: 11 } },
      alaska: { breakfast: { free: 395, reduced: 365, paid: 62 }, lunch: { free: 745, reduced: 705, paid: 71 }, snack: { free: 204, reduced: 102, paid: 18 } },
      hawaii: { breakfast: { free: 318, reduced: 288, paid: 51 }, lunch: { free: 598, reduced: 558, paid: 57 }, snack: { free: 164, reduced: 82, paid: 15 } },
    },
  },
  {
    id: 'usda-centers-2026-27', label: 'USDA centers, July 2026 – June 2027', effectiveFrom: '2026-07-01', effectiveTo: '2027-06-30',
    source: 'USDA FNS notice, Federal Register July 27, 2026 (FR Doc. 2026-15071)',
    rates: {
      contiguous: { breakfast: { free: 254, reduced: 224, paid: 42 }, lunch: { free: 476, reduced: 436, paid: 45 }, snack: { free: 130, reduced: 65, paid: 12 } },
      alaska: { breakfast: { free: 409, reduced: 379, paid: 64 }, lunch: { free: 772, reduced: 732, paid: 74 }, snack: { free: 212, reduced: 106, paid: 19 } },
      hawaii: { breakfast: { free: 329, reduced: 299, paid: 52 }, lunch: { free: 619, reduced: 579, paid: 59 }, snack: { free: 170, reduced: 85, paid: 15 } },
    },
  },
];

/** The rate schedule in effect on a day (claims use the claim month's first day). */
export function rateScheduleFor(date: string, schedules: RateSchedule[] = RATE_SCHEDULES): RateSchedule | undefined {
  return schedules.find(schedule => schedule.effectiveFrom <= date && date <= schedule.effectiveTo);
}

/** A rate shown as dollars, e.g. 476 → "$4.76". */
export const rateLabel = (cents: number) => `$${(cents / 100).toFixed(2)}`;

// ---- Dates ----

export function daysInMonthOf(month: string): number {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year!, monthNumber!, 0)).getUTCDate();
}

export function datesInMonth(month: string): string[] {
  return Array.from({ length: daysInMonthOf(month) }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
}

export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

function addDays(date: string, days: number): string {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** The last day an original claim for the month can be filed, and the sponsor's earlier cutoff if it has one. */
export function claimDeadlines(month: string, settings: Pick<CacfpSettings, 'filingDeadlineDays' | 'sponsorCutoffDay'>): { federal: string; sponsor?: string; due: string } {
  const monthEnd = `${month}-${String(daysInMonthOf(month)).padStart(2, '0')}`;
  const federal = addDays(monthEnd, settings.filingDeadlineDays || 60);
  let sponsor: string | undefined;
  if (settings.sponsorCutoffDay) {
    const next = addDays(monthEnd, 1).slice(0, 7);
    sponsor = `${next}-${String(Math.min(settings.sponsorCutoffDay, daysInMonthOf(next))).padStart(2, '0')}`;
  }
  return { federal, sponsor, due: sponsor && sponsor < federal ? sponsor : federal };
}

/** Whether the site serves meals that day under its settings. */
export function isOperatingDay(date: string, settings: Pick<CacfpSettings, 'operatingDays' | 'closedDates'>): boolean {
  return settings.operatingDays.includes(weekdayOf(date)) && !settings.closedDates.includes(date);
}

// ---- Validation ----

export type CacfpFlagCode =
  | 'no_child' | 'no_attendance' | 'duplicate' | 'unapproved_service' | 'closed_day' | 'outside_agreement'
  | 'no_enrollment' | 'enrollment_expired' | 'daily_limit' | 'service_canceled' | 'future_date' | 'menu_missing';

export const FLAG_TEXT: Record<CacfpFlagCode, string> = {
  no_child: 'Child is no longer enrolled at the center',
  no_attendance: 'Child is not marked present that day',
  duplicate: 'Child is marked twice for this service',
  unapproved_service: 'Meal service is not one of the site’s approved services',
  closed_day: 'Site is closed or not approved to serve that day',
  outside_agreement: 'Date is outside the CACFP agreement period',
  no_enrollment: 'No CACFP enrollment form on file',
  enrollment_expired: 'CACFP enrollment had expired',
  daily_limit: 'Over the daily limit (2 meals + 1 snack, or 1 meal + 2 snacks)',
  service_canceled: 'Meal service was recorded as canceled',
  future_date: 'Date is after today at the site',
  menu_missing: 'No actual menu recorded for this service',
};

/** Flags that a director can approve as an exception, with an explanation. */
export const OVERRIDABLE_FLAGS: CacfpFlagCode[] = ['no_attendance', 'closed_day'];

export interface ServingCheck {
  serving: CacfpServing;
  claimable: boolean;
  /** Why it is excluded from the claim. */
  excluded: CacfpFlagCode[];
  /** Kept in the claim, but worth fixing (e.g. menu missing). */
  warnings: CacfpFlagCode[];
  exception?: CacfpException;
  category: EligibilityCategory;
}

export interface CacfpContext {
  settings: CacfpSettings;
  today: string;
  capacity: number;
  children: { id: string; classroomId: string; firstName: string; lastName: string }[];
  profiles: CacfpProfile[];
  servings: CacfpServing[];
  serviceLogs: CacfpServiceLog[];
  exceptions: CacfpException[];
  menus: CacfpMenu[];
  attendanceLog: { childId: string; date: string; status: string }[];
}

const SERVICE_ORDER = CACFP_SERVICE_IDS;

/** The child's eligibility category on a day. Without a current determination a child is claimed as paid, never assumed free. */
export function categoryOn(profile: CacfpProfile | undefined, date: string): EligibilityCategory {
  if (!profile) return 'paid';
  if (profile.titleXX) return 'free';
  if (profile.category === 'pending') return 'paid';
  if (profile.determinationDate && profile.determinationDate > date) return 'paid';
  if (profile.expiresOn && profile.expiresOn < date) return 'paid';
  return profile.category;
}

function enrollmentFlag(profile: CacfpProfile | undefined, date: string): CacfpFlagCode | undefined {
  if (!profile?.enrollmentFormDate) return 'no_enrollment';
  const start = profile.effectiveDate || profile.enrollmentFormDate;
  if (start > date) return 'no_enrollment';
  if (profile.expiresOn && profile.expiresOn < date) return 'enrollment_expired';
  return undefined;
}

/** Highest-reimbursing set of a child's services on one day that fits the daily limit. */
function bestDailySet(services: CacfpService[]): Set<CacfpService> {
  const value: Record<RateType, number> = { lunch: 3, breakfast: 2, snack: 1 };
  let best: CacfpService[] = [];
  let bestValue = -1;
  for (let mask = 0; mask < 1 << services.length; mask++) {
    const chosen = services.filter((_, index) => mask & (1 << index));
    const meals = chosen.filter(id => serviceInfo(id).kind === 'meal').length;
    const snacks = chosen.length - meals;
    if (!((meals <= 2 && snacks <= 1) || (meals <= 1 && snacks <= 2))) continue;
    const total = chosen.reduce((sum, id) => sum + value[serviceInfo(id).rateType], 0);
    if (total > bestValue) { best = chosen; bestValue = total; }
  }
  return new Set(best);
}

/** Checks every serving against the site's rules. Excluded servings stay on record; they just are not claimed. */
export function checkServings(context: CacfpContext, servings: CacfpServing[] = context.servings): ServingCheck[] {
  const { settings } = context;
  const approved = new Set(settings.approvedServices.map(item => item.service));
  const children = new Map(context.children.map(child => [child.id, child]));
  const profiles = new Map(context.profiles.map(profile => [profile.childId, profile]));
  const present = new Set(context.attendanceLog.filter(entry => entry.status === 'present').map(entry => `${entry.childId}|${entry.date}`));
  const canceled = new Set(context.serviceLogs.filter(log => log.status === 'canceled').map(log => `${log.date}|${log.service}|${log.classroomId}`));
  const menus = new Set(context.menus.filter(menu => (menu.served ?? '').trim()).map(menu => `${menu.date}|${menu.service}`));
  const exceptions = new Map(context.exceptions.map(item => [item.servingId, item]));
  const seen = new Set<string>();
  const sorted = [...servings].sort((a, b) => a.date.localeCompare(b.date) || SERVICE_ORDER.indexOf(a.service) - SERVICE_ORDER.indexOf(b.service) || a.recordedAt.localeCompare(b.recordedAt));
  const checks: ServingCheck[] = sorted.map(serving => {
    const excluded: CacfpFlagCode[] = [];
    const warnings: CacfpFlagCode[] = [];
    const exception = exceptions.get(serving.id);
    const key = `${serving.childId}|${serving.date}|${serving.service}`;
    if (seen.has(key)) excluded.push('duplicate'); else seen.add(key);
    if (!children.has(serving.childId)) excluded.push('no_child');
    if (serving.date > context.today) excluded.push('future_date');
    if (!approved.has(serving.service)) excluded.push('unapproved_service');
    if (!isOperatingDay(serving.date, settings) && exception?.flag !== 'closed_day') excluded.push('closed_day');
    if ((settings.agreementStart && serving.date < settings.agreementStart) || (settings.agreementEnd && serving.date > settings.agreementEnd)) excluded.push('outside_agreement');
    if (!present.has(`${serving.childId}|${serving.date}`) && exception?.flag !== 'no_attendance') excluded.push('no_attendance');
    if (canceled.has(`${serving.date}|${serving.service}|${serving.classroomId}`)) excluded.push('service_canceled');
    if (settings.requireEnrollmentForm) { const flag = enrollmentFlag(profiles.get(serving.childId), serving.date); if (flag) excluded.push(flag); }
    if (!menus.has(`${serving.date}|${serving.service}`)) warnings.push('menu_missing');
    return { serving, claimable: !excluded.length, excluded, warnings, exception, category: categoryOn(profiles.get(serving.childId), serving.date) };
  });
  // Daily limit across classrooms and services, applied to what is otherwise claimable.
  const byChildDay = new Map<string, ServingCheck[]>();
  for (const check of checks) {
    if (!check.claimable) continue;
    const key = `${check.serving.childId}|${check.serving.date}`;
    byChildDay.set(key, [...(byChildDay.get(key) ?? []), check]);
  }
  for (const group of byChildDay.values()) {
    if (group.length <= 1) continue;
    const keep = bestDailySet(group.map(check => check.serving.service));
    for (const check of group) if (!keep.has(check.serving.service)) { check.excluded.push('daily_limit'); check.claimable = false; }
  }
  return checks;
}

// ---- Claim calculation ----

export interface ClaimRow {
  rateType: RateType;
  counts: Record<EligibilityCategory, number>;
  excluded: number;
  rates: Record<EligibilityCategory, number>;
  /** Cents. */
  amount: number;
  /** For the percentage or blended methods: how the amount was worked out. */
  method: string;
}

export interface ClaimDay {
  date: string;
  operating: boolean;
  present: number;
  claimable: Record<RateType, number>;
  excluded: number;
  adults: number;
  missing: CacfpService[];
}

export interface ClaimCalculation {
  month: string;
  calculatedAt: string;
  method: ClaimingMethod;
  rateScheduleId?: string;
  rateScheduleLabel?: string;
  rateRegion: RateRegion;
  rows: ClaimRow[];
  /** Cents. 0 when no rate schedule covers the month or a for-profit site misses the 25% test. */
  total: number;
  operatingDays: number;
  daysRecorded: number;
  averageDailyAttendance: number;
  enrolled: number;
  eligibility: Record<EligibilityCategory, number>;
  adults: number;
  excludedTotal: number;
  excludedByReason: Partial<Record<CacfpFlagCode, number>>;
  warningsByReason: Partial<Record<CacfpFlagCode, number>>;
  missingServices: { date: string; service: CacfpService; classroomId: string }[];
  forProfit?: { eligible: number; base: number; percent: number; qualifies: boolean };
  deadlines: { federal: string; sponsor?: string; due: string };
  days: ClaimDay[];
  problems: string[];
  note: string;
}

const emptyCounts = (): Record<EligibilityCategory, number> => ({ free: 0, reduced: 0, paid: 0 });

/** The month's claim estimate. The same inputs and rate schedule always give the same result. */
export function calculateClaim(month: string, context: CacfpContext, schedules: RateSchedule[] = RATE_SCHEDULES, now: Date = new Date()): ClaimCalculation {
  const { settings } = context;
  const monthServings = context.servings.filter(serving => serving.date.startsWith(month));
  const checks = checkServings(context, monthServings);
  const schedule = rateScheduleFor(`${month}-01`, schedules);
  const problems: string[] = [];
  if (settings.programType !== 'center') problems.push('Only ordinary child care centers are calculated. Set up this program type’s rules with your sponsor before claiming.');
  if (!schedule) problems.push(`No USDA rate schedule is loaded for ${month}.`);

  const counts: Record<RateType, Record<EligibilityCategory, number>> = { breakfast: emptyCounts(), lunch: emptyCounts(), snack: emptyCounts() };
  const excludedByType: Record<RateType, number> = { breakfast: 0, lunch: 0, snack: 0 };
  const excludedByReason: Partial<Record<CacfpFlagCode, number>> = {};
  const warningsByReason: Partial<Record<CacfpFlagCode, number>> = {};
  for (const check of checks) {
    const type = serviceInfo(check.serving.service).rateType;
    if (check.claimable) counts[type][check.category] += 1; else excludedByType[type] += 1;
    for (const flag of check.excluded) excludedByReason[flag] = (excludedByReason[flag] ?? 0) + 1;
    for (const flag of check.warnings) warningsByReason[flag] = (warningsByReason[flag] ?? 0) + 1;
  }

  const rows: ClaimRow[] = (['breakfast', 'lunch', 'snack'] as RateType[]).map(rateType => {
    const rates = schedule?.rates[settings.rateRegion][rateType] ?? emptyCounts();
    const c = counts[rateType];
    const totalMeals = c.free + c.reduced + c.paid;
    let amount = 0;
    let method = 'Eligible meals in each category × that category’s rate.';
    let shown = c;
    if (settings.claimingMethod === 'actual') {
      amount = c.free * rates.free + c.reduced * rates.reduced + c.paid * rates.paid;
    } else if (settings.claimingMethod === 'percentages') {
      const pct = settings.claimingPercentages ?? { free: 0, reduced: 0, paid: 100 };
      if (Math.round(pct.free + pct.reduced + pct.paid) !== 100) problems.push('Claiming percentages do not add up to 100%.');
      if ((settings.percentageRounding ?? 'round_meals') === 'round_meals') {
        const free = Math.round(totalMeals * pct.free / 100);
        const reduced = Math.round(totalMeals * pct.reduced / 100);
        shown = { free, reduced, paid: Math.max(totalMeals - free - reduced, 0) };
        amount = shown.free * rates.free + shown.reduced * rates.reduced + shown.paid * rates.paid;
        method = `${totalMeals} meals split by the approved percentages (${pct.free}% / ${pct.reduced}% / ${pct.paid}%), rounded to whole meals, paid gets the remainder.`;
      } else {
        amount = Math.round(totalMeals * (pct.free * rates.free + pct.reduced * rates.reduced + pct.paid * rates.paid) / 100);
        method = `${totalMeals} meals × the approved percentages (${pct.free}% / ${pct.reduced}% / ${pct.paid}%) × rates, rounded to the cent.`;
        shown = c;
      }
    } else {
      const blended = settings.blendedRates?.[rateType] ?? 0;
      if (!settings.blendedRates) problems.push('No blended rates are set.');
      amount = totalMeals * blended;
      method = `${totalMeals} meals × the approved blended rate of ${rateLabel(blended)}.`;
    }
    return { rateType, counts: shown, excluded: excludedByType[rateType], rates, amount: schedule ? amount : 0, method };
  });

  // Days, attendance and the meal services nobody recorded.
  const today = context.today;
  const presentByDate = new Map<string, Set<string>>();
  for (const entry of context.attendanceLog) {
    if (entry.status !== 'present' || !entry.date.startsWith(month)) continue;
    if (!presentByDate.has(entry.date)) presentByDate.set(entry.date, new Set());
    presentByDate.get(entry.date)!.add(entry.childId);
  }
  const childRoom = new Map(context.children.map(child => [child.id, child.classroomId]));
  const missingServices: ClaimCalculation['missingServices'] = [];
  const days: ClaimDay[] = datesInMonth(month).filter(date => date <= today).map(date => {
    const operating = isOperatingDay(date, settings);
    const presentIds = presentByDate.get(date) ?? new Set<string>();
    const dayChecks = checks.filter(check => check.serving.date === date);
    const claimable: Record<RateType, number> = { breakfast: 0, lunch: 0, snack: 0 };
    for (const check of dayChecks) if (check.claimable) claimable[serviceInfo(check.serving.service).rateType] += 1;
    const adults = context.serviceLogs.filter(log => log.date === date && log.status === 'served').reduce((sum, log) => sum + log.adultCount, 0);
    const missing = new Set<CacfpService>();
    // Today is still under way, so only earlier days can be missing a service.
    if (operating && date < today) {
      const rooms = new Set([...presentIds].map(id => childRoom.get(id)).filter((id): id is string => Boolean(id)));
      for (const { service } of settings.approvedServices) {
        for (const room of rooms) {
          const recorded = dayChecks.some(check => check.serving.service === service && check.serving.classroomId === room)
            || context.serviceLogs.some(log => log.date === date && log.service === service && log.classroomId === room);
          if (!recorded) { missing.add(service); missingServices.push({ date, service, classroomId: room }); }
        }
      }
    }
    return { date, operating, present: presentIds.size, claimable, excluded: dayChecks.filter(check => !check.claimable).length, adults, missing: [...missing] };
  });
  const operatingDays = days.filter(day => day.operating).length;
  const recordedDays = days.filter(day => day.claimable.breakfast + day.claimable.lunch + day.claimable.snack > 0).length;
  const attendanceDays = days.filter(day => day.operating && day.present > 0);
  const averageDailyAttendance = attendanceDays.length ? Math.round(attendanceDays.reduce((sum, day) => sum + day.present, 0) / attendanceDays.length * 10) / 10 : 0;

  // Enrollment and eligibility for the month.
  const monthEnd = `${month}-${String(daysInMonthOf(month)).padStart(2, '0')}`;
  const enrolledProfiles = context.profiles.filter(profile => childRoom.has(profile.childId) && profile.enrollmentFormDate && (profile.effectiveDate || profile.enrollmentFormDate) <= monthEnd && (!profile.expiresOn || profile.expiresOn >= `${month}-01`));
  const eligibility = emptyCounts();
  for (const profile of enrolledProfiles) eligibility[categoryOn(profile, monthEnd < today ? monthEnd : today)] += 1;
  const enrolled = settings.requireEnrollmentForm ? enrolledProfiles.length : context.children.length;

  let total = rows.reduce((sum, row) => sum + row.amount, 0);
  let forProfit: ClaimCalculation['forProfit'];
  if (settings.ownership === 'for_profit') {
    const eligible = eligibility.free + eligibility.reduced;
    const base = Math.min(enrolled, context.capacity || enrolled);
    const percent = base ? Math.round(eligible / base * 1000) / 10 : 0;
    forProfit = { eligible, base, percent, qualifies: base > 0 && eligible / base >= 0.25 };
    if (!forProfit.qualifies) { problems.push(`For-profit centers need at least 25% of enrolled children (or licensed capacity, if lower) eligible for free or reduced-price meals. This month: ${percent}%.`); total = 0; }
  }
  if (!schedule) total = 0;

  return {
    month, calculatedAt: now.toISOString(), method: settings.claimingMethod,
    rateScheduleId: schedule?.id, rateScheduleLabel: schedule?.label, rateRegion: settings.rateRegion,
    rows, total, operatingDays, daysRecorded: recordedDays, averageDailyAttendance, enrolled, eligibility,
    adults: days.reduce((sum, day) => sum + day.adults, 0),
    excludedTotal: checks.filter(check => !check.claimable).length, excludedByReason, warningsByReason,
    missingServices, forProfit, deadlines: claimDeadlines(month, settings), days, problems,
    note: 'Estimate for claim preparation only. It leaves out any cash-in-lieu of USDA Foods, and the state agency or sponsor decides the official amount.',
  };
}

// ---- Menus ----

/** Components a meal pattern calls for. Snacks need two of the five. Infant meals follow their own pattern and are not checked here. */
export function missingComponents(service: CacfpService, components: MealComponent[]): string | undefined {
  const have = new Set(components);
  if (service === 'breakfast') {
    const lacking: string[] = [];
    if (!have.has('milk')) lacking.push('Milk');
    if (!have.has('fruit') && !have.has('vegetable')) lacking.push('Fruit or vegetable');
    if (!have.has('grain') && !have.has('meat_alternate')) lacking.push('Grain (or meat/alternate)');
    return lacking.length ? `Breakfast needs milk, a fruit or vegetable, and a grain (or meat/alternate in place of grain). Missing: ${lacking.join(', ')}.` : undefined;
  }
  if (serviceInfo(service).kind === 'meal') {
    const lacking = MEAL_COMPONENTS.filter(item => !have.has(item));
    return lacking.length ? `${serviceInfo(service).label} needs all five components. Missing: ${lacking.map(item => COMPONENT_LABEL[item]).join(', ')}.` : undefined;
  }
  return have.size >= 2 ? undefined : 'A snack needs two of the five components.';
}

// ---- Compliance ----

/** A starter list for Ohio centers. Dates follow Ohio's April 2026 policy; directors edit them to their own agreement. */
export function ohioStarterTasks(year: number): Omit<CacfpTask, 'id' | 'centerId'>[] {
  return [
    { title: 'Annual CRRS recertification (CACFP application)', kind: 'application', dueDate: `${year}-10-15`, owner: 'Director', repeatsYearly: true, notes: 'Ohio sponsors and centers recertify in CRRS by October 15 under the April 2026 policy.' },
    { title: 'Annual civil rights training for staff who handle CACFP', kind: 'civil_rights', dueDate: `${year}-10-01`, owner: 'Director', repeatsYearly: true },
    { title: 'Annual CACFP staff training (meal counts, meal pattern, recordkeeping)', kind: 'training', dueDate: `${year}-10-01`, owner: 'Director', repeatsYearly: true },
    { title: 'Collect new CACFP enrollment forms for every child', kind: 'other', dueDate: `${year}-10-01`, owner: 'Director', repeatsYearly: true, notes: 'Enrollment forms are renewed each year.' },
    { title: 'Collect new income eligibility applications', kind: 'other', dueDate: `${year}-10-01`, owner: 'Director', repeatsYearly: true },
    { title: 'Child care license renewal', kind: 'license', dueDate: `${year}-12-31`, owner: 'Director', repeatsYearly: false, notes: 'Set this to the date on your license.' },
  ];
}

/** Ohio keeps CACFP records for the current program year plus the three before it; longer during an open audit or review. */
export const RETENTION_NOTE = 'Keep CACFP records for the current program year plus the prior three years (Ohio), and longer while an audit or review is open.';
