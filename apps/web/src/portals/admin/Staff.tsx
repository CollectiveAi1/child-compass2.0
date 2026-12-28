import { useState, type ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import { BadgeCheck, BookOpenCheck, CalendarClock, Download, Eye, EyeOff, GraduationCap, FileText, FolderOpen, Mail, Paperclip, Pencil, Phone, Printer, Share2, ShieldAlert, Timer, Trash2, Upload, UserPlus, Users, X } from 'lucide-react';
import type { CenterDocument, CredentialKind, DashboardData, EmailChangeResult, EmploymentType, InviteResult, ShiftTimes, StaffCredential, StaffImmunization, User, Weekday, WorkSchedule } from '@compass/shared';
import { CREDENTIAL_KIND_LABELS, CREDENTIAL_KINDS, DOCUMENT_CATEGORIES, formatMinutes, timeEntryMinutes, WEEKDAY_LABELS, WEEKDAYS, weekMondayOf } from '@compass/shared';
import { Avatar, Button, Modal } from '../../components/ui';
import { FileForm } from '../../components/FileCabinet';
import { useAddStaff, useAddTimeEntry, useChangeStaffEmail, useDeleteDocument, useDeleteTimeEntry, useUpdateStaff } from '../../hooks/useCompass';
import { LockedEmailField } from './changeEmail';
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

const dollars = (cents?: number) => cents === undefined ? '' : (cents / 100).toFixed(2);
const toCents = (value: string) => value.trim() === '' ? undefined : Math.round(Number(value) * 100);
const timeLabel = (time: string) => { const [h, m] = time.split(':').map(Number); return `${((h! + 11) % 12) + 1}:${String(m).padStart(2, '0')}${h! < 12 ? 'am' : 'pm'}`; };
const DAY_SHORT: Record<Weekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

/** "Mon–Fri 7:00am–3:30pm · Sat 8:00am–12:00pm", joining days in a row with the same hours. */
export function scheduleSummary(schedule?: WorkSchedule): string {
  if (!schedule) return '';
  const parts: string[] = [];
  let run: Weekday[] = [];
  const flush = () => {
    if (!run.length) return;
    const shift = schedule[run[0]!]!;
    parts.push(`${DAY_SHORT[run[0]!]}${run.length > 1 ? `–${DAY_SHORT[run.at(-1)!]}` : ''} ${timeLabel(shift.start)}–${timeLabel(shift.end)}`);
    run = [];
  };
  for (const day of WEEKDAYS) {
    const shift = schedule[day];
    const last = run.at(-1);
    if (shift && last && schedule[last]!.start === shift.start && schedule[last]!.end === shift.end) run.push(day);
    else { flush(); if (shift) run = [day]; }
  }
  flush();
  return parts.join(' · ');
}

const kindOf = (credential: StaffCredential): CredentialKind => credential.kind ?? 'credential';
const KIND_ICON: Record<CredentialKind, ReactNode> = { credential: <BadgeCheck size={13}/>, training: <BookOpenCheck size={13}/>, education: <GraduationCap size={13}/> };

function StaffModal({ data, member, onClose }: { data: DashboardData; member?: User; onClose: () => void }) {
  const create = useAddStaff();
  const update = useUpdateStaff();
  const changeEmail = useChangeStaffEmail();
  const [form, setForm] = useState({
    name: member?.name ?? '', email: member?.email ?? '', title: member?.title ?? 'Teacher', phone: member?.phone ?? '', classroomIds: member?.classroomIds ?? [], credentials: member?.credentials ?? [],
    hiredOn: member?.hiredOn ?? todayIso(), endedOn: member?.endedOn ?? '', employment: member?.employment ?? '' as EmploymentType | '', schedule: member?.schedule ?? {} as WorkSchedule,
  });
  const [record, setRecord] = useState({
    homeAddress: member?.staffPrivate?.homeAddress ?? '', payRate: dollars(member?.staffPrivate?.payRate), payBasis: member?.staffPrivate?.payBasis ?? 'hour' as 'hour' | 'year',
    medicalNotes: member?.staffPrivate?.medicalNotes ?? '', immunizations: member?.staffPrivate?.immunizations ?? [] as StaffImmunization[], tbTestDate: member?.staffPrivate?.tbTestDate ?? '',
  });
  const busy = create.isPending || update.isPending;
  const setCredential = (index: number, patch: Partial<StaffCredential>) => setForm(current => ({ ...current, credentials: current.credentials.map((credential, i) => i === index ? { ...credential, ...patch } : credential) }));
  const addCredential = (kind: CredentialKind) => setForm(current => ({ ...current, credentials: [...current.credentials, { kind, name: '', issued: todayIso(), expires: kind === 'credential' ? oneYearOn() : '' }] }));
  const setShift = (day: Weekday, shift: ShiftTimes | undefined) => setForm(current => {
    const schedule = { ...current.schedule };
    if (shift) schedule[day] = shift; else delete schedule[day];
    return { ...current, schedule };
  });
  const setShot = (index: number, patch: Partial<StaffImmunization>) => setRecord(current => ({ ...current, immunizations: current.immunizations.map((shot, i) => i === index ? { ...shot, ...patch } : shot) }));
  const [invites, setInvites] = useState<InviteResult[] | null>(null);
  const [error, setError] = useState('');
  const first = (member?.name ?? form.name).split(' ')[0] || 'this person';
  if (invites) return <Modal title={`${form.name} is on the team`} eyebrow="Center team" onClose={onClose}>
    <InviteNotice invites={invites}/>
    <div className="modal-actions"><Button className="button-primary" onClick={onClose}>Done</Button></div>
  </Modal>;
  return <Modal title={member ? `Edit ${member.name}` : 'Add team member'} eyebrow="Center team" onClose={onClose} wide>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      if (record.payRate.trim() && !(Number(record.payRate) >= 0)) { setError('Enter the pay rate as a number, like 15.50.'); return; }
      const staffPrivate = {
        homeAddress: record.homeAddress.trim(), payRate: toCents(record.payRate), payBasis: record.payBasis, medicalNotes: record.medicalNotes.trim(),
        immunizations: record.immunizations.filter(shot => shot.name.trim()), tbTestDate: record.tbTestDate,
      };
      const details = {
        title: form.title, phone: form.phone, classroomIds: form.classroomIds, credentials: form.credentials.map(credential => kindOf(credential) === 'education' ? { ...credential, expires: '' } : credential),
        hiredOn: form.hiredOn, endedOn: form.endedOn, employment: form.employment || null, schedule: form.schedule, staffPrivate,
      };
      try {
        if (member) { await update.mutateAsync({ staffId: member.id, name: form.name.trim(), ...details }); onClose(); return; }
        const sent = invitesFrom(await create.mutateAsync({ name: form.name, email: form.email, ...details })).filter(invite => invite.status !== 'skipped');
        if (sent.length) setInvites(sent); else onClose();
      } catch (err) { setError(err instanceof Error ? err.message : 'Could not save this team member.'); }
    }}>
      <div className="form-row">
        <label>Full name<input required maxLength={80} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })}/></label>
        <label>Email<input type="email" required value={form.email} disabled={!!member} title={member ? 'This email is how they sign in. Use Change email to correct it.' : undefined} onChange={event => setForm({ ...form, email: event.target.value })}/></label>
      </div>
      {member ? <LockedEmailField first={member.name.split(' ')[0] || 'This team member'} email={form.email} what="Child Care Compass"
        onChange={email => changeEmail.mutateAsync({ staffId: member.id, email }) as Promise<EmailChangeResult>} onChanged={result => setForm(current => ({ ...current, email: result.email }))}/> : null}
      <div className="form-row">
        <label>Title<input maxLength={60} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })}/></label>
        <label>Phone<input maxLength={30} value={form.phone} onChange={event => setForm({ ...form, phone: event.target.value })}/></label>
      </div>
      <fieldset className="mini-fieldset"><legend>Employment</legend>
        <div className="form-row form-row-3">
          <label>Hire date<input type="date" value={form.hiredOn} onChange={event => setForm({ ...form, hiredOn: event.target.value })}/></label>
          <label>End date<input type="date" value={form.endedOn} min={form.hiredOn || undefined} onChange={event => setForm({ ...form, endedOn: event.target.value })}/></label>
          <label>Full time or part time<select value={form.employment} onChange={event => setForm({ ...form, employment: event.target.value as EmploymentType | '' })}><option value="">Not set</option><option value="full_time">Full time</option><option value="part_time">Part time</option></select></label>
        </div>
        <small className="field-hint">Leave the end date blank while {first} still works here.</small>
      </fieldset>
      <fieldset className="mini-fieldset"><legend>Work schedule</legend>
        <div className="schedule-grid">{WEEKDAYS.map(day => { const shift = form.schedule[day]; return <div className="schedule-row" key={day}>
          <label className="checkbox-chip"><input type="checkbox" checked={!!shift} onChange={event => setShift(day, event.target.checked ? { start: '07:30', end: '16:00' } : undefined)}/>{WEEKDAY_LABELS[day]}</label>
          {shift ? <>
            <input type="time" aria-label={`${WEEKDAY_LABELS[day]} start`} required value={shift.start} onChange={event => setShift(day, { ...shift, start: event.target.value })}/>
            <input type="time" aria-label={`${WEEKDAY_LABELS[day]} end`} required value={shift.end} min={shift.start} onChange={event => setShift(day, { ...shift, end: event.target.value })}/>
          </> : <small className="schedule-off">Off</small>}
        </div>; })}</div>
      </fieldset>
      <fieldset className="mini-fieldset"><legend>Classrooms</legend>
        <div className="checkbox-row">{data.classrooms.map(room => <label key={room.id} className="checkbox-chip">
          <input type="checkbox" checked={form.classroomIds.includes(room.id)} onChange={event => setForm({ ...form, classroomIds: event.target.checked ? [...form.classroomIds, room.id] : form.classroomIds.filter(id => id !== room.id) })}/>
          {room.name}
        </label>)}</div>
      </fieldset>
      <fieldset className="mini-fieldset"><legend>Credentials, trainings and education</legend>
        {form.credentials.map((credential, index) => { const kind = kindOf(credential); return <div className="credential-edit-row" key={index}>
          <label>Type<select value={kind} onChange={event => { const next = event.target.value as CredentialKind; setCredential(index, { kind: next, ...(next === 'education' ? { expires: '' } : {}) }); }}>{CREDENTIAL_KINDS.map(option => <option key={option} value={option}>{CREDENTIAL_KIND_LABELS[option]}</option>)}</select></label>
          <label>Name<input required maxLength={80} value={credential.name} onChange={event => setCredential(index, { name: event.target.value })} placeholder={kind === 'education' ? 'High school diploma' : kind === 'training' ? 'Child abuse recognition' : 'CPR & First Aid'}/></label>
          <label>{kind === 'credential' ? 'Issued' : 'Completed'}<input type="date" value={credential.issued} onChange={event => setCredential(index, { issued: event.target.value })}/></label>
          {kind === 'education' ? <span className="credential-no-expiry">Never expires</span>
            : <label>Expires<input type="date" value={credential.expires} min={credential.issued || undefined} onChange={event => setCredential(index, { expires: event.target.value })} title="Leave blank if it doesn’t expire"/></label>}
          <button type="button" className="icon-button credential-remove" aria-label={`Remove ${credential.name || 'this item'}`} onClick={() => setForm(current => ({ ...current, credentials: current.credentials.filter((_, i) => i !== index) }))}><X size={16}/></button>
        </div>; })}
        <div className="checkbox-row">
          <Button type="button" className="button-ghost button-compact" onClick={() => addCredential('credential')}>+ Add credential</Button>
          <Button type="button" className="button-ghost button-compact" onClick={() => addCredential('training')}>+ Add training</Button>
          <Button type="button" className="button-ghost button-compact" onClick={() => addCredential('education')}>+ Add diploma or degree</Button>
        </div>
        <p className="field-hint">Leave Expires blank for anything that doesn’t expire.{member ? ` To keep a copy of a certificate, save here, then use Files on ${member.name.split(' ')[0]}’s card.` : ''}</p>
      </fieldset>
      <fieldset className="mini-fieldset private-fieldset"><legend><EyeOff size={12}/> Directors only</legend>
        <p className="field-hint">Only directors can see this section. Teachers, {first} included, and families never do.</p>
        <label>Home address<input maxLength={200} value={record.homeAddress} onChange={event => setRecord({ ...record, homeAddress: event.target.value })} placeholder="Street, city, state, ZIP"/></label>
        <div className="form-row form-row-3">
          <label>Pay rate (USD)<input inputMode="decimal" maxLength={12} value={record.payRate} onChange={event => setRecord({ ...record, payRate: event.target.value.replace(/[^\d.]/g, '') })} placeholder="15.50"/></label>
          <label>Paid<select value={record.payBasis} onChange={event => setRecord({ ...record, payBasis: event.target.value as 'hour' | 'year' })}><option value="hour">Per hour</option><option value="year">Per year (salary)</option></select></label>
          <label>TB test date<input type="date" max={todayIso()} value={record.tbTestDate} onChange={event => setRecord({ ...record, tbTestDate: event.target.value })}/></label>
        </div>
        <label>Medical information<textarea rows={3} maxLength={1000} value={record.medicalNotes} onChange={event => setRecord({ ...record, medicalNotes: event.target.value })} placeholder="Allergies, conditions or anything the center should know in an emergency"/></label>
        <div className="staff-immunizations">
          <small className="field-label">Immunizations</small>
          {record.immunizations.map((shot, index) => <div className="immunization-edit-row" key={index}>
            <input aria-label="Immunization" maxLength={80} required value={shot.name} onChange={event => setShot(index, { name: event.target.value })} placeholder="Flu, Tdap, MMR…"/>
            <input aria-label="Immunization date" type="date" max={todayIso()} value={shot.date} onChange={event => setShot(index, { date: event.target.value })}/>
            <button type="button" className="icon-button" aria-label={`Remove ${shot.name || 'this immunization'}`} onClick={() => setRecord(current => ({ ...current, immunizations: current.immunizations.filter((_, i) => i !== index) }))}><X size={16}/></button>
          </div>)}
          <Button type="button" className="button-ghost button-compact" onClick={() => setRecord(current => ({ ...current, immunizations: [...current.immunizations, { name: '', date: '' }] }))}>+ Add immunization</Button>
        </div>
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
        {member.employment ? <span>{member.employment === 'full_time' ? 'Full time' : 'Part time'}</span> : null}
        {member.hiredOn ? <span>Hired {fmtDate(member.hiredOn)}</span> : null}
        {member.endedOn ? <span className="staff-ended">{member.endedOn > todayIso() ? 'Last day' : 'Left'} {fmtDate(member.endedOn)}</span> : null}
        {member.schedule && scheduleSummary(member.schedule) ? <span><CalendarClock size={13}/> {scheduleSummary(member.schedule)}</span> : null}
        {member.role !== 'admin' ? <ResendInviteButton userId={member.id}/> : null}
      </div>
      <div className="credential-list">{(member.credentials ?? []).map(credential => <span key={credential.name + credential.expires} className={`credential-chip tone-${credentialTone(credential)}`} title={CREDENTIAL_KIND_LABELS[kindOf(credential)]}>{KIND_ICON[kindOf(credential)]}{credential.name}{credential.expires ? <small>exp {fmtDate(credential.expires)}</small> : null}{staffFilesOf(data, member.id).some(document => document.credential === credential.name) ? <Paperclip size={12} aria-label="Copy on file"/> : null}</span>)}
      {!member.credentials?.length ? <p className="empty-note">No credentials on file yet.</p> : null}</div>
    </article>)}</section>

    {adding ? <StaffModal data={data} onClose={() => setAdding(false)}/> : null}
    {editing ? <StaffModal data={data} member={editing} onClose={() => setEditing(null)}/> : null}
    <AnimatePresence>{filesMember ? <StaffFilesModal data={data} member={filesMember} onClose={() => setFilesFor(null)}/> : null}</AnimatePresence>
  </>;
}
