import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { BadgeCheck, Download, Eye, EyeOff, FileText, FolderOpen, Mail, Paperclip, Pencil, Phone, Printer, Share2, ShieldAlert, Timer, Trash2, Upload, UserPlus, Users, X } from 'lucide-react';
import type { CenterDocument, DashboardData, InviteResult, StaffCredential, User } from '@compass/shared';
import { DOCUMENT_CATEGORIES, formatMinutes, timeEntryMinutes, weekMondayOf } from '@compass/shared';
import { Avatar, Button, Modal } from '../../components/ui';
import { FileForm } from '../../components/FileCabinet';
import { useAddStaff, useAddTimeEntry, useDeleteDocument, useDeleteTimeEntry, useUpdateStaff } from '../../hooks/useCompass';
import { categoryLabel, downloadCenterFile, isStaffRecord } from '../../lib/files';
import { formatBytes } from '../../lib/reports';
import { useSession } from '../../lib/session';
import { downloadCsv, printReport } from '../../lib/reports';
import { staffReport, timesheetReport } from './reportDefs';
import { daysUntil, fmtDate, fmtShortDate, fmtTime, roomName, SectionHead, StatCard, todayIso } from './common';
import { InviteNotice, invitesFrom, ResendInviteButton } from './invites';

function credentialTone(credential: StaffCredential): 'ok' | 'warning' | 'expired' {
  if (!credential.expires) return 'ok';
  const days = daysUntil(credential.expires);
  return days < 0 ? 'expired' : days <= 30 ? 'warning' : 'ok';
}

const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const oneYearOn = () => { const date = new Date(); date.setFullYear(date.getFullYear() + 1); return date.toISOString().slice(0, 10); };

/** The files kept in one staff member's own staff file. */
export const staffFilesOf = (data: DashboardData, staffId: string) => data.documents.filter(document => isStaffRecord(document) && document.staffId === staffId);

// One staff member's own file: certificates, background checks, training
// records. Directors see every file here; the staff member sees the ones a
// director has not marked "Directors only". Families never see them.
export function StaffFilesModal({ data, member, onClose }: { data: DashboardData; member: User; onClose: () => void }) {
  const token = useSession(state => state.token)!;
  const remove = useDeleteDocument();
  const [uploading, setUploading] = useState<{ credential?: string } | null>(null);
  const [sharing, setSharing] = useState<CenterDocument | null>(null);
  const [error, setError] = useState('');
  const files = staffFilesOf(data, member.id);
  const credentials = (member.credentials ?? []).filter(credential => credential.name);
  const download = async (document: CenterDocument) => {
    setError('');
    try { await downloadCenterFile(document.id, document.name, token); } catch (failure) { setError(errorText(failure, 'Download failed.')); }
  };
  const destroy = async (document: CenterDocument) => {
    if (!window.confirm(`Remove “${document.name}” from ${member.name}’s staff file?`)) return;
    setError('');
    try { await remove.mutateAsync({ documentId: document.id }); } catch (failure) { setError(errorText(failure, 'Could not remove the file.')); }
  };
  if (sharing) return <FileForm data={data} categories={DOCUMENT_CATEGORIES} defaultCategory="personnel" defaultAudience="person" document={sharing} staffFile={{ staffId: member.id, credential: sharing.credential }} onClose={() => setSharing(null)}/>;
  if (uploading) return <FileForm data={data} categories={DOCUMENT_CATEGORIES} defaultCategory="personnel" defaultAudience="person" staffFile={{ staffId: member.id, credential: uploading.credential }} onClose={() => setUploading(null)}/>;
  return <Modal title={`${member.name}’s files`} eyebrow="Staff file" onClose={onClose} wide>
    <p className="muted-note">Certificates, background checks and other records for {member.name.split(' ')[0]}. Directors see every file here. {member.name.split(' ')[0]} sees the ones shared with them, and you can mark any file Directors only.</p>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {credentials.length ? <div className="staff-file-credentials">
      <h3>Credentials</h3>
      {credentials.map(credential => {
        const proof = files.filter(document => document.credential === credential.name);
        return <div className="staff-file-row" key={credential.name + credential.expires}>
          <span className={`credential-chip tone-${credentialTone(credential)}`}><BadgeCheck size={13}/>{credential.name}{credential.expires ? <small>exp {fmtDate(credential.expires)}</small> : null}</span>
          <span className="staff-file-proof">{proof.length ? proof.map(document => <button type="button" key={document.id} className="link-button" onClick={() => void download(document)}><Paperclip size={13}/> {document.name}</button>) : <small>No copy on file</small>}</span>
          <Button type="button" className="button-soft button-compact" onClick={() => setUploading({ credential: credential.name })}><Upload size={14}/> {proof.length ? 'Add another' : 'Attach copy'}</Button>
        </div>;
      })}
    </div> : null}
    <div className="staff-file-list">
      <header><h3>All files</h3><Button type="button" className="button-primary button-compact" onClick={() => setUploading({})}><Upload size={14}/> Upload file</Button></header>
      {files.length ? files.map(document => <div className="document-row" key={document.id}>
        <span className="doc-icon"><FileText size={16}/></span>
        <div><b>{document.name}</b><small className={`file-audience ${document.audience === 'admins' ? 'is-private' : ''}`}>{document.audience === 'admins' ? <><EyeOff size={12}/> Directors only</> : <><Eye size={12}/> {member.name.split(' ')[0]} and directors</>}</small><small>{categoryLabel(document.category)}{document.credential ? ` · ${document.credential}` : ''} · {formatBytes(document.size)} · {document.uploadedBy} · {fmtDate(document.uploadedAt.slice(0, 10))}</small>{document.note ? <small className="file-note">{document.note}</small> : null}</div>
        <div className="row-actions">
          <Button type="button" className="button-soft button-compact" aria-label={`Download ${document.name}`} onClick={() => void download(document)}><Download size={14}/></Button>
          <Button type="button" className="button-soft button-compact" aria-label={`Change who can see ${document.name}`} title="Who can see it" onClick={() => setSharing(document)}><Share2 size={14}/></Button>
          <Button type="button" className="button-ghost button-compact" aria-label={`Delete ${document.name}`} disabled={remove.isPending} onClick={() => void destroy(document)}><Trash2 size={14}/></Button>
        </div>
      </div>) : <p className="empty-note">No files in {member.name.split(' ')[0]}’s staff file yet.</p>}
    </div>
    <div className="modal-actions"><Button type="button" className="button-primary" onClick={onClose}>Done</Button></div>
  </Modal>;
}

function StaffModal({ data, member, onClose }: { data: DashboardData; member?: User; onClose: () => void }) {
  const create = useAddStaff();
  const update = useUpdateStaff();
  const [form, setForm] = useState({ name: member?.name ?? '', email: member?.email ?? '', title: member?.title ?? 'Teacher', phone: member?.phone ?? '', classroomIds: member?.classroomIds ?? [], credentials: member?.credentials ?? [] });
  const busy = create.isPending || update.isPending;
  const setCredential = (index: number, patch: Partial<StaffCredential>) => setForm(current => ({ ...current, credentials: current.credentials.map((credential, i) => i === index ? { ...credential, ...patch } : credential) }));
  const [invites, setInvites] = useState<InviteResult[] | null>(null);
  const [error, setError] = useState('');
  if (invites) return <Modal title={`${form.name} is on the team`} eyebrow="Center team" onClose={onClose}>
    <InviteNotice invites={invites}/>
    <div className="modal-actions"><Button className="button-primary" onClick={onClose}>Done</Button></div>
  </Modal>;
  return <Modal title={member ? `Edit ${member.name}` : 'Add team member'} eyebrow="Center team" onClose={onClose} wide>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try {
        if (member) { await update.mutateAsync({ staffId: member.id, name: form.name.trim(), title: form.title, phone: form.phone, classroomIds: form.classroomIds, credentials: form.credentials }); onClose(); return; }
        const sent = invitesFrom(await create.mutateAsync(form)).filter(invite => invite.status !== 'skipped');
        if (sent.length) setInvites(sent); else onClose();
      } catch (err) { setError(err instanceof Error ? err.message : 'Could not save this team member.'); }
    }}>
      <div className="form-row">
        <label>Full name<input required maxLength={80} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })}/></label>
        <label>Email<input type="email" required value={form.email} disabled={!!member} title={member ? 'This email is how they sign in, so it can’t be changed here.' : undefined} onChange={event => setForm({ ...form, email: event.target.value })}/></label>
      </div>
      {member ? <small className="field-hint">The email is how {member.name.split(' ')[0]} signs in, so it can’t be changed here.</small> : null}
      <div className="form-row">
        <label>Title<input maxLength={60} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })}/></label>
        <label>Phone<input maxLength={30} value={form.phone} onChange={event => setForm({ ...form, phone: event.target.value })}/></label>
      </div>
      <fieldset className="mini-fieldset"><legend>Classrooms</legend>
        <div className="checkbox-row">{data.classrooms.map(room => <label key={room.id} className="checkbox-chip">
          <input type="checkbox" checked={form.classroomIds.includes(room.id)} onChange={event => setForm({ ...form, classroomIds: event.target.checked ? [...form.classroomIds, room.id] : form.classroomIds.filter(id => id !== room.id) })}/>
          {room.name}
        </label>)}</div>
      </fieldset>
      <fieldset className="mini-fieldset"><legend>Credentials</legend>
        {form.credentials.map((credential, index) => <div className="credential-edit-row" key={index}>
          <label>Credential<input required maxLength={80} value={credential.name} onChange={event => setCredential(index, { name: event.target.value })} placeholder="CPR & First Aid"/></label>
          <label>Issued<input type="date" value={credential.issued} onChange={event => setCredential(index, { issued: event.target.value })}/></label>
          <label>Expires<input type="date" value={credential.expires} min={credential.issued || undefined} onChange={event => setCredential(index, { expires: event.target.value })}/></label>
          <button type="button" className="icon-button credential-remove" aria-label={`Remove ${credential.name || 'this credential'}`} onClick={() => setForm(current => ({ ...current, credentials: current.credentials.filter((_, i) => i !== index) }))}><X size={16}/></button>
        </div>)}
        <Button type="button" className="button-ghost button-compact" onClick={() => setForm({ ...form, credentials: [...form.credentials, { name: '', issued: todayIso(), expires: oneYearOn() }] })}>+ Add credential</Button>
        {member ? <p className="field-hint">To keep a copy of a certificate, save here, then use Files on {member.name.split(' ')[0]}’s card.</p> : null}
      </fieldset>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={busy}>{busy ? 'Saving…' : member ? 'Save changes' : 'Add team member'}</Button></div>
    </form>
  </Modal>;
}

// Manual timesheet correction: add a shift someone forgot to punch.
function TimeEntryModal({ data, onClose }: { data: DashboardData; onClose: () => void }) {
  const create = useAddTimeEntry();
  const [form, setForm] = useState({ userId: data.staff[0]?.id ?? '', date: todayIso(), timeIn: '08:00', timeOut: '16:00' });
  const [error, setError] = useState('');
  return <Modal title="Add a time entry" eyebrow="Timesheet correction" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try {
        await create.mutateAsync({ userId: form.userId, clockIn: new Date(`${form.date}T${form.timeIn}`).toISOString(), clockOut: new Date(`${form.date}T${form.timeOut}`).toISOString() });
        onClose();
      } catch (failure) { setError(errorText(failure, 'Could not add this time entry.')); }
    }}>
      <div className="form-row">
        <label>Team member<select value={form.userId} onChange={event => setForm({ ...form, userId: event.target.value })}>{data.staff.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
        <label>Date<input type="date" required max={todayIso()} value={form.date} onChange={event => setForm({ ...form, date: event.target.value })}/></label>
      </div>
      <div className="form-row">
        <label>Clock in<input type="time" required value={form.timeIn} onChange={event => setForm({ ...form, timeIn: event.target.value })}/></label>
        <label>Clock out<input type="time" required value={form.timeOut} onChange={event => setForm({ ...form, timeOut: event.target.value })}/></label>
      </div>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={create.isPending || form.timeOut <= form.timeIn}>{create.isPending ? 'Saving…' : 'Add entry'}</Button></div>
    </form>
  </Modal>;
}

function TimeClockSection({ data }: { data: DashboardData }) {
  const [addingEntry, setAddingEntry] = useState(false);
  const [staffFilter, setStaffFilter] = useState('all');
  const removeEntry = useDeleteTimeEntry();
  const week = weekMondayOf();
  const todayDate = todayIso();
  const staffName = (userId: string) => data.staff.find(member => member.id === userId)?.name ?? 'Former staff';
  const summary = data.staff.map(member => {
    const entries = data.timeEntries.filter(entry => entry.userId === member.id);
    const open = entries.find(entry => !entry.clockOut);
    const todayMinutes = entries.filter(entry => entry.date === todayDate).reduce((sum, entry) => sum + timeEntryMinutes(entry), 0);
    const weekMinutes = entries.filter(entry => entry.date >= week).reduce((sum, entry) => sum + timeEntryMinutes(entry), 0);
    return { member, open, todayMinutes, weekMinutes };
  });
  const log = [...data.timeEntries]
    .filter(entry => staffFilter === 'all' || entry.userId === staffFilter)
    .sort((a, b) => b.clockIn.localeCompare(a.clockIn));
  const report = () => timesheetReport(data);

  return <>
    <article className="panel table-panel">
      <header>
        <div><h2><Timer size={18} className="head-icon"/> Time clock — hours by team member</h2><p>Staff punch in and out from their own portal; totals update live.</p></div>
        <div className="row-actions">
          <Button className="button-soft" onClick={() => printReport(report(), data.center.name)}><Printer size={16}/> Print timesheet</Button>
          <Button className="button-soft" onClick={() => downloadCsv('staff-timesheet', report())}><Download size={16}/> CSV</Button>
          <Button className="button-primary" onClick={() => setAddingEntry(true)}><Timer size={16}/> Add entry</Button>
        </div>
      </header>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Team member</th><th>Status</th><th>Today</th><th>This week</th></tr></thead>
        <tbody>{summary.map(({ member, open, todayMinutes, weekMinutes }) => <tr key={member.id}>
          <td><span className="cell-person"><Avatar label={member.name} tone={member.role === 'admin' ? 'sky' : 'mint'} size="sm"/><b>{member.name}</b></span></td>
          <td>{open ? <span className="pill pill-good">On the clock since {fmtTime(open.clockIn)}</span> : <span className="pill pill-info">Clocked out</span>}</td>
          <td><strong>{formatMinutes(todayMinutes)}</strong></td>
          <td><strong>{formatMinutes(weekMinutes)}</strong></td>
        </tr>)}</tbody>
      </table></div>
    </article>

    <article className="panel table-panel">
      <header>
        <h2>Time log</h2>
        <select className="status-select" value={staffFilter} aria-label="Filter time log by team member" onChange={event => setStaffFilter(event.target.value)}>
          <option value="all">All staff</option>
          {data.staff.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </header>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Team member</th><th>Date</th><th>Clock in</th><th>Clock out</th><th>Hours</th><th></th></tr></thead>
        <tbody>{log.map(entry => <tr key={entry.id}>
          <td>{staffName(entry.userId)}</td>
          <td>{fmtShortDate(entry.date)}</td>
          <td>{fmtTime(entry.clockIn)}</td>
          <td>{entry.clockOut ? fmtTime(entry.clockOut) : <span className="pill pill-good">on the clock</span>}</td>
          <td><strong>{formatMinutes(timeEntryMinutes(entry))}</strong></td>
          <td><Button className="button-ghost button-compact" aria-label="Delete time entry" disabled={removeEntry.isPending} onClick={() => removeEntry.mutate({ entryId: entry.id })}><Trash2 size={14}/></Button></td>
        </tr>)}</tbody>
      </table></div>
      {!log.length ? <p className="empty-note">No time entries for this selection yet.</p> : null}
    </article>
    {addingEntry ? <TimeEntryModal data={data} onClose={() => setAddingEntry(false)}/> : null}
  </>;
}

export function StaffTab({ data }: { data: DashboardData }) {
  const [editing, setEditing] = useState<User | null>(null);
  const [adding, setAdding] = useState(false);
  const [filesFor, setFilesFor] = useState<string | null>(null);
  const filesMember = data.staff.find(member => member.id === filesFor);
  const expiring = data.staff.flatMap(member => (member.credentials ?? []).filter(credential => credentialTone(credential) !== 'ok').map(credential => ({ member, credential })));
  const report = () => staffReport(data);

  return <>
    <SectionHead title="Staff" subtitle="Your team, their classrooms, and credential compliance in one place.">
      <Button className="button-soft" onClick={() => printReport(report(), data.center.name)}><Printer size={16}/> Print</Button>
      <Button className="button-soft" onClick={() => downloadCsv('staff-roster', report())}><Download size={16}/> CSV</Button>
      <Button className="button-primary" onClick={() => setAdding(true)}><UserPlus size={16}/> Add team member</Button>
    </SectionHead>

    <section className="stat-grid stat-grid-4">
      <StatCard icon={<Users/>} tone="blue" label="Team Members" value={data.staff.length} sub={`${data.staff.filter(member => member.role === 'teacher').length} teachers on duty`}/>
      <StatCard icon={<BadgeCheck/>} tone="green" label="Credentials On File" value={data.staff.reduce((sum, member) => sum + (member.credentials?.length ?? 0), 0)} sub="Across the whole team"/>
      <StatCard icon={<ShieldAlert/>} tone={expiring.length ? 'amber' : 'teal'} label="Expiring Soon" value={expiring.length} sub={expiring.length ? 'Renew within 30 days' : 'Everything is current'}/>
      <StatCard icon={<Timer/>} tone="teal" label="On the Clock Now" value={data.timeEntries.filter(entry => !entry.clockOut).length} sub={`of ${data.staff.length} team members`}/>
    </section>

    <TimeClockSection data={data}/>

    {expiring.length ? <div className="alert-banner"><ShieldAlert size={17}/><p>{expiring.map(({ member, credential }) => `${member.name} — ${credential.name} ${daysUntil(credential.expires) < 0 ? 'expired' : `expires in ${daysUntil(credential.expires)} days`}`).join(' · ')}</p></div> : null}

    <section className="staff-grid">{data.staff.map(member => <article className="panel staff-card" key={member.id}>
      <header>
        <Avatar label={member.name} tone={member.role === 'admin' ? 'sky' : 'mint'}/>
        <div><h3>{member.name}</h3><p>{member.title ?? 'Teacher'}</p></div>
        <div className="row-actions">
          <Button className="button-soft button-compact" aria-label={`Files for ${member.name}`} onClick={() => setFilesFor(member.id)}><FolderOpen size={14}/> Files{staffFilesOf(data, member.id).length ? ` (${staffFilesOf(data, member.id).length})` : ''}</Button>
          <Button className="button-soft button-compact" aria-label={`Edit ${member.name}`} onClick={() => setEditing(member)}><Pencil size={14}/> Edit</Button>
        </div>
      </header>
      <div className="staff-meta">
        <span><Mail size={13}/> {member.email}</span>
        {member.phone ? <span><Phone size={13}/> {member.phone}</span> : null}
        <span><Users size={13}/> {member.classroomIds.map(id => roomName(data, id)).join(', ') || 'Center-wide'}</span>
        {member.hiredOn ? <span>Joined {fmtDate(member.hiredOn)}</span> : null}
        {member.role !== 'admin' ? <ResendInviteButton userId={member.id}/> : null}
      </div>
      <div className="credential-list">{(member.credentials ?? []).map(credential => <span key={credential.name + credential.expires} className={`credential-chip tone-${credentialTone(credential)}`}><BadgeCheck size={13}/>{credential.name}{credential.expires ? <small>exp {fmtDate(credential.expires)}</small> : null}{staffFilesOf(data, member.id).some(document => document.credential === credential.name) ? <Paperclip size={12} aria-label="Copy on file"/> : null}</span>)}
      {!member.credentials?.length ? <p className="empty-note">No credentials on file yet.</p> : null}</div>
    </article>)}</section>

    {adding ? <StaffModal data={data} onClose={() => setAdding(false)}/> : null}
    {editing ? <StaffModal data={data} member={editing} onClose={() => setEditing(null)}/> : null}
    <AnimatePresence>{filesMember ? <StaffFilesModal data={data} member={filesMember} onClose={() => setFilesFor(null)}/> : null}</AnimatePresence>
  </>;
}
