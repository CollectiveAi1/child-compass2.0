import { useState } from 'react';
import { DollarSign, Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import type { CacfpExpense, DashboardData, ExpenseCategory } from '@compass/shared';
import { EXPENSE_CATEGORIES, EXPENSE_LABEL, formatMoney, mayActOnClaims } from '@compass/shared';
import { Button, Modal } from '../../../components/ui';
import { useAddCacfpExpense, useDeleteCacfpExpense, useUpdateCacfpExpense, type CacfpExpenseInput } from '../../../hooks/useCompass';
import { useSession } from '../../../lib/session';
import { printReport } from '../../../lib/reports';
import { fmtShortDate, StatCard, todayIso } from '../common';
import { centsFrom, errorText, monthLabel, settingsOf } from './model';
import { ledgerReport, reconciliationReport } from './reports';

const charged = (item: CacfpExpense) => Math.round(item.amount * item.allocationPercent / 100);

/** The food program's own ledger, kept apart from tuition. */
export function LedgerSection({ data }: { data: DashboardData }) {
  const user = useSession(state => state.user)!;
  const allowed = mayActOnClaims(settingsOf(data), user, 'financial');
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [editing, setEditing] = useState<CacfpExpense | 'new' | null>(null);
  const remove = useDeleteCacfpExpense();
  const lines = (data.cacfpExpenses ?? []).filter(item => item.date.startsWith(month)).sort((a, b) => b.date.localeCompare(a.date));
  const year = month.slice(0, 4);
  const ytd = (data.cacfpExpenses ?? []).filter(item => item.date.startsWith(year) && item.date.slice(0, 7) <= month);
  const sum = (items: CacfpExpense[], kind: 'expense' | 'income') => items.filter(item => item.kind === kind).reduce((total, item) => total + charged(item), 0);
  const reimbursed = data.cacfpClaims.flatMap(claim => claim.payments ?? []).filter(payment => payment.date.startsWith(month)).reduce((total, payment) => total + payment.amount, 0);
  const reimbursedYtd = data.cacfpClaims.flatMap(claim => claim.payments ?? []).filter(payment => payment.date.startsWith(year) && payment.date.slice(0, 7) <= month).reduce((total, payment) => total + payment.amount, 0);
  const from = `${month}-01`; const to = `${month}-31`;
  return <>
    <div className="menu-toolbar">
      <label className="inline-date">Month<input type="month" value={month} onChange={event => setMonth(event.target.value || todayIso().slice(0, 7))}/></label>
      <Button className="button-soft button-compact" onClick={() => printReport([ledgerReport(data, from, to), ledgerReport(data, `${year}-01-01`, to), reconciliationReport(data)], data.center.name)}><Printer size={14}/> Monthly & year-to-date report</Button>
      {allowed ? <Button className="button-primary button-compact" onClick={() => setEditing('new')}><Plus size={14}/> Add entry</Button> : null}
    </div>
    <section className="stat-grid stat-grid-4">
      <StatCard icon={<DollarSign/>} tone="red" label={`Costs · ${monthLabel(month)}`} value={formatMoney(sum(lines, 'expense'))} sub={`Year to date ${formatMoney(sum(ytd, 'expense'))}`}/>
      <StatCard icon={<DollarSign/>} tone="green" label="Reimbursements received" value={formatMoney(reimbursed)} sub={`Year to date ${formatMoney(reimbursedYtd)}`}/>
      <StatCard icon={<DollarSign/>} tone="blue" label="Other program income" value={formatMoney(sum(lines, 'income'))} sub={`Year to date ${formatMoney(sum(ytd, 'income'))}`}/>
      <StatCard icon={<DollarSign/>} tone="amber" label="Waiting for review" value={lines.filter(item => item.review === 'pending').length} sub="Not yet marked allowable"/>
    </section>
    <article className="panel table-panel">
      <header><h2>Ledger · {monthLabel(month)}</h2><span className="muted-count">Kept apart from tuition and billing</span></header>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Date</th><th>Category</th><th>Vendor / source</th><th>Amount</th><th>Charged</th><th>Review</th><th></th></tr></thead>
        <tbody>{lines.map(item => <tr key={item.id}>
          <td>{fmtShortDate(item.date)}</td><td>{item.category === 'program_income' ? 'Program income' : EXPENSE_LABEL[item.category]}<small>{item.kind === 'income' ? 'Income' : 'Expense'}</small></td>
          <td><b>{item.vendor}</b>{item.notes ? <small>{item.notes}</small> : null}</td><td>{formatMoney(item.amount)}</td>
          <td>{formatMoney(charged(item))}{item.allocationPercent !== 100 ? <small>{item.allocationPercent}% to the food program</small> : null}</td>
          <td><span className={`pill pill-${item.review === 'allowable' ? 'teal' : item.review === 'pending' ? 'amber' : 'red'}`}>{item.review === 'not_allowable' ? 'Not allowable' : item.review === 'allowable' ? 'Allowable' : 'Pending review'}</span></td>
          <td>{allowed ? <span className="row-actions"><Button className="button-ghost button-compact" aria-label="Edit entry" onClick={() => setEditing(item)}><Pencil size={14}/></Button><Button className="button-ghost button-compact" aria-label="Remove entry" onClick={async () => { const why = window.prompt('Why remove this entry? This goes into the change history.'); if (why?.trim()) await remove.mutateAsync({ id: item.id, reason: why.trim() }); }}><Trash2 size={14}/></Button></span> : null}</td>
        </tr>)}</tbody>
      </table></div>
      {!lines.length ? <p className="table-empty">No entries this month.</p> : null}
      {!allowed ? <p className="field-hint">Only the directors named as financial reviewers in settings can add or change entries.</p> : null}
    </article>
    {editing ? <ExpenseModal data={data} existing={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)}/> : null}
  </>;
}

function ExpenseModal({ data, existing, onClose }: { data: DashboardData; existing?: CacfpExpense; onClose: () => void }) {
  const add = useAddCacfpExpense();
  const update = useUpdateCacfpExpense();
  const [form, setForm] = useState({ date: existing?.date ?? todayIso(), kind: existing?.kind ?? 'expense' as CacfpExpense['kind'], category: existing?.category ?? 'food' as CacfpExpense['category'], vendor: existing?.vendor ?? '', amount: existing ? (existing.amount / 100).toFixed(2) : '', allocationPercent: String(existing?.allocationPercent ?? 100), receiptDocumentId: existing?.receiptDocumentId ?? '', review: existing?.review ?? 'pending' as CacfpExpense['review'], notes: existing?.notes ?? '' });
  const [error, setError] = useState('');
  return <Modal title={existing ? 'Edit ledger entry' : 'Add ledger entry'} eyebrow="Food program ledger" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      const input: CacfpExpenseInput = { date: form.date, kind: form.kind, category: form.kind === 'income' ? 'program_income' : form.category, vendor: form.vendor, amount: centsFrom(form.amount), allocationPercent: Number(form.allocationPercent) || 0, receiptDocumentId: form.receiptDocumentId || undefined, review: form.review, notes: form.notes || undefined };
      try { if (existing) await update.mutateAsync({ id: existing.id, ...input }); else await add.mutateAsync(input); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save this entry.')); }
    }}>
      <div className="form-row"><label>Date<input type="date" required value={form.date} onChange={event => setForm({ ...form, date: event.target.value })}/></label>
        <label>Type<select value={form.kind} onChange={event => setForm({ ...form, kind: event.target.value as CacfpExpense['kind'] })}><option value="expense">Expense</option><option value="income">Program income</option></select></label></div>
      {form.kind === 'expense' ? <label>Category<select value={form.category} onChange={event => setForm({ ...form, category: event.target.value as ExpenseCategory })}>{EXPENSE_CATEGORIES.map(item => <option key={item} value={item}>{EXPENSE_LABEL[item]}</option>)}</select></label> : null}
      <label>Vendor or source<input required maxLength={120} value={form.vendor} onChange={event => setForm({ ...form, vendor: event.target.value })}/></label>
      <div className="form-row"><label>Amount ($)<input type="number" required min={0.01} step="0.01" value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })}/></label>
        <label>Share charged to the food program (%)<input type="number" min={0} max={100} value={form.allocationPercent} onChange={event => setForm({ ...form, allocationPercent: event.target.value })}/></label></div>
      <label>Receipt<select value={form.receiptDocumentId} onChange={event => setForm({ ...form, receiptDocumentId: event.target.value })}><option value="">None linked</option>{data.documents.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select><span className="field-hint">Upload receipts under Files, then link them here.</span></label>
      <label>Review<select value={form.review} onChange={event => setForm({ ...form, review: event.target.value as CacfpExpense['review'] })}><option value="pending">Pending review</option><option value="allowable">Allowable</option><option value="not_allowable">Not allowable</option></select></label>
      <label>Notes<textarea rows={2} maxLength={500} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })}/></label>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={add.isPending || update.isPending}>Save entry</Button></div>
    </form>
  </Modal>;
}
