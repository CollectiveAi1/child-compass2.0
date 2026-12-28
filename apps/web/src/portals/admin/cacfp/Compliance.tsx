import { useState } from 'react';
import { CheckCircle2, ListPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import type { CacfpTask, CacfpTaskKind, DashboardData } from '@compass/shared';
import { RETENTION_NOTE, TASK_KIND_LABEL } from '@compass/shared';
import { Button, Modal } from '../../../components/ui';
import { useAddCacfpTask, useAddStarterTasks, useDeleteCacfpTask, useUpdateCacfpTask } from '../../../hooks/useCompass';
import { daysUntil, fmtShortDate, todayIso } from '../common';
import { errorText, settingsOf } from './model';

/** Open items, soonest first, then the done ones. */
export function sortedTasks(data: DashboardData): CacfpTask[] {
  const tasks = data.cacfpTasks ?? [];
  return [...tasks.filter(task => !task.completedOn).sort((a, b) => a.dueDate.localeCompare(b.dueDate)), ...tasks.filter(task => task.completedOn).sort((a, b) => b.completedOn!.localeCompare(a.completedOn!))];
}

export function ComplianceSection({ data }: { data: DashboardData }) {
  const [editing, setEditing] = useState<CacfpTask | 'new' | null>(null);
  const [completing, setCompleting] = useState<CacfpTask | null>(null);
  const starter = useAddStarterTasks();
  const remove = useDeleteCacfpTask();
  const settings = settingsOf(data);
  const tasks = sortedTasks(data);
  return <>
    <div className="menu-toolbar">
      <Button className="button-primary button-compact" onClick={() => setEditing('new')}><Plus size={14}/> Add item</Button>
      {settings.state === 'OH' ? <Button className="button-soft button-compact" disabled={starter.isPending} onClick={() => void starter.mutateAsync({})}><ListPlus size={14}/> Add Ohio checklist</Button> : null}
    </div>
    {settings.agreementEnd ? <p className="roster-note">CACFP agreement period: {settings.agreementStart ? fmtShortDate(settings.agreementStart) : '—'} to {fmtShortDate(settings.agreementEnd)} ({daysUntil(settings.agreementEnd)} days left).</p> : null}
    <article className="panel table-panel">
      <header><h2>Renewals, training and deadlines</h2><span className="muted-count">{tasks.filter(task => !task.completedOn).length} open</span></header>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Item</th><th>Due</th><th>Owner</th><th>Status</th><th></th></tr></thead>
        <tbody>{tasks.map(task => { const left = daysUntil(task.dueDate); return <tr key={task.id} className={task.completedOn ? 'done-row' : ''}>
          <td><b>{task.title}</b><small>{TASK_KIND_LABEL[task.kind]}{task.repeatsYearly ? ' · yearly' : ''}{task.notes ? ` · ${task.notes}` : ''}</small></td>
          <td>{fmtShortDate(task.dueDate)}<small>{task.dueDate.slice(0, 4)}</small></td><td>{task.owner || '—'}</td>
          <td>{task.completedOn ? <span className="pill pill-teal">Done {fmtShortDate(task.completedOn)}</span> : <span className={`pill pill-${left < 0 ? 'red' : left <= 30 ? 'amber' : 'blue'}`}>{left < 0 ? `${Math.abs(left)} days late` : `${left} days left`}</span>}{task.completedOn && !task.evidence && !task.evidenceDocumentId ? <small>No proof attached</small> : null}</td>
          <td><span className="row-actions">{!task.completedOn ? <Button className="button-soft button-compact" onClick={() => setCompleting(task)}><CheckCircle2 size={14}/> Done</Button> : null}<Button className="button-ghost button-compact" aria-label="Edit item" onClick={() => setEditing(task)}><Pencil size={14}/></Button><Button className="button-ghost button-compact" aria-label="Remove item" onClick={() => { if (window.confirm(`Remove "${task.title}"?`)) void remove.mutateAsync({ id: task.id }); }}><Trash2 size={14}/></Button></span></td>
        </tr>; })}</tbody>
      </table></div>
      {!tasks.length ? <p className="table-empty">Nothing tracked yet. Add your agreement renewal, annual application, staff and civil rights training.</p> : null}
      <p className="empty-note">{RETENTION_NOTE} Dates in the Ohio checklist follow the April 2026 policy; check them against your own agreement and sponsor.</p>
    </article>
    {editing ? <TaskModal existing={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)}/> : null}
    {completing ? <CompleteModal data={data} task={completing} onClose={() => setCompleting(null)}/> : null}
  </>;
}

function TaskModal({ existing, onClose }: { existing?: CacfpTask; onClose: () => void }) {
  const add = useAddCacfpTask();
  const update = useUpdateCacfpTask();
  const [form, setForm] = useState({ title: existing?.title ?? '', kind: existing?.kind ?? 'other' as CacfpTaskKind, dueDate: existing?.dueDate ?? '', owner: existing?.owner ?? 'Director', notes: existing?.notes ?? '', repeatsYearly: existing?.repeatsYearly ?? false });
  const [error, setError] = useState('');
  return <Modal title={existing ? 'Edit item' : 'Add a renewal or deadline'} eyebrow="Compliance" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { if (existing) await update.mutateAsync({ id: existing.id, ...form }); else await add.mutateAsync(form); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save this item.')); }
    }}>
      <label>What is due<input required maxLength={160} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })}/></label>
      <div className="form-row"><label>Kind<select value={form.kind} onChange={event => setForm({ ...form, kind: event.target.value as CacfpTaskKind })}>{(Object.keys(TASK_KIND_LABEL) as CacfpTaskKind[]).map(kind => <option key={kind} value={kind}>{TASK_KIND_LABEL[kind]}</option>)}</select></label>
        <label>Due<input type="date" required value={form.dueDate} onChange={event => setForm({ ...form, dueDate: event.target.value })}/></label></div>
      <label>Owner<input maxLength={80} value={form.owner} onChange={event => setForm({ ...form, owner: event.target.value })}/></label>
      <label className="checkbox-line"><input type="checkbox" checked={form.repeatsYearly} onChange={event => setForm({ ...form, repeatsYearly: event.target.checked })}/> Repeats every year (marking it done lines up next year’s)</label>
      <label>Notes<textarea rows={2} maxLength={500} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })}/></label>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={add.isPending || update.isPending}>Save</Button></div>
    </form>
  </Modal>;
}

function CompleteModal({ data, task, onClose }: { data: DashboardData; task: CacfpTask; onClose: () => void }) {
  const update = useUpdateCacfpTask();
  const [completedOn, setCompletedOn] = useState(todayIso());
  const [evidence, setEvidence] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [error, setError] = useState('');
  return <Modal title={task.title} eyebrow="Mark done" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await update.mutateAsync({ id: task.id, completedOn, evidence: evidence || undefined, evidenceDocumentId: documentId || undefined }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save this.')); }
    }}>
      <label>Completed on<input type="date" required max={todayIso()} value={completedOn} onChange={event => setCompletedOn(event.target.value)}/></label>
      <label>Proof of completion<input maxLength={300} value={evidence} placeholder="e.g. CRRS confirmation number, training sign-in sheet" onChange={event => setEvidence(event.target.value)}/></label>
      <label>Or link a file<select value={documentId} onChange={event => setDocumentId(event.target.value)}><option value="">None</option>{data.documents.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select></label>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={update.isPending}>Mark done</Button></div>
    </form>
  </Modal>;
}
