import type { CacfpService, DashboardData } from '@compass/shared';
import { checkServings, childAge, formatMinutes, formatMoney, primaryGuardian, serviceInfo, timeEntryMinutes, weekMondayOf } from '@compass/shared';
import type { ReportTable } from '../../lib/reports';
import { contextOf } from './cacfp/model';
import { attendanceWeek, fmtDate, fmtTime, roomName } from './common';

// Every admin report is a plain table built from dashboard data, so a single
// pair of print/CSV helpers can output all of them.

export function dailyAttendanceReport(data: DashboardData, date: string): ReportTable {
  const rows = [...data.children]
    .sort((a, b) => roomName(data, a.classroomId).localeCompare(roomName(data, b.classroomId)) || a.lastName.localeCompare(b.lastName))
    .map(child => {
      const entry = data.attendanceLog.find(item => item.date === date && item.childId === child.id);
      return [`${child.firstName} ${child.lastName}`, roomName(data, child.classroomId), entry?.status === 'present' ? 'Present' : 'Absent', fmtTime(entry?.checkedInAt), fmtTime(entry?.checkedOutAt), ''];
    });
  const present = rows.filter(row => row[2] === 'Present').length;
  return {
    title: 'Daily Attendance Sheet', subtitle: fmtDate(date),
    columns: ['Child', 'Classroom', 'Status', 'Time in', 'Time out', 'Guardian signature'],
    rows, footer: `${present} of ${data.children.length} children present · Generated for licensing and CACFP records.`,
  };
}

export function weeklyAttendanceReport(data: DashboardData): ReportTable {
  const week = attendanceWeek(data);
  const rows = data.children.map(child => {
    const days = week.map(day => data.attendanceLog.some(entry => entry.date === day.date && entry.childId === child.id && entry.status === 'present') ? '✓' : '—');
    return [`${child.firstName} ${child.lastName}`, roomName(data, child.classroomId), ...days, days.filter(day => day === '✓').length];
  });
  return {
    title: 'Weekly Attendance Summary', subtitle: `${fmtDate(week[0]!.date)} – ${fmtDate(week[week.length - 1]!.date)}`,
    columns: ['Child', 'Classroom', ...week.map(day => new Date(`${day.date}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric' })), 'Days'],
    rows,
  };
}

export function rosterReport(data: DashboardData): ReportTable {
  return {
    title: 'Child Roster', subtitle: `${data.children.length} enrolled children`,
    columns: ['Child', 'Age', 'Birthday', 'Classroom', 'Guardian', 'Guardian phone', 'Subsidy', 'Enrolled'],
    rows: data.children.map(child => [`${child.firstName} ${child.lastName}`, childAge(child.birthday), fmtDate(child.birthday), roomName(data, child.classroomId), child.guardianName ?? '—', child.guardianPhone ?? '—', child.subsidy ? `${child.subsidy.program} · ${formatMoney(child.subsidy.weeklyRate)}/wk + ${formatMoney(child.subsidy.weeklyCopay)} co-pay` : '—', child.enrolledOn ? fmtDate(child.enrolledOn) : '—']),
  };
}

export function medicalReport(data: DashboardData): ReportTable {
  return {
    title: 'Medical Records Summary', subtitle: 'Allergies, conditions, physicians, and immunization status',
    columns: ['Child', 'Classroom', 'Allergies', 'Conditions', 'Medications', 'Physician', 'Immunizations', 'Emergency contact'],
    rows: data.children.map(child => {
      const medical = child.medical;
      const immunizations = medical?.immunizations.length ? medical.immunizations.map(shot => `${shot.name}: ${shot.status}`).join('; ') : 'No records on file';
      const contact = medical?.emergencyContacts[0];
      return [`${child.firstName} ${child.lastName}`, roomName(data, child.classroomId), child.allergies.join(', ') || 'None', medical?.conditions ?? '—', medical?.medications ?? '—', medical?.physician || '—', immunizations, contact ? `${contact.name} ${contact.phone}` : '—'];
    }),
    footer: 'Confidential — store printed copies in a locked file per licensing requirements.',
  };
}

export function enrollmentReport(data: DashboardData): ReportTable {
  const totalChildren = data.enrollments.reduce((sum, application) => sum + application.children.length, 0);
  return {
    title: 'Enrollment Corner — Family Applications', subtitle: `${data.enrollments.length} family applications · ${totalChildren} children`,
    columns: ['Family', 'Child', 'Birthday', 'Requested room', 'Guardians (relationship · phone · employer · work)', 'Home address', 'Requested start', 'Status', 'Notes'],
    rows: data.enrollments.flatMap(application => {
      const primary = primaryGuardian(application);
      const guardians = application.guardians.map(guardian => `${guardian.name} (${guardian.relationship}) · ${guardian.phone}${guardian.employer ? ` · Employer: ${guardian.employer}${guardian.employerPhone ? ` ${guardian.employerPhone}` : ''}` : ''}${guardian.workAddress ? ` · Work: ${guardian.workAddress}` : ''}`).join('; ');
      return application.children.map((child, index) => [
        index === 0 ? primary.name : `— ${primary.name} family`, child.name, fmtDate(child.birthday), roomName(data, child.classroomId),
        index === 0 ? guardians : '', index === 0 ? application.homeAddress : '', fmtDate(application.requestedStart), application.status, index === 0 ? application.notes : '',
      ]);
    }),
  };
}

export function staffReport(data: DashboardData): ReportTable {
  return {
    title: 'Staff Roster & Credentials', subtitle: `${data.staff.length} team members`,
    columns: ['Name', 'Title', 'Email', 'Phone', 'Classrooms', 'Full or part time', 'Hired', 'End date', 'Credentials, trainings and education'],
    rows: data.staff.map(member => [member.name, member.title ?? '—', member.email, member.phone ?? '—', member.classroomIds.map(id => roomName(data, id)).join(', ') || 'All rooms',
      member.employment === 'full_time' ? 'Full time' : member.employment === 'part_time' ? 'Part time' : '—', member.hiredOn ? fmtDate(member.hiredOn) : '—', member.endedOn ? fmtDate(member.endedOn) : '—',
      (member.credentials ?? []).map(credential => `${credential.name} (${credential.expires ? `exp ${fmtDate(credential.expires)}` : 'no expiration'})`).join('; ') || '—']),
  };
}

export function financialReport(data: DashboardData): ReportTable {
  const collected = data.invoices.filter(invoice => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  const outstanding = data.invoices.filter(invoice => invoice.status !== 'paid').reduce((sum, invoice) => sum + invoice.amount, 0);
  return {
    title: 'Financial Report — Tuition & Fees', subtitle: `Collected ${formatMoney(collected)} · Outstanding ${formatMoney(outstanding)}`,
    columns: ['Invoice', 'Child', 'Guardian', 'Description', 'Due date', 'Amount', 'Status', 'Paid', 'Method', 'Reference #'],
    rows: data.invoices.map(invoice => {
      const child = data.children.find(item => item.id === invoice.childId);
      return [invoice.id, child ? `${child.firstName} ${child.lastName}` : '—', child?.guardianName ?? '—', invoice.description, fmtDate(invoice.dueDate), formatMoney(invoice.amount), invoice.status, invoice.paidAt ? fmtDate(invoice.paidAt) : '—', invoice.method ?? '—', invoice.reference ?? '—'];
    }),
  };
}

export function timesheetReport(data: DashboardData): ReportTable {
  const week = weekMondayOf();
  const staffName = (userId: string) => data.staff.find(member => member.id === userId)?.name ?? 'Former staff';
  const entries = [...data.timeEntries].sort((a, b) => staffName(a.userId).localeCompare(staffName(b.userId)) || a.clockIn.localeCompare(b.clockIn));
  const rows = entries.map(entry => [staffName(entry.userId), fmtDate(entry.date), fmtTime(entry.clockIn), entry.clockOut ? fmtTime(entry.clockOut) : 'On the clock', formatMinutes(timeEntryMinutes(entry)), entry.date >= week ? 'This week' : '']);
  const weekTotals = data.staff
    .map(member => ({ member, minutes: data.timeEntries.filter(entry => entry.userId === member.id && entry.date >= week).reduce((sum, entry) => sum + timeEntryMinutes(entry), 0) }))
    .filter(row => row.minutes > 0)
    .map(row => `${row.member.name}: ${formatMinutes(row.minutes)}`);
  return {
    title: 'Staff Timesheet', subtitle: `Clock-in/out log with daily hours · week beginning ${fmtDate(week)}`,
    columns: ['Team member', 'Date', 'Clock in', 'Clock out', 'Hours', ''],
    rows, footer: `This week's totals — ${weekTotals.join(' · ') || 'no hours logged yet'}.`,
  };
}

/** The center-wide totals entered before the per-child roster. */
export function legacyMealReport(data: DashboardData): ReportTable {
  const rows = [...data.meals]
    .sort((a, b) => a.date.localeCompare(b.date) || a.meal.localeCompare(b.meal))
    .map(record => [fmtDate(record.date), record.meal[0]!.toUpperCase() + record.meal.slice(1), record.childCount, record.adultCount, record.childCount + record.adultCount, record.recordedBy]);
  const totalMeals = data.meals.reduce((sum, record) => sum + record.childCount + record.adultCount, 0);
  return {
    title: 'CACFP Meal Count Report (older totals)', subtitle: 'Center-wide meal counts entered before the per-child roster',
    columns: ['Date', 'Meal', 'Children', 'Adults', 'Total', 'Recorded by'],
    rows, footer: `${totalMeals} total meals recorded in this period.`,
  };
}

/** Daily meal counts by service: children recorded at the meal (claimable and excluded) and adult meals, then any older totals. */
export function cacfpReport(data: DashboardData): ReportTable {
  const checks = checkServings(contextOf(data));
  const groups = new Map<string, { date: string; service: CacfpService; claimable: number; excluded: number; by: Set<string> }>();
  for (const check of checks) {
    const key = `${check.serving.date}|${check.serving.service}`;
    const group = groups.get(key) ?? { date: check.serving.date, service: check.serving.service, claimable: 0, excluded: 0, by: new Set<string>() };
    if (check.claimable) group.claimable += 1; else group.excluded += 1;
    group.by.add(check.serving.recordedBy);
    groups.set(key, group);
  }
  const adultsFor = (date: string, service: CacfpService) => (data.cacfpServiceLogs ?? []).filter(log => log.date === date && log.service === service && log.status === 'served').reduce((sum, log) => sum + log.adultCount, 0);
  const rows: (string | number)[][] = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date)).map(group => [fmtDate(group.date), serviceInfo(group.service).label, group.claimable, group.excluded, adultsFor(group.date, group.service), [...group.by].join(', ')]);
  const legacyDays = new Set(checks.map(check => check.serving.date));
  for (const record of [...data.meals].sort((a, b) => a.date.localeCompare(b.date))) {
    if (legacyDays.has(record.date)) continue;
    rows.push([fmtDate(record.date), `${record.meal[0]!.toUpperCase()}${record.meal.slice(1)} (older total)`, record.childCount, 0, record.adultCount, record.recordedBy]);
  }
  rows.sort((a, b) => new Date(String(a[0])).getTime() - new Date(String(b[0])).getTime());
  return {
    title: 'CACFP Meal Count Report', subtitle: 'Children recorded at each meal service, with meals the claim excludes and adult meals counted apart',
    columns: ['Date', 'Meal service', 'Claimable children', 'Excluded', 'Adults', 'Recorded by'],
    rows, footer: `${checks.filter(check => check.claimable).length} claimable child meals and ${checks.filter(check => !check.claimable).length} excluded in the roster. Adult meals are never claimed.`,
  };
}
