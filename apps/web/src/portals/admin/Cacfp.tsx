import { useState } from 'react';
import { AlertTriangle, BookOpenCheck, CalendarPlus, CheckCircle2, ChevronRight, ClipboardList, Download, FileStack, LayoutGrid, ReceiptText, RefreshCw, Settings2, ShieldCheck, UtensilsCrossed } from 'lucide-react';
import type { DashboardData } from '@compass/shared';
import { calculateClaim, checkServings, CLAIM_STATUS_LABEL, formatMoney, isOperatingDay, siteClock } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { useUpdateCenter } from '../../hooks/useCompass';
import { downloadCsv } from '../../lib/reports';
import { daysUntil, fmtDate, fmtShortDate, SectionHead, StatCard, todayIso } from './common';
import { ClaimsSection, NewClaimModal } from './cacfp/Claims';
import { ComplianceSection, sortedTasks } from './cacfp/Compliance';
import { EligibilitySection, profileStatus } from './cacfp/Eligibility';
import { LedgerSection } from './cacfp/Ledger';
import { MealRoster } from './cacfp/MealRoster';
import { MenusSection } from './cacfp/Menus';
import { contextOf, errorText, monthLabel as monthName, settingsOf } from './cacfp/model';
import { ReportsSection } from './cacfp/ReportsAudit';
import { SettingsSection } from './cacfp/Settings';
import { legacyMealReport } from './reportDefs';

export const monthLabel = monthName;

/**
 * The center's next CACFP renewal date: the soonest open renewal item, the
 * date the director set before the renewal tracker, or an older "renewal"
 * event on the calendar. Undefined until one of them exists.
 */
export function cacfpRenewal(data: DashboardData): string | undefined {
  const task = sortedTasks(data).find(item => !item.completedOn && ['agreement', 'application', 'license'].includes(item.kind));
  return task?.dueDate || data.center.cacfpRenewalDate || data.events.find(event => event.title.toLowerCase().includes('renewal'))?.date || undefined;
}

/** Today's CACFP numbers, shared by this tab and the main dashboard. */
export function cacfpToday(data: DashboardData) {
  const today = todayIso();
  const settings = settingsOf(data);
  const checks = checkServings(contextOf(data), (data.cacfpServings ?? []).filter(item => item.date === today));
  const eligible = checks.filter(check => check.claimable).length;
  const adults = (data.cacfpServiceLogs ?? []).filter(log => log.date === today && log.status === 'served').reduce((sum, log) => sum + log.adultCount, 0);
  const presentRooms = new Set(data.children.filter(child => child.attendanceStatus !== 'expected').map(child => child.classroomId));
  const now = siteClock(data.center.timeZone);
  const scheduled = isOperatingDay(today, settings) ? settings.approvedServices.filter(item => item.start <= now).length * presentRooms.size : 0;
  const recorded = new Set([...(data.cacfpServings ?? []).filter(item => item.date === today).map(item => `${item.service}|${item.classroomId}`), ...(data.cacfpServiceLogs ?? []).filter(log => log.date === today).map(log => `${log.service}|${log.classroomId}`)]).size;
  // Older center-wide totals still count for days entered before the roster.
  const legacy = data.meals.filter(record => record.date === today);
  return { eligible, excluded: checks.length - eligible, adults: adults || legacy.reduce((sum, record) => sum + record.adultCount, 0), recorded, scheduled, legacyChildren: legacy.reduce((sum, record) => sum + record.childCount, 0) };
}

type Section = 'overview' | 'meals' | 'eligibility' | 'menus' | 'claims' | 'ledger' | 'compliance' | 'reports' | 'settings';
const SECTIONS: { id: Section; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'meals', label: 'Daily Meal Counts', icon: UtensilsCrossed },
  { id: 'eligibility', label: 'Enrollment & Eligibility', icon: ShieldCheck },
  { id: 'menus', label: 'Menus & Nutrition', icon: BookOpenCheck },
  { id: 'claims', label: 'Monthly Claims', icon: ClipboardList },
  { id: 'ledger', label: 'Expenses & Reimbursements', icon: ReceiptText },
  { id: 'compliance', label: 'Compliance & Renewals', icon: RefreshCw },
  { id: 'reports', label: 'Reports & Audit Records', icon: FileStack },
  { id: 'settings', label: 'Settings', icon: Settings2 },
];

function RenewalModal({ data, onClose }: { data: DashboardData; onClose: () => void }) {
  const update = useUpdateCenter();
  const [date, setDate] = useState(data.center.cacfpRenewalDate ?? '');
  const [error, setError] = useState('');
  return <Modal title="CACFP renewal date" eyebrow="Food program" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await update.mutateAsync({ cacfpRenewalDate: date }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save the renewal date.')); }
    }}>
      <label>Next renewal is due on<input type="date" value={date} onChange={event => setDate(event.target.value)}/></label>
      <p className="field-hint">Use the date on your sponsor’s or state agency’s renewal notice. For training, licenses and other deadlines, use Compliance & Renewals.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={update.isPending}>{update.isPending ? 'Saving…' : 'Save date'}</Button></div>
    </form>
  </Modal>;
}

function Overview({ data, go, openClaim }: { data: DashboardData; go: (section: Section) => void; openClaim: (id: string) => void }) {
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [newClaim, setNewClaim] = useState(false);
  const [renewalOpen, setRenewalOpen] = useState(false);
  const today = cacfpToday(data);
  const calc = calculateClaim(month, contextOf(data));
  const monthClaim = data.cacfpClaims.find(claim => claim.month === month);
  const lastClaim = data.cacfpClaims.find(claim => claim.month < month && claim.status !== 'draft') ?? data.cacfpClaims.find(claim => claim.status !== 'draft' && claim.id !== monthClaim?.id);
  const lastPaid = (lastClaim?.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0);
  const tasks = sortedTasks(data).filter(task => !task.completedOn);
  const renewal = cacfpRenewal(data);
  const overdue = tasks.filter(task => daysUntil(task.dueDate) < 0);
  const soon = tasks.filter(task => daysUntil(task.dueDate) >= 0 && daysUntil(task.dueDate) <= 30);
  const profiles = data.cacfpProfiles ?? [];
  const missingForms = data.children.filter(child => profileStatus(profiles.find(item => item.childId === child.id)).tone === 'bad').length;
  const exceptions = calc.excludedTotal + calc.missingServices.length;
  const settings = settingsOf(data);
  const attention: { text: string; target: Section }[] = [
    ...(calc.missingServices.length ? [{ text: `${calc.missingServices.length} meal services in ${monthLabel(month)} have no record (latest ${fmtShortDate(calc.missingServices.at(-1)!.date)})`, target: 'meals' as Section }] : []),
    ...(calc.excludedTotal ? [{ text: `${calc.excludedTotal} meals in ${monthLabel(month)} are excluded from the claim`, target: 'claims' as Section }] : []),
    ...(calc.warningsByReason.menu_missing ? [{ text: `${calc.warningsByReason.menu_missing} meals have no actual menu recorded`, target: 'menus' as Section }] : []),
    ...(missingForms ? [{ text: `${missingForms} children have no current CACFP enrollment form`, target: 'eligibility' as Section }] : []),
    ...overdue.map(task => ({ text: `${task.title} was due ${fmtShortDate(task.dueDate)}`, target: 'compliance' as Section })),
    ...soon.slice(0, 2).map(task => ({ text: `${task.title} is due ${fmtShortDate(task.dueDate)}`, target: 'compliance' as Section })),
    ...(!settings.siteId ? [{ text: 'Add the site ID and claiming method in settings', target: 'settings' as Section }] : []),
  ];

  return <>
    <div className="menu-toolbar"><label className="inline-date">Reporting month<input type="month" max={todayIso().slice(0, 7)} value={month} onChange={event => setMonth(event.target.value || todayIso().slice(0, 7))}/></label><span className="muted-count">{data.center.name} · today is {fmtDate(todayIso())} at the site</span></div>
    <section className="stat-grid stat-grid-4">
      <StatCard icon={<UtensilsCrossed/>} tone="teal" label="Meals Served Today" value={today.eligible || today.legacyChildren}
        actionLabel={`${today.eligible ? `${today.eligible} eligible child meals` : today.legacyChildren ? 'Older manual totals' : 'No child meals yet'} · ${today.adults} adult/other · ${today.recorded} of ${Math.max(today.scheduled, today.recorded)} services recorded`} onClick={() => go('meals')}/>
      <StatCard icon={<CheckCircle2/>} tone="blue" label="Claim Month" value={monthLabel(month)}
        actionLabel={`${calc.daysRecorded} days · ${exceptions} exceptions · est. ${formatMoney(calc.total)} · due ${fmtShortDate(calc.deadlines.due)}`} onClick={() => monthClaim ? openClaim(monthClaim.id) : setNewClaim(true)}/>
      <StatCard icon={<ReceiptText/>} tone="green" label="Last Claim" value={lastClaim ? CLAIM_STATUS_LABEL[lastClaim.status] : '—'}
        actionLabel={lastClaim ? `${monthLabel(lastClaim.month)} · ${[lastClaim.submitted ? `submitted ${formatMoney(lastClaim.submitted.amount)}` : '', lastClaim.approved ? `approved ${formatMoney(lastClaim.approved.amount)}` : '', lastPaid ? `paid ${formatMoney(lastPaid)}` : ''].filter(Boolean).join(' · ') || formatMoney(lastClaim.amount)}` : 'See claims history'} onClick={() => lastClaim ? openClaim(lastClaim.id) : go('claims')}/>
      <StatCard icon={<RefreshCw/>} tone="amber" label="Renewal Due" value={renewal ? fmtShortDate(renewal) : 'Not set'}
        actionLabel={renewal ? `${daysUntil(renewal) < 0 ? `${Math.abs(daysUntil(renewal))} days past` : `${daysUntil(renewal)} days left`} · ${overdue.length + soon.length} items due soon · ${missingForms} forms missing` : 'Set renewal date'} onClick={() => tasks.length ? go('compliance') : setRenewalOpen(true)}/>
    </section>
    <section className="cacfp-lower">
      <article className="panel">
        <header><h2><AlertTriangle size={17} className="head-icon"/> Needs attention</h2></header>
        {attention.length ? <div className="attention-links">{attention.map((item, index) => <button key={index} onClick={() => go(item.target)}><span className="attention-glyph"><AlertTriangle size={16}/></span><span>{item.text}</span><ChevronRight size={15}/></button>)}</div> : <p className="table-empty">Nothing missing for {monthLabel(month)}.</p>}
      </article>
      <article className="panel">
        <header><h2>What each claim status means</h2>{!monthClaim ? <Button className="button-soft button-compact" onClick={() => setNewClaim(true)}><CalendarPlus size={14}/> Start {monthLabel(month)}</Button> : null}</header>
        <dl className="status-legend">
          <div><dt>Internal draft</dt><dd>Working records during or after the month. Not an official claim.</dd></div>
          <div><dt>Ready for submission</dt><dd>Certified by a claim preparer; that snapshot is locked.</dd></div>
          <div><dt>Submitted externally</dt><dd>Filed with the state or sponsor, with its confirmation number.</dd></div>
          <div><dt>Approved or denied</dt><dd>Recorded from the state’s or sponsor’s notice.</dd></div>
          <div><dt>Paid</dt><dd>Reimbursement received and matched to the approved amount.</dd></div>
        </dl>
      </article>
    </section>
    {newClaim ? <NewClaimModal data={data} onClose={() => setNewClaim(false)} onStarted={openClaim}/> : null}
    {renewalOpen ? <RenewalModal data={data} onClose={() => setRenewalOpen(false)}/> : null}
  </>;
}

/** Center-wide totals entered before the per-child roster. Kept as they were, read-only. */
function OlderTotals({ data }: { data: DashboardData }) {
  const [open, setOpen] = useState(false);
  if (!data.meals.length) return null;
  return <article className="panel table-panel">
    <header><h2>Older manual totals</h2><span className="row-actions"><button className="link-button" onClick={() => setOpen(value => !value)}>{open ? 'Hide' : `Show ${data.meals.length} records`}</button><Button className="button-ghost button-compact" onClick={() => downloadCsv('cacfp-older-meal-totals', legacyMealReport(data))}><Download size={14}/> CSV</Button></span></header>
    {open ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Date</th><th>Meal</th><th>Children</th><th>Adults</th><th>Recorded by</th></tr></thead>
      <tbody>{[...data.meals].sort((a, b) => b.date.localeCompare(a.date)).map(record => <tr key={record.id}><td>{fmtShortDate(record.date)}</td><td className="capitalize">{record.meal}</td><td>{record.childCount}</td><td>{record.adultCount}</td><td>{record.recordedBy}</td></tr>)}</tbody>
    </table></div> : null}
    <p className="empty-note">These center-wide counts were entered before meals were recorded child by child. They stay on record but aren’t used in claim estimates, because they can’t show who was served.</p>
  </article>;
}

export function CacfpTab({ data }: { data: DashboardData }) {
  const [section, setSection] = useState<Section>('overview');
  const [claimId, setClaimId] = useState<string | null>(null);
  const openClaim = (id: string) => { setClaimId(id); setSection('claims'); };
  return <>
    <SectionHead title="CACFP — Food Program" subtitle="Point-of-service meal counts, eligibility, menus, claims and the records behind them."/>
    <nav className="licensing-subnav" aria-label="CACFP sections">{SECTIONS.map(({ id, label, icon: Icon }) => <button key={id} className={section === id ? 'active' : ''} onClick={() => { setSection(id); if (id === 'claims') setClaimId(null); }}><Icon size={15}/>{label}</button>)}</nav>
    {section === 'overview' ? <Overview data={data} go={setSection} openClaim={openClaim}/> : null}
    {section === 'meals' ? <><MealRoster data={data} director/><OlderTotals data={data}/></> : null}
    {section === 'eligibility' ? <EligibilitySection data={data}/> : null}
    {section === 'menus' ? <MenusSection data={data}/> : null}
    {section === 'claims' ? <ClaimsSection data={data} openId={claimId} onOpen={setClaimId}/> : null}
    {section === 'ledger' ? <LedgerSection data={data}/> : null}
    {section === 'compliance' ? <ComplianceSection data={data}/> : null}
    {section === 'reports' ? <ReportsSection data={data}/> : null}
    {section === 'settings' ? <SettingsSection data={data}/> : null}
    <p className="cacfp-disclaimer">Child Care Compass prepares CACFP records and claim estimates. It doesn’t certify compliance or file official claims; confirm rules and methods with your state agency or sponsor.</p>
  </>;
}
