import { useState } from 'react';
import { Download, FileStack, History, Printer } from 'lucide-react';
import type { DashboardData, ReportTable } from '@compass/shared';
import { RETENTION_NOTE } from '@compass/shared';
import { Button } from '../../../components/ui';
import { downloadCsv, printReport } from '../../../lib/reports';
import { todayIso } from '../common';
import { attendanceReport, auditPacket, auditReport, dailyCountsReport, eligibilityReport, ledgerReport, menuReport, participantReport, reconciliationReport, tasksReport } from './reports';

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

export function ReportsSection({ data }: { data: DashboardData }) {
  const [from, setFrom] = useState(monthStart(todayIso()));
  const [to, setTo] = useState(todayIso());
  const [showHistory, setShowHistory] = useState(false);
  const reports: { id: string; name: string; description: string; build: () => ReportTable }[] = [
    { id: 'daily', name: 'Daily and monthly meal counts', description: 'By classroom and service, with present, claimable, excluded and adult counts.', build: () => dailyCountsReport(data, from, to) },
    { id: 'participant', name: 'Point-of-service records', description: 'Every child marked, who marked them and when, and why any meal is excluded.', build: () => participantReport(data, from, to) },
    { id: 'attendance', name: 'Attendance comparison', description: 'Attendance for the same days, to compare with meal counts.', build: () => attendanceReport(data, from, to) },
    { id: 'eligibility', name: 'Eligibility roster and expirations', description: 'Enrollment forms, categories, determinations and renewal dates.', build: () => eligibilityReport(data) },
    { id: 'menus', name: 'Menus and food service records', description: 'Planned and actually served menus, components and documentation.', build: () => menuReport(data, from, to) },
    { id: 'ledger', name: 'Operating costs and receipts', description: 'Food program costs, income and review status for the range.', build: () => ledgerReport(data, from, to) },
    { id: 'reconcile', name: 'Payment reconciliation', description: 'Certified, submitted, approved and paid amounts for every claim.', build: () => reconciliationReport(data) },
    { id: 'tasks', name: 'Renewals and training', description: 'Deadlines, owners and proof of completion.', build: () => tasksReport(data) },
  ];
  const history = (data.cacfpAudit ?? []).slice(-200).reverse();
  return <>
    <div className="menu-toolbar">
      <label className="inline-date">From<input type="date" value={from} max={to} onChange={event => setFrom(event.target.value || from)}/></label>
      <label className="inline-date">To<input type="date" value={to} min={from} max={todayIso()} onChange={event => setTo(event.target.value || to)}/></label>
      <Button className="button-primary" onClick={() => printReport(auditPacket(data, from, to), data.center.name)}><FileStack size={16}/> Print audit packet</Button>
    </div>
    <p className="field-hint">The audit packet puts the claim snapshots, eligibility, attendance, point-of-service meal counts, menus, money, training and the change history for this range into one printable record (use Save as PDF). Reports only include what your sign-in can see.</p>
    <section className="report-grid cacfp-reports">{reports.map(report => <article key={report.id} className="panel report-card">
      <div><h3>{report.name}</h3><p>{report.description}</p></div>
      <div className="report-actions"><Button className="button-soft button-compact" onClick={() => printReport(report.build(), data.center.name)}><Printer size={14}/> Print</Button><Button className="button-ghost button-compact" onClick={() => downloadCsv(`cacfp-${report.id}-${from}-to-${to}`, report.build())}><Download size={14}/> CSV</Button></div>
    </article>)}</section>
    <article className="panel table-panel">
      <header><h2><History size={17} className="head-icon"/> Change history</h2><span className="row-actions"><button className="link-button" onClick={() => setShowHistory(value => !value)}>{showHistory ? 'Hide' : `Show latest ${history.length}`}</button><Button className="button-ghost button-compact" onClick={() => downloadCsv(`cacfp-change-history-${from}-to-${to}`, auditReport(data, from, to))}><Download size={14}/> CSV</Button></span></header>
      {showHistory ? <div className="table-scroll"><table className="data-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Reason</th></tr></thead>
        <tbody>{history.map(entry => <tr key={entry.id}><td>{new Date(entry.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</td><td>{entry.userName}</td><td>{entry.summary}</td><td>{entry.reason ?? ''}</td></tr>)}</tbody>
      </table></div> : null}
      <p className="empty-note">Every CACFP change is recorded with who made it, when, what it was before and after, and why. Entries can’t be edited or removed. {RETENTION_NOTE}</p>
    </article>
  </>;
}
