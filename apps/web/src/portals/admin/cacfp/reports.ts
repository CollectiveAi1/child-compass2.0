import type { CacfpClaim, ClaimCalculation, DashboardData, ReportTable } from '@compass/shared';
import { calculateClaim, CATEGORY_LABEL, checkServings, CLAIM_STATUS_LABEL, COMPONENT_LABEL, EXPENSE_LABEL, FLAG_TEXT, formatMoney, RATE_TYPE_LABEL, rateLabel, RETENTION_NOTE, serviceInfo, TASK_KIND_LABEL } from '@compass/shared';
import { fmtDate, roomName } from '../common';
import { childName, contextOf, monthLabel, settingsOf } from './model';

const inRange = (date: string, from: string, to: string) => date >= from && date <= to;

/** The calculation a claim stands on: its latest certified version, or a live estimate while it is a draft. */
export function claimCalculation(data: DashboardData, claim: Pick<CacfpClaim, 'month' | 'status' | 'versions'>): { calc: ClaimCalculation; live: boolean } {
  const certified = claim.versions?.at(-1);
  if (certified && claim.status !== 'draft' && claim.status !== 'needs_correction') return { calc: certified.calculation, live: false };
  return { calc: calculateClaim(claim.month, contextOf(data)), live: true };
}

export function claimWorksheet(data: DashboardData, claim: CacfpClaim): ReportTable[] {
  const { calc, live } = claimCalculation(data, claim);
  const settings = settingsOf(data);
  const version = claim.versions?.at(-1);
  const header: ReportTable = {
    title: `CACFP claim worksheet — ${monthLabel(claim.month)}`,
    subtitle: `${live ? 'Internal draft, not an official claim' : `Revision ${version?.revision ?? 1}, certified by ${version?.certifiedBy} on ${version ? fmtDate(version.certifiedAt) : ''}`} · ${CLAIM_STATUS_LABEL[claim.status]}`,
    columns: ['Item', 'Value'],
    rows: [
      ['Site', `${data.center.name}${settings.siteId ? ` (site ID ${settings.siteId})` : ''}`],
      ['Sponsor', settings.participation === 'sponsored' ? settings.sponsorName || 'Not named' : 'Direct participation'],
      ['Program identifiers', settings.programIds || '—'],
      ['Claiming method', calc.method === 'actual' ? 'Actual eligibility categories' : calc.method === 'percentages' ? 'Claiming percentages' : 'Blended rates'],
      ['Rate schedule', `${calc.rateScheduleLabel ?? 'None loaded'} · ${calc.rateRegion}`],
      ['Operating days', calc.operatingDays], ['Days with claimable meals', calc.daysRecorded],
      ['Average daily attendance', calc.averageDailyAttendance], ['Enrolled in CACFP', calc.enrolled],
      ['Eligibility (free / reduced / paid)', `${calc.eligibility.free} / ${calc.eligibility.reduced} / ${calc.eligibility.paid}`],
      ['Adult meals (not claimed)', calc.adults], ['Meals excluded', calc.excludedTotal],
      ['Estimated reimbursement', formatMoney(calc.total)],
      ['Due', `${fmtDate(calc.deadlines.due)}${calc.deadlines.sponsor ? ` (sponsor cutoff; federal ${fmtDate(calc.deadlines.federal)})` : ''}`],
      ...(claim.submitted ? [['Submitted', `${formatMoney(claim.submitted.amount)} on ${fmtDate(claim.submitted.date)}, ref ${claim.submitted.reference}`]] : []),
      ...(claim.approved ? [['Approved', `${formatMoney(claim.approved.amount)} on ${fmtDate(claim.approved.date)}, ref ${claim.approved.reference}`]] : []),
      ...(claim.payments ?? []).map(payment => ['Payment received', `${formatMoney(payment.amount)} on ${fmtDate(payment.date)}, ref ${payment.reference}`]),
    ] as (string | number)[][],
    footer: [calc.note, ...calc.problems].join(' '),
  };
  const meals: ReportTable = {
    title: 'Meals by type', columns: ['Meal type', 'Free', 'Reduced', 'Paid', 'Excluded', 'Rates (F / R / P)', 'Estimate', 'How'],
    rows: calc.rows.map(row => [RATE_TYPE_LABEL[row.rateType], row.counts.free, row.counts.reduced, row.counts.paid, row.excluded, `${rateLabel(row.rates.free)} / ${rateLabel(row.rates.reduced)} / ${rateLabel(row.rates.paid)}`, formatMoney(row.amount), row.method]),
    footer: `Total estimate ${formatMoney(calc.total)}.`,
  };
  const days: ReportTable = {
    title: 'Daily summary', columns: ['Date', 'Open', 'Present', 'Breakfast', 'Lunch / supper', 'Snack', 'Excluded', 'Adults', 'Not recorded'],
    rows: calc.days.map(day => [fmtDate(day.date), day.operating ? 'Yes' : 'No', day.present, day.claimable.breakfast, day.claimable.lunch, day.claimable.snack, day.excluded, day.adults, day.missing.map(item => serviceInfo(item).label).join(', ')]),
  };
  const reasons: ReportTable = {
    title: 'Excluded meals and warnings', columns: ['Reason', 'Meals'],
    rows: [...Object.entries(calc.excludedByReason).map(([flag, count]) => [FLAG_TEXT[flag as keyof typeof FLAG_TEXT], count ?? 0]), ...Object.entries(calc.warningsByReason).map(([flag, count]) => [`Warning: ${FLAG_TEXT[flag as keyof typeof FLAG_TEXT]}`, count ?? 0])],
    footer: calc.missingServices.length ? `${calc.missingServices.length} expected meal services were never recorded (not counted as omissions on closed days).` : 'Every expected meal service has a record.',
  };
  return [header, meals, days, reasons];
}

export function dailyCountsReport(data: DashboardData, from: string, to: string): ReportTable {
  const checks = checkServings(contextOf(data), (data.cacfpServings ?? []).filter(item => inRange(item.date, from, to)));
  const groups = new Map<string, { date: string; room: string; service: string; claimable: number; excluded: number }>();
  for (const check of checks) {
    const key = `${check.serving.date}|${check.serving.classroomId}|${check.serving.service}`;
    const group = groups.get(key) ?? { date: check.serving.date, room: check.serving.classroomId, service: check.serving.service, claimable: 0, excluded: 0 };
    if (check.claimable) group.claimable += 1; else group.excluded += 1;
    groups.set(key, group);
  }
  const logs = (data.cacfpServiceLogs ?? []).filter(item => inRange(item.date, from, to));
  const rows = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.room.localeCompare(b.room)).map(group => {
    const log = logs.find(item => item.date === group.date && item.classroomId === group.room && item.service === group.service);
    const present = new Set(data.attendanceLog.filter(entry => entry.date === group.date && entry.status === 'present' && data.children.find(child => child.id === entry.childId)?.classroomId === group.room).map(entry => entry.childId)).size;
    return [fmtDate(group.date), roomName(data, group.room), serviceInfo(group.service as never).label, present, group.claimable, group.excluded, log?.adultCount ?? 0, log?.status === 'canceled' ? `Canceled: ${log.cancelReason}` : ''];
  });
  return { title: 'CACFP daily meal counts', subtitle: `${fmtDate(from)} – ${fmtDate(to)} · by classroom and service`, columns: ['Date', 'Classroom', 'Service', 'Present', 'Claimable children', 'Excluded', 'Adult meals', 'Note'], rows, footer: 'Adult and staff meals are counted apart and never claimed.' };
}

export function participantReport(data: DashboardData, from: string, to: string): ReportTable {
  const checks = checkServings(contextOf(data), (data.cacfpServings ?? []).filter(item => inRange(item.date, from, to)));
  return {
    title: 'Point-of-service meal records', subtitle: `${fmtDate(from)} – ${fmtDate(to)} · authorized reviewers only`,
    columns: ['Date', 'Service', 'Child', 'Classroom', 'Category', 'Recorded by', 'Recorded at', 'Claimed', 'Why not'],
    rows: checks.map(check => [check.serving.date, serviceInfo(check.serving.service).label, childName(data, check.serving.childId), roomName(data, check.serving.classroomId), CATEGORY_LABEL[check.category], check.serving.recordedBy, new Date(check.serving.recordedAt).toLocaleString(), check.claimable ? 'Yes' : 'No', check.excluded.map(flag => FLAG_TEXT[flag]).join('; ') + (check.exception ? ` Exception: ${check.exception.explanation} (${check.exception.approvedBy})` : '')]),
  };
}

export function eligibilityReport(data: DashboardData): ReportTable {
  const profiles = data.cacfpProfiles ?? [];
  return {
    title: 'CACFP eligibility roster', subtitle: 'Enrollment forms, eligibility categories and expirations',
    columns: ['Child', 'Classroom', 'Enrollment form', 'Category', 'Subsidy (Title XX)', 'Determined', 'Determined by', 'Expires', 'Form on file'],
    rows: data.children.map(child => { const profile = profiles.find(item => item.childId === child.id); return [`${child.firstName} ${child.lastName}`, roomName(data, child.classroomId), profile?.enrollmentFormDate ?? 'Missing', profile ? (profile.category === 'pending' ? 'Pending' : CATEGORY_LABEL[profile.category]) : '—', profile?.titleXX ? 'Yes' : 'No', profile?.determinationDate ?? '—', profile?.certifiedBy ?? '—', profile?.expiresOn ?? '—', profile?.documentId ? data.documents.find(doc => doc.id === profile.documentId)?.name ?? 'Linked' : 'No']; }),
  };
}

export function attendanceReport(data: DashboardData, from: string, to: string): ReportTable {
  const entries = data.attendanceLog.filter(entry => inRange(entry.date, from, to)).sort((a, b) => a.date.localeCompare(b.date));
  return { title: 'Attendance records', subtitle: `${fmtDate(from)} – ${fmtDate(to)}`, columns: ['Date', 'Child', 'Status', 'In', 'Out'], rows: entries.map(entry => [entry.date, childName(data, entry.childId), entry.status, entry.checkedInAt ? new Date(entry.checkedInAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '', entry.checkedOutAt ? new Date(entry.checkedOutAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '']) };
}

export function menuReport(data: DashboardData, from: string, to: string): ReportTable {
  const menus = (data.cacfpMenus ?? []).filter(menu => inRange(menu.date, from, to)).sort((a, b) => a.date.localeCompare(b.date));
  return { title: 'Menus and food service records', subtitle: `${fmtDate(from)} – ${fmtDate(to)}`, columns: ['Date', 'Service', 'Age group', 'Planned', 'Actually served', 'Components served', 'Substitutions', 'Documentation'], rows: menus.map(menu => [menu.date, serviceInfo(menu.service).label, menu.ageGroup ?? 'All', menu.planned, menu.served ?? 'Not recorded', menu.components.map(item => COMPONENT_LABEL[item]).join(', '), menu.substitutions ?? '', menu.documentation ?? '']) };
}

export function ledgerReport(data: DashboardData, from: string, to: string): ReportTable {
  const lines = (data.cacfpExpenses ?? []).filter(item => inRange(item.date, from, to)).sort((a, b) => a.date.localeCompare(b.date));
  const charged = (item: typeof lines[number]) => Math.round(item.amount * item.allocationPercent / 100);
  const costs = lines.filter(item => item.kind === 'expense').reduce((sum, item) => sum + charged(item), 0);
  const income = lines.filter(item => item.kind === 'income').reduce((sum, item) => sum + charged(item), 0);
  const reimbursed = data.cacfpClaims.flatMap(claim => claim.payments ?? []).filter(payment => inRange(payment.date, from, to)).reduce((sum, payment) => sum + payment.amount, 0);
  return {
    title: 'Food program costs and income', subtitle: `${fmtDate(from)} – ${fmtDate(to)} · kept apart from tuition`,
    columns: ['Date', 'Type', 'Category', 'Vendor / source', 'Amount', 'Share charged', 'Charged', 'Review', 'Receipt'],
    rows: lines.map(item => [item.date, item.kind === 'income' ? 'Income' : 'Expense', item.category === 'program_income' ? 'Program income' : EXPENSE_LABEL[item.category], item.vendor, formatMoney(item.amount), `${item.allocationPercent}%`, formatMoney(charged(item)), item.review.replace('_', ' '), item.receiptDocumentId ? data.documents.find(doc => doc.id === item.receiptDocumentId)?.name ?? 'Linked' : '']),
    footer: `Costs charged ${formatMoney(costs)} · other program income ${formatMoney(income)} · reimbursements received ${formatMoney(reimbursed)}. Recording a cost doesn’t make it allowable; the review column shows each decision.`,
  };
}

export function reconciliationReport(data: DashboardData): ReportTable {
  return {
    title: 'Claim payment reconciliation', columns: ['Month', 'Status', 'Certified estimate', 'Submitted', 'Approved', 'Paid', 'Variance (approved − paid)', 'Reference'],
    rows: data.cacfpClaims.map(claim => {
      const paid = (claim.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0);
      const estimate = claim.versions?.at(-1)?.calculation.total;
      return [monthLabel(claim.month), CLAIM_STATUS_LABEL[claim.status] ?? claim.status, estimate === undefined ? '—' : formatMoney(estimate), claim.submitted ? formatMoney(claim.submitted.amount) : '—', claim.approved ? formatMoney(claim.approved.amount) : '—', paid ? formatMoney(paid) : '—', claim.approved ? formatMoney(claim.approved.amount - paid) : '—', [claim.submitted?.reference, claim.approved?.reference, ...(claim.payments ?? []).map(payment => payment.reference)].filter(Boolean).join(', ')];
    }),
  };
}

export function tasksReport(data: DashboardData): ReportTable {
  return { title: 'Renewals, training and deadlines', columns: ['Item', 'Kind', 'Due', 'Owner', 'Completed', 'Evidence'], rows: (data.cacfpTasks ?? []).slice().sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map(task => [task.title, TASK_KIND_LABEL[task.kind], task.dueDate, task.owner, task.completedOn ?? 'Open', task.evidence ?? (task.evidenceDocumentId ? data.documents.find(doc => doc.id === task.evidenceDocumentId)?.name ?? 'Linked' : '')]) };
}

export function auditReport(data: DashboardData, from: string, to: string): ReportTable {
  const entries = (data.cacfpAudit ?? []).filter(entry => inRange(entry.at.slice(0, 10), from, to)).slice().reverse();
  return { title: 'CACFP change history', subtitle: `${fmtDate(from)} – ${fmtDate(to)} · append-only`, columns: ['When', 'Who', 'What', 'Reason'], rows: entries.map(entry => [new Date(entry.at).toLocaleString(), entry.userName, entry.summary, entry.reason ?? '']), footer: RETENTION_NOTE };
}

/** One printable packet for a site and date range: claims, eligibility, attendance, meal records, menus, money, training and history. */
export function auditPacket(data: DashboardData, from: string, to: string): ReportTable[] {
  const claims = data.cacfpClaims.filter(claim => claim.month >= from.slice(0, 7) && claim.month <= to.slice(0, 7)).flatMap(claim => claimWorksheet(data, claim));
  return [
    ...claims, eligibilityReport(data), attendanceReport(data, from, to), dailyCountsReport(data, from, to), participantReport(data, from, to),
    menuReport(data, from, to), ledgerReport(data, from, to), reconciliationReport(data), tasksReport(data), auditReport(data, from, to),
  ];
}
