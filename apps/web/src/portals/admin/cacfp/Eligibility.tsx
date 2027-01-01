import { useState } from 'react';
import { Pencil, ShieldCheck } from 'lucide-react';
import type { CacfpProfile, Child, DashboardData } from '@compass/shared';
import { calculateClaim, categoryOn, CATEGORY_LABEL } from '@compass/shared';
import { Avatar, Button, Modal } from '../../../components/ui';
import { useSaveCacfpProfile, type CacfpProfileInput } from '../../../hooks/useCompass';
import { daysUntil, fmtShortDate, roomName, StatCard, todayIso } from '../common';
import { contextOf, errorText, settingsOf } from './model';

export function profileStatus(profile: CacfpProfile | undefined): { label: string; tone: 'ok' | 'warn' | 'bad' } {
  if (!profile?.enrollmentFormDate) return { label: 'No enrollment form', tone: 'bad' };
  if (profile.expiresOn && profile.expiresOn < todayIso()) return { label: 'Expired', tone: 'bad' };
  if (profile.category === 'pending') return { label: 'Eligibility pending', tone: 'warn' };
  if (profile.expiresOn && daysUntil(profile.expiresOn) <= 30) return { label: `Expires in ${daysUntil(profile.expiresOn)} days`, tone: 'warn' };
  return { label: 'Current', tone: 'ok' };
}

export function EligibilitySection({ data }: { data: DashboardData }) {
  const [editing, setEditing] = useState<Child | null>(null);
  const profiles = data.cacfpProfiles ?? [];
  const settings = settingsOf(data);
  const month = todayIso().slice(0, 7);
  const claim = calculateClaim(month, contextOf(data));
  const statuses = data.children.map(child => profileStatus(profiles.find(item => item.childId === child.id)));
  const missing = statuses.filter(item => item.tone === 'bad').length;
  const expiring = statuses.filter(item => item.tone === 'warn').length;

  return <>
    <section className="stat-grid stat-grid-4">
      <StatCard icon={<ShieldCheck/>} tone="teal" label="Enrolled in CACFP" value={`${claim.enrolled} / ${data.children.length}`} sub="Children with a current enrollment form"/>
      <StatCard icon={<ShieldCheck/>} tone="blue" label="Free · Reduced · Paid" value={`${claim.eligibility.free} · ${claim.eligibility.reduced} · ${claim.eligibility.paid}`} sub="Today’s categories (no determination counts as paid)"/>
      <StatCard icon={<ShieldCheck/>} tone={missing ? 'red' : 'green'} label="Missing or expired" value={missing} sub={missing ? 'Their meals stay out of the claim' : 'Every child has a form'}/>
      <StatCard icon={<ShieldCheck/>} tone={expiring ? 'amber' : 'green'} label="Pending or expiring" value={expiring} sub="Within 30 days"/>
    </section>
    {settings.ownership === 'for_profit' && claim.forProfit ? <p className={`roster-warning ${claim.forProfit.qualifies ? 'ok' : ''}`}>For-profit 25% test this month: {claim.forProfit.eligible} of {claim.forProfit.base} children ({claim.forProfit.percent}%) are free or reduced-price. {claim.forProfit.qualifies ? 'The site qualifies.' : 'Below 25%, so the site can’t claim this month.'}</p> : null}
    <article className="panel table-panel">
      <header><h2>Enrollment & eligibility</h2><span className="muted-count">Directors only. Teachers never see these records.</span></header>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Child</th><th>Classroom</th><th>Enrollment form</th><th>Category</th><th>Determined</th><th>Expires</th><th>Status</th><th></th></tr></thead>
        <tbody>{data.children.map(child => {
          const profile = profiles.find(item => item.childId === child.id);
          const status = profileStatus(profile);
          return <tr key={child.id}>
            <td><span className="cell-person"><Avatar label={`${child.firstName} ${child.lastName}`} tone={child.avatar} size="sm"/><b>{child.firstName} {child.lastName}</b></span></td>
            <td>{roomName(data, child.classroomId)}</td>
            <td>{profile?.enrollmentFormDate ? fmtShortDate(profile.enrollmentFormDate) : '—'}</td>
            <td>{profile ? (profile.titleXX ? 'Free (subsidy)' : profile.category === 'pending' ? 'Pending' : CATEGORY_LABEL[profile.category]) : '—'}<small>Claims as {CATEGORY_LABEL[categoryOn(profile, todayIso())].toLowerCase()} today</small></td>
            <td>{profile?.determinationDate ? fmtShortDate(profile.determinationDate) : '—'}</td>
            <td>{profile?.expiresOn ? fmtShortDate(profile.expiresOn) : '—'}</td>
            <td><span className={`pill pill-${status.tone === 'ok' ? 'teal' : status.tone === 'warn' ? 'amber' : 'red'}`}>{status.label}</span></td>
            <td><Button className="button-ghost button-compact" aria-label={`Edit ${child.firstName}’s CACFP record`} onClick={() => setEditing(child)}><Pencil size={14}/></Button></td>
          </tr>;
        })}</tbody>
      </table></div>
      {!data.children.length ? <p className="table-empty">No children enrolled yet.</p> : null}
      <p className="empty-note">Use your state’s approved method and the current year’s income guidelines. A child is never assumed free: without a current determination, meals claim as paid.</p>
    </article>
    {editing ? <ProfileModal data={data} child={editing} onClose={() => setEditing(null)}/> : null}
  </>;
}

function ProfileModal({ data, child, onClose }: { data: DashboardData; child: Child; onClose: () => void }) {
  const save = useSaveCacfpProfile();
  const existing = (data.cacfpProfiles ?? []).find(item => item.childId === child.id);
  const [form, setForm] = useState<CacfpProfileInput>({
    enrollmentFormDate: existing?.enrollmentFormDate ?? '', effectiveDate: existing?.effectiveDate ?? '', expiresOn: existing?.expiresOn ?? '',
    category: existing?.category ?? 'pending', determinationDate: existing?.determinationDate ?? '', certifiedBy: existing?.certifiedBy ?? '',
    titleXX: existing?.titleXX ?? Boolean(child.subsidy), documentId: existing?.documentId ?? '', infantFeeding: existing?.infantFeeding ?? '',
    accommodations: existing?.accommodations ?? '', notes: existing?.notes ?? '', reason: '',
  });
  const [error, setError] = useState('');
  const set = (patch: Partial<CacfpProfileInput>) => setForm(value => ({ ...value, ...patch }));
  const files = data.documents;
  const categoryChanged = existing && existing.determinationDate && existing.category !== form.category;
  return <Modal title={`${child.firstName} ${child.lastName}`} eyebrow="CACFP enrollment & eligibility" onClose={onClose} wide>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await save.mutateAsync({ childId: child.id, ...form, documentId: form.documentId || undefined }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save this record.')); }
    }}>
      <div className="form-row form-row-3">
        <label>Enrollment form signed<input type="date" value={form.enrollmentFormDate} onChange={event => set({ enrollmentFormDate: event.target.value })}/></label>
        <label>Effective from<input type="date" value={form.effectiveDate} onChange={event => set({ effectiveDate: event.target.value })}/></label>
        <label>Renew by<input type="date" value={form.expiresOn} onChange={event => set({ expiresOn: event.target.value })}/></label>
      </div>
      <div className="form-row form-row-3">
        <label>Eligibility category<select value={form.category} onChange={event => set({ category: event.target.value as CacfpProfileInput['category'] })}><option value="pending">Pending (claims as paid)</option><option value="free">Free</option><option value="reduced">Reduced-price</option><option value="paid">Paid</option></select></label>
        <label>Determination date<input type="date" value={form.determinationDate} onChange={event => set({ determinationDate: event.target.value })}/></label>
        <label>Determined by<input value={form.certifiedBy} maxLength={80} placeholder="Staff member who reviewed the application" onChange={event => set({ certifiedBy: event.target.value })}/></label>
      </div>
      <label className="checkbox-line"><input type="checkbox" checked={form.titleXX} onChange={event => set({ titleXX: event.target.checked })}/> Receives a child care subsidy (Title XX): claims as free</label>
      <label>Signed form or application on file<select value={form.documentId} onChange={event => set({ documentId: event.target.value })}><option value="">None linked</option>{files.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select><span className="field-hint">Upload it under Files with directors-only sharing, then link it here.</span></label>
      <div className="form-row">
        <label>Infant feeding instructions<textarea rows={2} maxLength={500} value={form.infantFeeding} onChange={event => set({ infantFeeding: event.target.value })}/></label>
        <label>Meal accommodations<textarea rows={2} maxLength={500} value={form.accommodations} placeholder="Disability or medical accommodation on file (no diagnosis needed)" onChange={event => set({ accommodations: event.target.value })}/></label>
      </div>
      {child.allergies.length ? <p className="field-hint">Allergies on the child’s profile: {child.allergies.join(', ')}.</p> : null}
      {categoryChanged || existing ? <label>Reason for this change{categoryChanged ? ' (required)' : ''}<input value={form.reason} maxLength={300} required={Boolean(categoryChanged)} placeholder="e.g. New income application" onChange={event => set({ reason: event.target.value })}/></label> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save record'}</Button></div>
    </form>
  </Modal>;
}
