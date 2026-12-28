import { useState } from 'react';
import { CheckCircle2, ClipboardList, Download, Hourglass, Pencil, Plus, Printer, Trash2, UserPlus, Users } from 'lucide-react';
import type { DashboardData, EmailChangeResult, EnrollmentApplication, EnrollmentChild, EnrollmentGuardian, EnrollmentStatus, InviteResult } from '@compass/shared';
import { childAge, primaryGuardian } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { useAddEnrollment, useAddEnrollmentChild, useAddEnrollmentGuardian, useChangeGuardianEmail, useUpdateEnrollment } from '../../hooks/useCompass';
import { downloadCsv, printReport } from '../../lib/reports';
import { enrollmentReport } from './reportDefs';
import { fmtShortDate, roomName, SectionHead, StatCard, todayIso } from './common';
import { InviteNotice, invitesFrom } from './invites';
import { LockedEmailField } from './changeEmail';

const STATUS_FLOW: EnrollmentStatus[] = ['inquiry', 'toured', 'waitlist', 'approved', 'enrolled', 'declined'];
const STATUS_LABEL: Record<EnrollmentStatus, string> = { inquiry: 'New inquiry', toured: 'Toured', waitlist: 'Waitlist', approved: 'Approved', enrolled: 'Enrolled', declined: 'Declined' };

const emptyGuardian = (): EnrollmentGuardian => ({ name: '', relationship: '', phone: '', email: '', employer: '', employerPhone: '', workAddress: '' });
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
/** Drops blank optional fields so a guardian is saved without empty values. */
const tidyGuardian = (guardian: EnrollmentGuardian): EnrollmentGuardian => Object.fromEntries(Object.entries(guardian).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]).filter(([key, value]) => value !== '' || key === 'phone')) as unknown as EnrollmentGuardian;

function ChildFields({ child, index, onChange, onRemove, data, removable }: { child: EnrollmentChild; index: number; onChange: (index: number, patch: Partial<EnrollmentChild>) => void; onRemove?: (index: number) => void; data: DashboardData; removable: boolean }) {
  return <div className="family-child-row">
    <label>Child’s full name<input required maxLength={80} value={child.name} onChange={event => onChange(index, { name: event.target.value })}/></label>
    <label>Birthday<input type="date" required value={child.birthday} onChange={event => onChange(index, { birthday: event.target.value })}/></label>
    <label>Classroom<select value={child.classroomId} onChange={event => onChange(index, { classroomId: event.target.value })}>{data.classrooms.map(room => <option key={room.id} value={room.id}>{room.name} · {room.ageRange}</option>)}</select></label>
    {removable && onRemove ? <Button type="button" className="button-ghost button-compact remove-child" aria-label={`Remove child ${index + 1}`} onClick={() => onRemove(index)}><Trash2 size={14}/></Button> : <span/>}
  </div>;
}

function GuardianFields({ guardian, index, onChange, onRemove, removable, emailLocked = false, onChangeEmail }: { guardian: EnrollmentGuardian; index: number; onChange: (index: number, patch: Partial<EnrollmentGuardian>) => void; onRemove?: (index: number) => void; removable: boolean; emailLocked?: boolean; onChangeEmail?: (email: string) => Promise<EmailChangeResult> }) {
  return <div className="guardian-block">
    <div className="guardian-block-head">
      <span>{index === 0 ? 'Guardian 1 · primary contact' : `Guardian ${index + 1}`}</span>
      {removable && onRemove ? <Button type="button" className="button-ghost button-compact" aria-label={`Remove guardian ${index + 1}`} onClick={() => onRemove(index)}><Trash2 size={14}/></Button> : null}
    </div>
    <div className="form-row">
      <label>Full name<input required maxLength={80} value={guardian.name} onChange={event => onChange(index, { name: event.target.value })}/></label>
      <label>Relationship to child<input required maxLength={40} value={guardian.relationship} onChange={event => onChange(index, { relationship: event.target.value })} placeholder="Mother, Father, Grandparent…"/></label>
    </div>
    <div className="form-row">
      <label>Phone number<input required maxLength={30} value={guardian.phone} onChange={event => onChange(index, { phone: event.target.value })}/></label>
      <label>Email{index === 0 ? '' : ' (optional)'}<input type="email" required={index === 0 && !emailLocked} disabled={emailLocked} maxLength={120} value={guardian.email ?? ''} onChange={event => onChange(index, { email: event.target.value })}/></label>
    </div>
    {emailLocked && onChangeEmail ? <LockedEmailField first={guardian.name.split(' ')[0] || 'This guardian'} email={guardian.email ?? ''} what="the parent app"
      onChange={onChangeEmail} onChanged={result => onChange(index, { email: result.email })}/>
      : emailLocked ? <small className="field-hint">This email is how {guardian.name.split(' ')[0] || 'this guardian'} signs in to the parent app.</small> : null}
    <div className="form-row">
      <label>Employer name (optional)<input maxLength={120} value={guardian.employer ?? ''} onChange={event => onChange(index, { employer: event.target.value })} placeholder="Where they work"/></label>
      <label>Employer phone (optional)<input type="tel" maxLength={30} value={guardian.employerPhone ?? ''} onChange={event => onChange(index, { employerPhone: event.target.value })}/></label>
    </div>
    <label>Work address (optional)<input maxLength={160} value={guardian.workAddress ?? ''} onChange={event => onChange(index, { workAddress: event.target.value })} placeholder="Street, city, state, ZIP"/></label>
  </div>;
}

// One application per family: siblings and both guardians live on the same
// form, so a second child (or dad) never means starting the process over.
function NewApplicationModal({ data, onClose }: { data: DashboardData; onClose: () => void }) {
  const create = useAddEnrollment();
  const defaultRoom = data.classrooms[0]?.id ?? '';
  const [form, setForm] = useState({ homeAddress: '', requestedStart: todayIso(), notes: '' });
  const [guardians, setGuardians] = useState<EnrollmentGuardian[]>([emptyGuardian()]);
  const [children, setChildren] = useState<EnrollmentChild[]>([{ name: '', birthday: '', classroomId: defaultRoom }]);
  const setChild = (index: number, patch: Partial<EnrollmentChild>) => setChildren(current => current.map((child, i) => i === index ? { ...child, ...patch } : child));
  const setGuardian = (index: number, patch: Partial<EnrollmentGuardian>) => setGuardians(current => current.map((guardian, i) => i === index ? { ...guardian, ...patch } : guardian));
  const [error, setError] = useState('');
  return <Modal title="New family application" eyebrow="Enrollment Corner" onClose={onClose} wide>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await create.mutateAsync({ ...form, guardians: guardians.map(tidyGuardian), children }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save this application.')); }
    }}>
      <fieldset className="mini-fieldset"><legend>Guardians</legend>
        {guardians.map((guardian, index) => <GuardianFields key={index} guardian={guardian} index={index} onChange={setGuardian} onRemove={index => setGuardians(current => current.filter((_, i) => i !== index))} removable={guardians.length > 1}/>)}
        <Button type="button" className="button-teal button-compact" disabled={guardians.length >= 4} onClick={() => setGuardians(current => [...current, emptyGuardian()])}><Plus size={14}/> Add another guardian</Button>
      </fieldset>
      <div className="form-row">
        <label>Home address<input required maxLength={160} value={form.homeAddress} onChange={event => setForm({ ...form, homeAddress: event.target.value })} placeholder="Street, city, state, ZIP"/></label>
        <label>Requested start<input type="date" required value={form.requestedStart} onChange={event => setForm({ ...form, requestedStart: event.target.value })}/></label>
      </div>
      <fieldset className="mini-fieldset"><legend>Children on this application</legend>
        {children.map((child, index) => <ChildFields key={index} child={child} index={index} data={data} onChange={setChild} onRemove={index => setChildren(current => current.filter((_, i) => i !== index))} removable={children.length > 1}/>)}
        <Button type="button" className="button-teal button-compact" disabled={children.length >= 8} onClick={() => setChildren(current => [...current, { name: '', birthday: '', classroomId: defaultRoom }])}><Plus size={14}/> Add another child</Button>
      </fieldset>
      <label>Notes<textarea rows={3} maxLength={400} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} placeholder="How they found us, tour preferences, siblings…"/></label>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={create.isPending}>{create.isPending ? 'Saving…' : `Add application (${children.length} ${children.length === 1 ? 'child' : 'children'})`}</Button></div>
    </form>
  </Modal>;
}

// Adds a sibling to a family's existing application — same file, no restart.
function AddChildModal({ data, application, onClose }: { data: DashboardData; application: EnrollmentApplication; onClose: () => void }) {
  const append = useAddEnrollmentChild();
  const primary = primaryGuardian(application);
  const [child, setChild] = useState<EnrollmentChild>({ name: '', birthday: '', classroomId: data.classrooms[0]?.id ?? '' });
  return <Modal title={`Add a child to the ${primary.name.split(' ').at(-1)} family file`} eyebrow={`${primary.name} · ${application.children.length} ${application.children.length === 1 ? 'child' : 'children'} on file`} onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => { event.preventDefault(); await append.mutateAsync({ enrollmentId: application.id, ...child }); onClose(); }}>
      <label>Child’s full name<input required maxLength={80} value={child.name} onChange={event => setChild({ ...child, name: event.target.value })}/></label>
      <div className="form-row">
        <label>Birthday<input type="date" required value={child.birthday} onChange={event => setChild({ ...child, birthday: event.target.value })}/></label>
        <label>Classroom<select value={child.classroomId} onChange={event => setChild({ ...child, classroomId: event.target.value })}>{data.classrooms.map(room => <option key={room.id} value={room.id}>{room.name} · {room.ageRange}</option>)}</select></label>
      </div>
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-teal" disabled={append.isPending || !child.name || !child.birthday}>{append.isPending ? 'Adding…' : 'Add to family file'}</Button></div>
    </form>
  </Modal>;
}

// Adds a second guardian (often dad) to an open family file.
function AddGuardianModal({ application, onClose }: { application: EnrollmentApplication; onClose: () => void }) {
  const append = useAddEnrollmentGuardian();
  const primary = primaryGuardian(application);
  const [guardian, setGuardianState] = useState<EnrollmentGuardian>(emptyGuardian());
  return <Modal title={`Add a guardian to the ${primary.name.split(' ').at(-1)} family file`} eyebrow={`${application.guardians.map(item => item.name).join(' · ')}`} onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => { event.preventDefault(); await append.mutateAsync({ enrollmentId: application.id, ...tidyGuardian(guardian) }); onClose(); }}>
      <div className="form-row">
        <label>Full name<input required maxLength={80} value={guardian.name} onChange={event => setGuardianState({ ...guardian, name: event.target.value })}/></label>
        <label>Relationship to child<input required maxLength={40} value={guardian.relationship} onChange={event => setGuardianState({ ...guardian, relationship: event.target.value })} placeholder="Father, Mother, Grandparent…"/></label>
      </div>
      <div className="form-row">
        <label>Phone number<input required maxLength={30} value={guardian.phone} onChange={event => setGuardianState({ ...guardian, phone: event.target.value })}/></label>
        <label>Email (optional)<input type="email" maxLength={120} value={guardian.email ?? ''} onChange={event => setGuardianState({ ...guardian, email: event.target.value })}/></label>
      </div>
      <div className="form-row">
        <label>Employer name (optional)<input maxLength={120} value={guardian.employer ?? ''} onChange={event => setGuardianState({ ...guardian, employer: event.target.value })} placeholder="Where they work"/></label>
        <label>Employer phone (optional)<input type="tel" maxLength={30} value={guardian.employerPhone ?? ''} onChange={event => setGuardianState({ ...guardian, employerPhone: event.target.value })}/></label>
      </div>
      <label>Work address (optional)<input maxLength={160} value={guardian.workAddress ?? ''} onChange={event => setGuardianState({ ...guardian, workAddress: event.target.value })} placeholder="Street, city, state, ZIP"/></label>
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-teal" disabled={append.isPending || !guardian.name || !guardian.relationship}>{append.isPending ? 'Adding…' : 'Add guardian'}</Button></div>
    </form>
  </Modal>;
}

// Edit a family file at any stage, enrolled families included: guardians,
// their employers, home address and notes. Before enrollment the children
// can change here too; after it, each child's record is edited on Children.
function EditFamilyModal({ data, application, onClose }: { data: DashboardData; application: EnrollmentApplication; onClose: () => void }) {
  const update = useUpdateEnrollment();
  const changeEmail = useChangeGuardianEmail();
  const enrolled = application.status === 'enrolled';
  const lockedEmails = enrolled ? application.guardians.map(guardian => Boolean(guardian.email?.trim())) : [];
  const [form, setForm] = useState({ homeAddress: application.homeAddress, requestedStart: application.requestedStart, notes: application.notes });
  const [guardians, setGuardians] = useState<EnrollmentGuardian[]>(() => application.guardians.map(guardian => ({ ...emptyGuardian(), ...guardian })));
  const [children, setChildren] = useState<EnrollmentChild[]>(() => application.children.map(child => ({ ...child })));
  const [error, setError] = useState('');
  const [invites, setInvites] = useState<InviteResult[] | null>(null);
  const setChild = (index: number, patch: Partial<EnrollmentChild>) => setChildren(current => current.map((child, i) => i === index ? { ...child, ...patch } : child));
  const setGuardian = (index: number, patch: Partial<EnrollmentGuardian>) => setGuardians(current => current.map((guardian, i) => i === index ? { ...guardian, ...patch } : guardian));
  const primary = primaryGuardian(application);
  if (invites) return <Modal title="Family file saved" eyebrow="Parent app access" onClose={onClose}>
    <InviteNotice invites={invites}/>
    <div className="modal-actions"><Button className="button-primary" onClick={onClose}>Done</Button></div>
  </Modal>;
  return <Modal title={`Edit the ${primary.name.split(' ').at(-1)} family file`} eyebrow={`Enrollment Corner · ${STATUS_LABEL[application.status]}`} onClose={onClose} wide>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try {
        const saved = await update.mutateAsync({ enrollmentId: application.id, ...form, guardians: guardians.map(tidyGuardian), ...(enrolled ? {} : { children }) });
        const sent = invitesFrom(saved).filter(invite => invite.status !== 'skipped');
        if (sent.length) setInvites(sent); else onClose();
      } catch (failure) { setError(errorText(failure, 'Could not save the family file.')); }
    }}>
      <fieldset className="mini-fieldset"><legend>Guardians</legend>
        {guardians.map((guardian, index) => <GuardianFields key={index} guardian={guardian} index={index} onChange={setGuardian} emailLocked={lockedEmails[index] ?? false}
          onChangeEmail={email => changeEmail.mutateAsync({ enrollmentId: application.id, index, email }) as Promise<EmailChangeResult>}
          onRemove={index => setGuardians(current => current.filter((_, i) => i !== index))} removable={!enrolled && guardians.length > 1}/>)}
        <Button type="button" className="button-teal button-compact" disabled={guardians.length >= 4} onClick={() => setGuardians(current => [...current, emptyGuardian()])}><Plus size={14}/> Add another guardian</Button>
        {enrolled ? <p className="field-hint">A guardian you add with an email gets an invite to the parent app for this family’s children.</p> : null}
      </fieldset>
      <div className="form-row">
        <label>Home address<input required maxLength={160} value={form.homeAddress} onChange={event => setForm({ ...form, homeAddress: event.target.value })} placeholder="Street, city, state, ZIP"/></label>
        <label>{enrolled ? 'Start date' : 'Requested start'}<input type="date" required value={form.requestedStart} onChange={event => setForm({ ...form, requestedStart: event.target.value })}/></label>
      </div>
      {enrolled ? <div className="mini-fieldset"><p className="field-hint">Children: {application.children.map(child => child.name).join(', ')}. Their own details, allergies and pickup list are on the Children page (Edit on each child).</p></div>
        : <fieldset className="mini-fieldset"><legend>Children on this application</legend>
          {children.map((child, index) => <ChildFields key={index} child={child} index={index} data={data} onChange={setChild} onRemove={index => setChildren(current => current.filter((_, i) => i !== index))} removable={children.length > 1}/>)}
          <Button type="button" className="button-teal button-compact" disabled={children.length >= 8} onClick={() => setChildren(current => [...current, { name: '', birthday: '', classroomId: data.classrooms[0]?.id ?? '' }])}><Plus size={14}/> Add another child</Button>
        </fieldset>}
      <label>Notes<textarea rows={3} maxLength={400} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })}/></label>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={update.isPending}>{update.isPending ? 'Saving…' : 'Save family file'}</Button></div>
    </form>
  </Modal>;
}

export function EnrollmentTab({ data }: { data: DashboardData }) {
  const [adding, setAdding] = useState(false);
  const [addingChildTo, setAddingChildTo] = useState<EnrollmentApplication | null>(null);
  const [addingGuardianTo, setAddingGuardianTo] = useState<EnrollmentApplication | null>(null);
  const [editingFamily, setEditingFamily] = useState<EnrollmentApplication | null>(null);
  const update = useUpdateEnrollment();
  const [enrollInvites, setEnrollInvites] = useState<InviteResult[] | null>(null);
  const enroll = async (application: EnrollmentApplication) => {
    const sent = invitesFrom(await update.mutateAsync({ enrollmentId: application.id, status: 'enrolled' })).filter(invite => invite.status !== 'skipped');
    if (sent.length) setEnrollInvites(sent);
  };
  const open = data.enrollments.filter(application => !['enrolled', 'declined'].includes(application.status));
  const childrenInPipeline = open.reduce((sum, application) => sum + application.children.length, 0);
  const report = () => enrollmentReport(data);

  return <>
    <SectionHead title="Enrollment Corner" subtitle="One file per family — siblings and every guardian stay together.">
      <Button className="button-soft" onClick={() => printReport(report(), data.center.name)}><Printer size={16}/> Print</Button>
      <Button className="button-soft" onClick={() => downloadCsv('enrollment-corner', report())}><Download size={16}/> CSV</Button>
      <Button className="button-primary" onClick={() => setAdding(true)}><UserPlus size={16}/> New application</Button>
    </SectionHead>

    <section className="stat-grid stat-grid-4">
      <StatCard icon={<ClipboardList/>} tone="blue" label="Open Applications" value={open.length} sub={`${childrenInPipeline} children in the pipeline`}/>
      <StatCard icon={<Hourglass/>} tone="amber" label="Waitlisted" value={data.enrollments.filter(a => a.status === 'waitlist').length} sub="Waiting on an opening"/>
      <StatCard icon={<CheckCircle2/>} tone="green" label="Approved" value={data.enrollments.filter(a => a.status === 'approved').length} sub="Ready to enroll"/>
      <StatCard icon={<Users/>} tone="teal" label="Open Seats" value={Math.max(data.center.capacity - data.children.length, 0)} sub={`of ${data.center.capacity} licensed capacity`}/>
    </section>

    <article className="panel table-panel">
      <header><h2>Family applications</h2><span className="muted-count">{data.enrollments.length} total</span></header>
      <div className="table-scroll">
        <table className="data-table">
          <thead><tr><th>Family &amp; guardians</th><th>Children</th><th>Start</th><th>Notes</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{data.enrollments.map(application => { const primary = primaryGuardian(application); return <tr key={application.id}>
            <td>
              <div className="family-guardians">{application.guardians.map(guardian => <span key={guardian.name + guardian.phone}><b>{guardian.name}</b><small>{guardian.relationship} · {guardian.phone}</small>{guardian.employer ? <small>Works at {guardian.employer}{guardian.employerPhone ? ` · ${guardian.employerPhone}` : ''}</small> : null}</span>)}</div>
              <small className="home-line">{application.homeAddress}</small>
            </td>
            <td><div className="family-children">{application.children.map(child => <span key={child.name + child.birthday} className="family-child-pill"><b>{child.name}</b><small>{childAge(child.birthday)} · {roomName(data, child.classroomId)}</small></span>)}</div></td>
            <td>{fmtShortDate(application.requestedStart)}</td>
            <td className="note-cell">{application.notes || '—'}</td>
            <td>
              <select className={`status-select status-${application.status}`} value={application.status} aria-label={`Status for the ${primary.name} family`} disabled={application.status === 'enrolled' || update.isPending}
                onChange={event => update.mutate({ enrollmentId: application.id, status: event.target.value })}>
                {STATUS_FLOW.map(status => <option key={status} value={status} disabled={status === 'enrolled'}>{STATUS_LABEL[status]}</option>)}
              </select>
            </td>
            <td><div className="row-actions">
              <Button className="button-soft button-compact" aria-label={`Edit the ${primary.name} family file`} onClick={() => setEditingFamily(application)}><Pencil size={14}/> Edit family</Button>
              {!['enrolled', 'declined'].includes(application.status) ? <>
                <Button className="button-soft button-compact" onClick={() => setAddingChildTo(application)}><Plus size={14}/> Add child</Button>
                <Button className="button-soft button-compact" disabled={application.guardians.length >= 4} onClick={() => setAddingGuardianTo(application)}><Plus size={14}/> Add guardian</Button>
              </> : null}
              {application.status === 'approved'
                ? <Button className="button-teal button-compact" disabled={update.isPending} onClick={() => void enroll(application)}>Enroll {application.children.length > 1 ? `all ${application.children.length}` : ''}</Button>
                : application.status === 'enrolled' ? <span className="enrolled-check"><CheckCircle2 size={15}/> Enrolled</span> : null}
            </div></td>
          </tr>; })}</tbody>
        </table>
      </div>
    </article>
    {adding ? <NewApplicationModal data={data} onClose={() => setAdding(false)}/> : null}
    {addingChildTo ? <AddChildModal data={data} application={addingChildTo} onClose={() => setAddingChildTo(null)}/> : null}
    {editingFamily ? <EditFamilyModal data={data} application={data.enrollments.find(item => item.id === editingFamily.id) ?? editingFamily} onClose={() => setEditingFamily(null)}/> : null}
    {addingGuardianTo ? <AddGuardianModal application={addingGuardianTo} onClose={() => setAddingGuardianTo(null)}/> : null}
    {enrollInvites ? <Modal title="Family enrolled" eyebrow="Parent app access" onClose={() => setEnrollInvites(null)}>
      <InviteNotice invites={enrollInvites}/>
      <div className="modal-actions"><Button className="button-primary" onClick={() => setEnrollInvites(null)}>Done</Button></div>
    </Modal> : null}
  </>;
}
