import { useState } from 'react';
import { AlertTriangle, Ban, Check, CheckCircle2, CircleSlash, Eraser, Users } from 'lucide-react';
import type { CacfpService, DashboardData } from '@compass/shared';
import { CACFP_SERVICES, checkServings, FLAG_TEXT, isOperatingDay, OVERRIDABLE_FLAGS, serviceInfo } from '@compass/shared';
import { Avatar, Button, Modal } from '../../../components/ui';
import { useApproveException, useMarkServed, useServiceLog } from '../../../hooks/useCompass';
import { fmtDate, todayIso } from '../common';
import { childName, contextOf, errorText, settingsOf } from './model';

const clock = (time: string) => { const [h, m] = time.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

/** Whether a child was present at the site that day: the live board for today, the attendance history before. */
export function presentOn(data: DashboardData, childId: string, date: string): boolean {
  if (date === todayIso()) { const child = data.children.find(item => item.id === childId); if (child && child.attendanceStatus !== 'expected') return true; }
  return data.attendanceLog.some(entry => entry.childId === childId && entry.date === date && entry.status === 'present');
}

/**
 * The point-of-service meal roster. A teacher picks the classroom, the site's
 * date and the meal service, then taps each child who actually ate. Attendance
 * is shown beside each name but never marks anyone served by itself.
 */
export function MealRoster({ data, director = false }: { data: DashboardData; director?: boolean }) {
  const settings = settingsOf(data);
  const rooms = data.classrooms;
  const approved = settings.approvedServices;
  const [roomId, setRoomId] = useState(rooms[0]?.id ?? '');
  const [date, setDate] = useState(todayIso());
  const [showAll, setShowAll] = useState(false);
  const [service, setService] = useState<CacfpService>(approved[0]?.service ?? 'lunch');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [exceptionFor, setExceptionFor] = useState<string | null>(null);
  const mark = useMarkServed();
  const log = useServiceLog();

  const isToday = date === todayIso();
  const needsReason = !isToday;
  const servings = (data.cacfpServings ?? []).filter(item => item.date === date && item.service === service && item.classroomId === roomId);
  const roomChildren = data.children.filter(child => child.classroomId === roomId);
  const serviceLog = (data.cacfpServiceLogs ?? []).find(item => item.date === date && item.service === service && item.classroomId === roomId);
  const dayChecks = director ? checkServings(contextOf(data), (data.cacfpServings ?? []).filter(item => item.date === date && item.classroomId === roomId)) : [];
  const flagged = dayChecks.filter(check => !check.claimable);
  const servicesToday = (childId: string) => (data.cacfpServings ?? []).filter(item => item.childId === childId && item.date === date).length;
  const approvedHere = approved.some(item => item.service === service);
  const operating = isOperatingDay(date, settings);
  const options = showAll ? CACFP_SERVICES : CACFP_SERVICES.filter(item => approved.some(entry => entry.service === item.id));
  const presentCount = roomChildren.filter(child => presentOn(data, child.id, date)).length;

  const send = async (childIds: string[], served: boolean) => {
    setError(''); setNotice('');
    if (needsReason && !reason.trim()) { setError('Add a short reason before changing an earlier day.'); return; }
    try {
      const result = await mark.mutateAsync({ date, service, classroomId: roomId, childIds, served, reason: reason.trim() || undefined });
      if (result.duplicates.length) setNotice(result.duplicates.map(item => item.message).join(' '));
    } catch (failure) { setError(errorText(failure, 'Could not save this meal.')); }
  };
  const saveLog = async (next: { adultCount?: number; status?: 'served' | 'canceled'; cancelReason?: string }) => {
    setError('');
    try {
      await log.mutateAsync({ date, service, classroomId: roomId, adultCount: next.adultCount ?? serviceLog?.adultCount ?? 0, status: next.status ?? serviceLog?.status ?? 'served', cancelReason: next.cancelReason, reason: reason.trim() || undefined });
      return true;
    } catch (failure) { setError(errorText(failure, 'Could not save this meal service.')); return false; }
  };

  if (!rooms.length) return <p className="empty-note">Add a classroom first. Meals are recorded classroom by classroom.</p>;

  return <section className="roster">
    <div className="roster-controls panel">
      <label>Classroom<select value={roomId} onChange={event => setRoomId(event.target.value)}>{rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label>
      <label>Service date<input type="date" max={todayIso()} value={date} onChange={event => { setDate(event.target.value || todayIso()); setReason(''); }}/></label>
      <div className="roster-date-note">{isToday ? <span className="pill pill-teal">Today at the site</span> : <span className="pill pill-amber">Earlier day: {fmtDate(date)}</span>}{!operating ? <span className="pill pill-red">Not an operating day</span> : null}</div>
      {needsReason ? <label className="roster-reason">Reason for changing an earlier day<input value={reason} maxLength={300} placeholder="e.g. Paper roster entered late" onChange={event => setReason(event.target.value)}/></label> : null}
    </div>

    <div className="service-chips" role="tablist" aria-label="Meal service">
      {options.map(item => { const slot = approved.find(entry => entry.service === item.id); const count = (data.cacfpServings ?? []).filter(entry => entry.date === date && entry.service === item.id && entry.classroomId === roomId).length; return <button key={item.id} role="tab" aria-selected={service === item.id} className={service === item.id ? 'active' : ''} onClick={() => setService(item.id)}>
        <b>{item.label}</b><small>{slot ? `${clock(slot.start)}–${clock(slot.end)}` : 'Not approved'}{count ? ` · ${count} served` : ''}</small>
      </button>; })}
      <button className="service-more" onClick={() => setShowAll(value => !value)}>{showAll ? 'Approved services only' : 'Other services'}</button>
    </div>
    {!approvedHere ? <p className="roster-warning"><AlertTriangle size={15}/> {serviceInfo(service).label} is not one of this site’s approved services. Meals can be logged, but they stay out of the claim.</p> : null}
    {serviceLog?.status === 'canceled' ? <p className="roster-warning"><Ban size={15}/> This service was recorded as canceled: {serviceLog.cancelReason}. Marked meals stay out of the claim.</p> : null}

    <article className="panel roster-panel">
      <header>
        <div><h2>{serviceInfo(service).label} · {rooms.find(room => room.id === roomId)?.name}</h2><small><Users size={13}/> {servings.length} served · {presentCount} of {roomChildren.length} present</small></div>
        <label className="adult-count">Adult meals<input type="number" min={0} max={100} defaultValue={serviceLog?.adultCount ?? 0} key={`${date}-${service}-${roomId}-${serviceLog?.adultCount ?? 0}`} onBlur={event => { const value = Number(event.target.value) || 0; if (value !== (serviceLog?.adultCount ?? 0)) void saveLog({ adultCount: value }); }}/></label>
      </header>
      <p className="field-hint">Tap each child who actually ate this meal. Being checked in doesn’t count as a meal. Adult and staff meals are counted apart and never claimed.</p>
      <ul className="roster-list">{roomChildren.map(child => {
        const serving = servings.find(item => item.childId === child.id);
        const present = presentOn(data, child.id, date);
        const already = servicesToday(child.id);
        return <li key={child.id} className={serving ? 'served' : ''}>
          <button type="button" className="roster-child" aria-pressed={Boolean(serving)} disabled={mark.isPending} onClick={() => void send([child.id], !serving)}>
            <Avatar label={`${child.firstName} ${child.lastName}`} tone={child.avatar} size="sm"/>
            <span className="roster-name"><b>{child.firstName} {child.lastName}</b><small>{present ? 'Present' : 'Not marked present'}{child.allergies.length ? ' · Allergy on file' : ''}{already >= 3 && !serving ? ' · Already 3 services today' : ''}</small></span>
            {serving ? <span className="roster-mark on"><Check size={16}/> Served</span> : <span className="roster-mark">Mark served</span>}
          </button>
          {serving && !present ? <span className="roster-flag" title={FLAG_TEXT.no_attendance}><AlertTriangle size={14}/> Won’t be claimed unless attendance is fixed</span> : null}
        </li>;
      })}</ul>
      {!roomChildren.length ? <p className="table-empty">No children in this classroom.</p> : null}
      <footer className="roster-footer">
        <Button className="button-ghost button-compact" disabled={!servings.length || mark.isPending} onClick={() => { if (window.confirm(`Unmark all ${servings.length} children for ${serviceInfo(service).label.toLowerCase()}?`)) void send(servings.map(item => item.childId), false); }}><Eraser size={14}/> Clear all</Button>
        {serviceLog?.status === 'canceled'
          ? <Button className="button-soft button-compact" onClick={() => void saveLog({ status: 'served' })}><CheckCircle2 size={14}/> Service was held</Button>
          : <Button className="button-ghost button-compact" onClick={() => setCancelOpen(true)}><CircleSlash size={14}/> Service canceled</Button>}
      </footer>
      {notice ? <p className="form-notice" role="status">{notice}</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </article>

    {director && flagged.length ? <article className="panel table-panel">
      <header><h2>Excluded on {fmtDate(date)}</h2><span className="muted-count">{flagged.length} meals kept on record, left out of the claim</span></header>
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Child</th><th>Service</th><th>Why</th><th></th></tr></thead>
        <tbody>{flagged.map(check => <tr key={check.serving.id}><td>{childName(data, check.serving.childId)}</td><td>{serviceInfo(check.serving.service).label}</td><td>{check.excluded.map(flag => FLAG_TEXT[flag]).join('; ')}</td>
          <td>{check.excluded.every(flag => OVERRIDABLE_FLAGS.includes(flag)) && check.excluded.length === 1 ? <Button className="button-soft button-compact" onClick={() => setExceptionFor(check.serving.id)}>Approve exception</Button> : null}</td></tr>)}</tbody>
      </table></div>
    </article> : null}

    {cancelOpen ? <CancelModal onClose={() => setCancelOpen(false)} onSave={async why => { if (await saveLog({ status: 'canceled', cancelReason: why })) setCancelOpen(false); }}/> : null}
    {exceptionFor ? <ExceptionModal data={data} servingId={exceptionFor} onClose={() => setExceptionFor(null)}/> : null}
  </section>;
}

function CancelModal({ onClose, onSave }: { onClose: () => void; onSave: (reason: string) => Promise<void> }) {
  const [why, setWhy] = useState('');
  return <Modal title="Meal service canceled" eyebrow="Food program" onClose={onClose}>
    <form className="stacked-form" onSubmit={event => { event.preventDefault(); void onSave(why.trim()); }}>
      <label>What happened?<input required value={why} maxLength={300} placeholder="e.g. Early closing for snow" onChange={event => setWhy(event.target.value)}/></label>
      <p className="field-hint">The service stays on record as canceled, and any meals marked for it stay out of the claim.</p>
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={!why.trim()}>Record cancellation</Button></div>
    </form>
  </Modal>;
}

export function ExceptionModal({ data, servingId, onClose }: { data: DashboardData; servingId: string; onClose: () => void }) {
  const approve = useApproveException();
  const serving = (data.cacfpServings ?? []).find(item => item.id === servingId);
  const check = serving ? checkServings(contextOf(data), [serving])[0] : undefined;
  const flag = check?.excluded.find(item => OVERRIDABLE_FLAGS.includes(item));
  const [explanation, setExplanation] = useState('');
  const [error, setError] = useState('');
  if (!serving || !flag) return null;
  return <Modal title="Approve an exception" eyebrow="Correction with reviewer approval" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await approve.mutateAsync({ servingId, flag, explanation }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not approve this exception.')); }
    }}>
      <p><b>{childName(data, serving.childId)}</b>, {serviceInfo(serving.service).label.toLowerCase()} on {fmtDate(serving.date)}: {FLAG_TEXT[flag]}.</p>
      <label>Explanation for the record<textarea required rows={3} minLength={10} maxLength={500} value={explanation} onChange={event => setExplanation(event.target.value)} placeholder="e.g. Signed in on the paper sheet; the tablet was down."/></label>
      <p className="field-hint">Your name, the time and this explanation go into the audit history. Only approve what your records support.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={explanation.trim().length < 10 || approve.isPending}>Approve</Button></div>
    </form>
  </Modal>;
}
