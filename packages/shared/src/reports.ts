import { CLAIM_STATUS_LABEL, serviceInfo } from './cacfp';
import type { DashboardData, DrillType, MealType, User } from './index';
import { formatMoney } from './index';

// Professional's advanced reports. The API builds them from the center's
// records and answers 403 to a center whose plan doesn't include advanced
// reporting, so the Reports tab only displays what the server sent.
//
// Essentials' standard reports (attendance sheets, rosters, enrollment,
// tuition payments and balances, meal counts, staff records) stay in the web
// app: every plan has them.

/** A printable table: what every report in the app turns into. */
export interface ReportTable {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: (string | number)[][];
  footer?: string;
}

export interface AdvancedReportInfo {
  id: AdvancedReportId;
  name: string;
  description: string;
}

/** Professional's reports, in the order the Reports tab shows them. */
export const ADVANCED_REPORT_LIST = [
  { id: 'attendance-summary', name: 'Monthly & Annual Attendance', description: 'Days present per child for each month of the year, with yearly totals.' },
  { id: 'financial-performance', name: 'Financial Performance', description: 'Billed, collected and outstanding tuition by month, with the collection rate.' },
  { id: 'unpaid-balances', name: 'Tuition Collections & Unpaid Balances', description: 'Every family with an open balance, what is overdue and since when.' },
  { id: 'enrollment-trends', name: 'Enrollment Trends', description: 'Applications by month and stage, and children who started each month.' },
  { id: 'classroom-utilization', name: 'Classroom Capacity & Utilization', description: 'Enrolled and average daily attendance against each room’s capacity.' },
  { id: 'staff-compliance', name: 'Staff Credentials & Compliance', description: 'Every credential on file, what has expired and what expires in 30 days.' },
  { id: 'cacfp-detailed', name: 'Detailed CACFP Report', description: 'Meals by month and type, average daily participation, and claim status.' },
  { id: 'licensing-readiness', name: 'Licensing Readiness', description: 'Inspections, violations, corrective actions, drills, staff and child files in one review.' },
  { id: 'child-files', name: 'Child File Compliance', description: 'Immunizations, emergency contacts and physicals on file for every child.' },
  { id: 'management-summary', name: 'Management Performance Summary', description: 'Enrollment, attendance, collections, compliance and food program at a glance.' },
] as const satisfies readonly { id: string; name: string; description: string }[];

export type AdvancedReportId = typeof ADVANCED_REPORT_LIST[number]['id'];
export const ADVANCED_REPORTS: readonly AdvancedReportId[] = ADVANCED_REPORT_LIST.map(report => report.id);
export const isAdvancedReport = (id: string): id is AdvancedReportId => (ADVANCED_REPORTS as readonly string[]).includes(id);

/** What the advanced reports read: the director's view of the center. */
export type ReportSource = Pick<DashboardData,
  'center' | 'classrooms' | 'children' | 'invoices' | 'enrollments' | 'meals' | 'cacfpClaims' | 'attendanceLog' | 'staff'
  | 'inspections' | 'complaints' | 'violations' | 'correctiveActions' | 'drills' | 'complianceChecks'>
  & Partial<Pick<DashboardData, 'cacfpServings' | 'cacfpServiceLogs'>>;

// ---- Shared helpers (also used by the Licensing tab's on-screen status) ----

/** "December 23, 2026" from an ISO date or time. */
export function reportDate(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** "December 2026" from "2026-12". */
export function monthLabel(month: string): string {
  return new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function daysFromToday(iso: string, now = new Date()): number {
  return Math.ceil((new Date(`${iso.slice(0, 10)}T12:00:00`).getTime() - now.getTime()) / 86_400_000);
}

const isoDay = (now: Date) => now.toISOString().slice(0, 10);
const percent = (part: number, whole: number) => whole ? `${Math.round((part / whole) * 100)}%` : '—';
const childName = (child: { firstName: string; lastName: string }) => `${child.firstName} ${child.lastName}`;
const roomOf = (data: Pick<ReportSource, 'classrooms'>, id: string) => data.classrooms.find(room => room.id === id)?.name ?? '—';

// Drill cadence required by licensing: how many days may pass between drills.
export const DRILL_CADENCE: Record<DrillType, { label: string; everyDays: number }> = {
  fire: { label: 'Fire', everyDays: 31 },
  tornado: { label: 'Tornado', everyDays: 92 },
  lockdown: { label: 'Lockdown', everyDays: 92 },
  evacuation: { label: 'Evacuation', everyDays: 183 },
};

export const INSPECTION_TYPE_LABEL: Record<string, string> = { annual: 'Annual', renewal: 'Renewal', monitoring: 'Monitoring', follow_up: 'Follow-up', complaint: 'Complaint' };

export function drillStatus(data: Pick<ReportSource, 'drills'>, type: DrillType, now = new Date()): { last?: string; dueIn: number; overdue: boolean } {
  const last = data.drills.filter(drill => drill.type === type).map(drill => drill.date).sort().at(-1);
  if (!last) return { dueIn: 0, overdue: true };
  const dueIn = DRILL_CADENCE[type].everyDays + daysFromToday(last, now);
  return { last, dueIn, overdue: dueIn < 0 };
}

export function staffComplianceRows(data: Pick<ReportSource, 'staff'>, now = new Date()) {
  return data.staff.map((member: User) => {
    const credentials = member.credentials ?? [];
    const expired = credentials.filter(credential => daysFromToday(credential.expires, now) < 0);
    const expiring = credentials.filter(credential => daysFromToday(credential.expires, now) >= 0 && daysFromToday(credential.expires, now) <= 30);
    const status = expired.length ? 'action_needed' : expiring.length ? 'expiring' : 'compliant';
    return { member, credentials, expired, expiring, status };
  });
}

export function childComplianceRows(data: Pick<ReportSource, 'children'>) {
  return data.children.map(child => {
    const medical = child.medical;
    const immunizationsOk = !!medical?.immunizations.length && medical.immunizations.every(shot => shot.status === 'complete');
    const contactsOk = (medical?.emergencyContacts.length ?? 0) >= 1;
    const physicalOk = !!medical?.lastPhysical;
    const status = immunizationsOk && contactsOk && physicalOk ? 'compliant' : 'action_needed';
    return { child, immunizationsOk, contactsOk, physicalOk, status };
  });
}

// ---- The reports ----

function attendanceSummary(data: ReportSource, now: Date): ReportTable {
  const year = String(now.getUTCFullYear());
  const months = [...new Set(data.attendanceLog.filter(entry => entry.date.startsWith(year)).map(entry => entry.date.slice(0, 7)))].sort();
  const present = (childId: string, month: string) => data.attendanceLog.filter(entry => entry.childId === childId && entry.status === 'present' && entry.date.startsWith(month)).length;
  const rows = [...data.children]
    .sort((a, b) => roomOf(data, a.classroomId).localeCompare(roomOf(data, b.classroomId)) || a.lastName.localeCompare(b.lastName))
    .map(child => {
      const byMonth = months.map(month => present(child.id, month));
      return [childName(child), roomOf(data, child.classroomId), ...byMonth, byMonth.reduce((sum, days) => sum + days, 0)];
    });
  const openDays = new Set(data.attendanceLog.filter(entry => entry.date.startsWith(year)).map(entry => entry.date)).size;
  const totalPresent = data.attendanceLog.filter(entry => entry.date.startsWith(year) && entry.status === 'present').length;
  return {
    title: 'Monthly & Annual Attendance Summary', subtitle: `${year} · days present per child`,
    columns: ['Child', 'Classroom', ...months.map(month => monthLabel(month).split(' ')[0]!.slice(0, 3)), `${year} total`],
    rows,
    footer: `${totalPresent} child-days present over ${openDays} days with attendance taken${openDays && data.children.length ? ` · average ${(totalPresent / openDays).toFixed(1)} children a day` : ''}.`,
  };
}

function financialPerformance(data: ReportSource, now: Date): ReportTable {
  const today = isoDay(now);
  const months = [...new Set(data.invoices.map(invoice => invoice.dueDate.slice(0, 7)))].sort();
  const rows = months.map(month => {
    const invoices = data.invoices.filter(invoice => invoice.dueDate.startsWith(month));
    const billed = invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
    const collected = invoices.filter(invoice => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
    const overdue = invoices.filter(invoice => invoice.status !== 'paid' && invoice.dueDate < today).reduce((sum, invoice) => sum + invoice.amount, 0);
    return [monthLabel(month), invoices.length, formatMoney(billed), formatMoney(collected), formatMoney(billed - collected), formatMoney(overdue), percent(collected, billed)];
  });
  const billed = data.invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
  const collected = data.invoices.filter(invoice => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  const methods = new Map<string, number>();
  for (const invoice of data.invoices.filter(item => item.status === 'paid')) methods.set(invoice.method ?? 'Not recorded', (methods.get(invoice.method ?? 'Not recorded') ?? 0) + invoice.amount);
  return {
    title: 'Financial Performance Report', subtitle: `Billed ${formatMoney(billed)} · Collected ${formatMoney(collected)} · Collection rate ${percent(collected, billed)}`,
    columns: ['Month', 'Invoices', 'Billed', 'Collected', 'Outstanding', 'Overdue', 'Collection rate'],
    rows,
    footer: methods.size ? `Collected by method: ${[...methods].map(([method, amount]) => `${method} ${formatMoney(amount)}`).join(' · ')}.` : 'No payments recorded yet.',
  };
}

function unpaidBalances(data: ReportSource, now: Date): ReportTable {
  const today = isoDay(now);
  const open = data.invoices.filter(invoice => invoice.status !== 'paid');
  const families = new Map<string, typeof open>();
  for (const invoice of open) families.set(invoice.guardianId, [...(families.get(invoice.guardianId) ?? []), invoice]);
  const rows = [...families.values()].map(invoices => {
    const kids = [...new Set(invoices.map(invoice => data.children.find(child => child.id === invoice.childId)).filter(Boolean).map(child => childName(child!)))];
    const guardian = data.children.find(child => child.id === invoices[0]!.childId)?.guardianName ?? '—';
    const unpaid = invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
    const overdueInvoices = invoices.filter(invoice => invoice.dueDate < today);
    const overdue = overdueInvoices.reduce((sum, invoice) => sum + invoice.amount, 0);
    const oldest = invoices.map(invoice => invoice.dueDate).sort()[0]!;
    return { unpaid, row: [guardian, kids.join(', ') || '—', invoices.length, formatMoney(unpaid), formatMoney(overdue), reportDate(oldest), overdueInvoices.length ? `${-daysFromToday(oldest, now)} days` : 'Not yet due'] };
  }).sort((a, b) => b.unpaid - a.unpaid);
  const total = open.reduce((sum, invoice) => sum + invoice.amount, 0);
  const collected = data.invoices.filter(invoice => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  return {
    title: 'Tuition Collections & Unpaid Balances', subtitle: `${rows.length} families owe ${formatMoney(total)} · ${formatMoney(collected)} collected to date`,
    columns: ['Guardian', 'Children', 'Open invoices', 'Unpaid', 'Overdue', 'Oldest due date', 'Oldest overdue by'],
    rows: rows.map(item => item.row),
    footer: rows.length ? 'Largest balances first.' : 'Every invoice is paid.',
  };
}

const STAGES = ['inquiry', 'toured', 'waitlist', 'approved', 'enrolled', 'declined'] as const;

function enrollmentTrends(data: ReportSource): ReportTable {
  const months = [...new Set([
    ...data.enrollments.map(application => application.submittedAt.slice(0, 7)),
    ...data.children.filter(child => child.enrolledOn).map(child => child.enrolledOn!.slice(0, 7)),
  ])].sort().slice(-12);
  const rows = months.map(month => {
    const applications = data.enrollments.filter(application => application.submittedAt.startsWith(month));
    const started = data.children.filter(child => child.enrolledOn?.startsWith(month)).length;
    return [monthLabel(month), applications.length, applications.reduce((sum, application) => sum + application.children.length, 0), ...STAGES.map(stage => applications.filter(application => application.status === stage).length), started];
  });
  const enrolledStage = data.enrollments.filter(application => application.status === 'enrolled').length;
  return {
    title: 'Enrollment Trends', subtitle: `${data.children.length} children enrolled · ${data.enrollments.length} family applications on file`,
    columns: ['Month', 'Applications', 'Children applied', 'Inquiry', 'Toured', 'Waitlist', 'Approved', 'Enrolled', 'Declined', 'Children started'],
    rows,
    footer: `Applications that reached enrolled: ${percent(enrolledStage, data.enrollments.length)}. Each application counts in the month it came in, at the stage it is at now. Shows the last 12 months with activity.`,
  };
}

function classroomUtilization(data: ReportSource): ReportTable {
  const days = [...new Set(data.attendanceLog.map(entry => entry.date))].sort().slice(-20);
  const rows = data.classrooms.map(room => {
    const kids = data.children.filter(child => child.classroomId === room.id);
    const daily = days.map(date => data.attendanceLog.filter(entry => entry.date === date && entry.status === 'present' && kids.some(child => child.id === entry.childId)).length);
    const average = daily.length ? daily.reduce((sum, count) => sum + count, 0) / daily.length : 0;
    return [room.name, room.ageRange, room.capacity, kids.length, percent(kids.length, room.capacity), Math.max(room.capacity - kids.length, 0), average.toFixed(1), percent(average, room.capacity), daily.length ? Math.max(...daily) : 0, room.ratioLimit ? `1:${room.ratioLimit}` : '—', room.teacherIds.length];
  });
  const capacity = data.classrooms.reduce((sum, room) => sum + room.capacity, 0);
  return {
    title: 'Classroom Capacity & Utilization', subtitle: `${data.children.length} enrolled of ${capacity} classroom spots (${percent(data.children.length, capacity)}) · licensed capacity ${data.center.capacity}`,
    columns: ['Classroom', 'Ages', 'Capacity', 'Enrolled', 'Enrolled %', 'Open spots', 'Avg present', 'Avg present %', 'Peak present', 'Ratio', 'Teachers'],
    rows,
    footer: `Attendance figures use the last ${days.length} days with attendance taken.`,
  };
}

function staffCompliance(data: ReportSource, now: Date): ReportTable {
  return {
    title: 'Staff Credentials & Compliance', subtitle: 'Credentials and expirations for licensing review',
    columns: ['Team member', 'Title', 'Hired', 'Credentials', 'Expired', 'Expiring ≤30 days', 'Status'],
    rows: staffComplianceRows(data, now).map(({ member, credentials, expired, expiring, status }) => [member.name, member.title ?? '—', member.hiredOn ? reportDate(member.hiredOn) : '—', credentials.map(credential => `${credential.name} (${credential.expires ? `exp ${reportDate(credential.expires)}` : 'no expiration'})`).join('; ') || 'None on file', expired.length, expiring.length, status.replace('_', ' ')]),
  };
}

const MEALS: MealType[] = ['breakfast', 'lunch', 'snack'];

function cacfpDetailed(data: ReportSource): ReportTable {
  const servings = data.cacfpServings ?? [];
  const logs = data.cacfpServiceLogs ?? [];
  const months = [...new Set([...data.meals.map(meal => meal.date.slice(0, 7)), ...servings.map(item => item.date.slice(0, 7)), ...data.cacfpClaims.map(claim => claim.month.slice(0, 7))])].sort();
  const rows = months.map(month => {
    const roster = servings.filter(item => item.date.startsWith(month));
    const claim = data.cacfpClaims.find(item => item.month.startsWith(month));
    const claimText = claim ? `${CLAIM_STATUS_LABEL[claim.status] ?? claim.status} · ${formatMoney(claim.amount)}` : 'No claim';
    if (roster.length) {
      // Meals recorded child by child (what the claim is built from).
      const days = new Set(roster.map(item => item.date)).size;
      const counts = (['breakfast', 'lunch', 'snack'] as const).map(type => roster.filter(item => serviceInfo(item.service).rateType === type).length);
      const adults = logs.filter(log => log.date.startsWith(month) && log.status === 'served').reduce((sum, log) => sum + log.adultCount, 0);
      return [monthLabel(month), days, ...counts, adults, roster.length + adults, days ? (roster.length / days).toFixed(1) : '—', claimText];
    }
    const meals = data.meals.filter(meal => meal.date.startsWith(month));
    const days = new Set(meals.map(meal => meal.date)).size;
    const counts = MEALS.map(type => meals.filter(meal => meal.meal === type).reduce((sum, meal) => sum + meal.childCount, 0));
    const adults = meals.reduce((sum, meal) => sum + meal.adultCount, 0);
    const childMeals = counts.reduce((sum, count) => sum + count, 0);
    return [monthLabel(month), days, ...counts, adults, childMeals + adults, days ? (childMeals / days).toFixed(1) : '—', claimText];
  });
  return {
    title: 'Detailed CACFP Report', subtitle: 'Child and Adult Care Food Program meals and claims by month',
    columns: ['Month', 'Days served', 'Breakfasts', 'Lunches / suppers', 'Snacks', 'Adult meals', 'Total meals', 'Child meals a day', 'Claim'],
    rows,
    footer: 'Months with a per-child meal roster count each child served (including meals the claim excludes); earlier months show the center-wide totals entered then.',
  };
}

function licensingReadiness(data: ReportSource, now: Date): ReportTable {
  const today = isoDay(now);
  const openViolations = data.violations.filter(violation => violation.status === 'open').length;
  const overdueActions = data.correctiveActions.filter(action => action.status !== 'completed' && action.status !== 'verified' && action.dueDate < today).length;
  const staffIssues = staffComplianceRows(data, now).filter(row => row.status === 'action_needed').length;
  const expiring = staffComplianceRows(data, now).filter(row => row.status === 'expiring').length;
  const childIssues = childComplianceRows(data).filter(row => row.status === 'action_needed').length;
  const drills = (Object.keys(DRILL_CADENCE) as DrillType[]).map(type => ({ type, ...drillStatus(data, type, now) }));
  const overdueDrills = drills.filter(drill => drill.overdue);
  const checksNeedingAction = data.complianceChecks.filter(check => check.status !== 'compliant').length;
  // The latest visit that has happened; a scheduled one is listed on its own line.
  const lastInspection = [...data.inspections].filter(inspection => inspection.status !== 'scheduled' && inspection.date <= today).sort((a, b) => b.date.localeCompare(a.date))[0];
  const nextInspection = [...data.inspections].filter(inspection => inspection.status === 'scheduled' && inspection.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
  const openComplaints = data.complaints.filter(complaint => complaint.status === 'open' || complaint.status === 'investigating').length;
  const enrolled = data.children.length;
  const rows: (string | number)[][] = [
    ['Inspections', data.inspections.some(inspection => inspection.status === 'failed') ? 'Attention' : 'Good', `${lastInspection ? `Last: ${INSPECTION_TYPE_LABEL[lastInspection.type] ?? lastInspection.type} on ${reportDate(lastInspection.date)}, ${lastInspection.status.replace('_', ' ')}` : 'None on record'}${nextInspection ? ` · next: ${INSPECTION_TYPE_LABEL[nextInspection.type] ?? nextInspection.type} on ${reportDate(nextInspection.date)}` : ''}`],
    ['Violations', openViolations ? 'Attention' : 'Clear', `${openViolations} open of ${data.violations.length} cited`],
    ['Corrective actions', overdueActions ? 'Overdue' : 'On track', `${overdueActions} past due`],
    ['Complaints', openComplaints ? 'In progress' : 'Clear', `${openComplaints} open of ${data.complaints.length} on record`],
    ['Staff credentials', staffIssues ? 'Attention' : expiring ? 'Renewals due' : 'Compliant', `${staffIssues} with expired credentials · ${expiring} expiring within 30 days`],
    ['Child files', childIssues ? 'Attention' : 'Compliant', `${childIssues} of ${enrolled} files incomplete`],
    ['Licensed capacity', enrolled > data.center.capacity ? 'Over' : 'Within', `${enrolled} enrolled · licensed for ${data.center.capacity}`],
    ['Emergency drills', overdueDrills.length ? 'Overdue' : 'Current', drills.map(drill => `${DRILL_CADENCE[drill.type].label}: ${drill.last ? reportDate(drill.last) : 'none'}${drill.overdue ? ' (overdue)' : ''}`).join(' · ')],
    ['Monitoring & health checks', checksNeedingAction ? 'Attention' : 'Compliant', `${checksNeedingAction} of ${data.complianceChecks.length} checklist items need action`],
  ];
  const ready = rows.filter(row => ['Good', 'Clear', 'On track', 'Compliant', 'Within', 'Current'].includes(String(row[1]))).length;
  return {
    title: 'Licensing Readiness Report', subtitle: `${data.center.name} · License ${data.center.license} · ${ready} of ${rows.length} areas ready`,
    columns: ['Area', 'Standing', 'Detail'],
    rows,
    footer: `Generated ${reportDate(today)} for licensing and board review.`,
  };
}

function childFiles(data: ReportSource): ReportTable {
  return {
    title: 'Child File Compliance', subtitle: 'Immunizations, emergency contacts, and physicals on file',
    columns: ['Child', 'Classroom', 'Immunizations', 'Emergency contacts', 'Physical on file', 'Status'],
    rows: childComplianceRows(data).map(({ child, immunizationsOk, contactsOk, physicalOk, status }) => [childName(child), roomOf(data, child.classroomId), immunizationsOk ? 'Complete' : 'Incomplete', contactsOk ? 'On file' : 'Missing', physicalOk ? reportDate(child.medical!.lastPhysical) : 'Missing', status.replace('_', ' ')]),
    footer: 'Confidential — store printed copies in a locked file per licensing requirements.',
  };
}

function managementSummary(data: ReportSource, now: Date): ReportTable {
  const today = isoDay(now);
  const since = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const capacity = data.classrooms.reduce((sum, room) => sum + room.capacity, 0);
  const recent = data.attendanceLog.filter(entry => entry.date >= since(30) && entry.date <= today);
  const recentDays = new Set(recent.map(entry => entry.date)).size;
  const presentRate = percent(recent.filter(entry => entry.status === 'present').length, recentDays * data.children.length);
  const billed90 = data.invoices.filter(invoice => invoice.dueDate >= since(90) && invoice.dueDate <= today);
  const billed = billed90.reduce((sum, invoice) => sum + invoice.amount, 0);
  const collected = billed90.filter(invoice => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  const overdue = data.invoices.filter(invoice => invoice.status !== 'paid' && invoice.dueDate < today).reduce((sum, invoice) => sum + invoice.amount, 0);
  const newApplications = data.enrollments.filter(application => application.submittedAt.slice(0, 10) >= since(30)).length;
  const waiting = data.enrollments.filter(application => ['inquiry', 'toured', 'waitlist', 'approved'].includes(application.status)).length;
  const staffIssues = staffComplianceRows(data, now).filter(row => row.status !== 'compliant').length;
  const lastMonth = since(30);
  const meals = data.meals.filter(meal => meal.date >= lastMonth).reduce((sum, meal) => sum + meal.childCount + meal.adultCount, 0);
  return {
    title: 'Management Performance Summary', subtitle: `${data.center.name} · as of ${reportDate(today)}`,
    columns: ['Measure', 'Value', 'Detail'],
    rows: [
      ['Enrollment', `${data.children.length}`, `${percent(data.children.length, capacity)} of ${capacity} classroom spots · licensed for ${data.center.capacity}`],
      ['Attendance (30 days)', presentRate, `Present rate over ${recentDays} days with attendance taken`],
      ['Collections (90 days)', percent(collected, billed), `${formatMoney(collected)} collected of ${formatMoney(billed)} billed`],
      ['Overdue balances', formatMoney(overdue), `${data.invoices.filter(invoice => invoice.status !== 'paid' && invoice.dueDate < today).length} overdue invoices`],
      ['Enrollment pipeline', `${waiting}`, `Families in progress · ${newApplications} new applications in 30 days`],
      ['Staff', `${data.staff.length}`, `${staffIssues} with credentials expired or expiring within 30 days`],
      ['Compliance', `${data.violations.filter(violation => violation.status === 'open').length} open`, 'Open licensing violations'],
      ['Food program (30 days)', `${meals}`, 'CACFP meals recorded'],
    ],
  };
}

/** Builds one of Professional's reports from the center's records. */
export function buildAdvancedReport(id: AdvancedReportId, data: ReportSource, now = new Date()): ReportTable {
  switch (id) {
    case 'attendance-summary': return attendanceSummary(data, now);
    case 'financial-performance': return financialPerformance(data, now);
    case 'unpaid-balances': return unpaidBalances(data, now);
    case 'enrollment-trends': return enrollmentTrends(data);
    case 'classroom-utilization': return classroomUtilization(data);
    case 'staff-compliance': return staffCompliance(data, now);
    case 'cacfp-detailed': return cacfpDetailed(data);
    case 'licensing-readiness': return licensingReadiness(data, now);
    case 'child-files': return childFiles(data);
    case 'management-summary': return managementSummary(data, now);
  }
}
