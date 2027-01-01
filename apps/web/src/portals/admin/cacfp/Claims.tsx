import { useState } from 'react';
import { ArrowLeft, CalendarPlus, ChevronRight, Download, FileCheck2, Printer, RotateCcw, Trash2 } from 'lucide-react';
import type { CacfpClaim, DashboardData } from '@compass/shared';
import { CACFP_SERVICES, CLAIM_STATUS_LABEL, daysInMonthOf, FLAG_TEXT, formatMoney, mayActOnClaims, RATE_TYPE_LABEL, rateLabel, serviceInfo } from '@compass/shared';
import { Button, Modal } from '../../../components/ui';
import { useAddCacfpClaim, useCertifyClaim, useClaimStatus, useDeleteCacfpClaim, useReviseClaim, useUpdateCacfpClaim, type ClaimStatusInput } from '../../../hooks/useCompass';
import { useSession } from '../../../lib/session';
import { downloadCsv, printReport } from '../../../lib/reports';
import { daysUntil, fmtDate, fmtShortDate, roomName, todayIso } from '../common';
import { centsFrom, claimTone, errorText, monthLabel, settingsOf } from './model';
import { claimCalculation, claimWorksheet } from './reports';

export function NewClaimModal({ data, onClose, onStarted }: { data: DashboardData; onClose: () => void; onStarted?: (id: string) => void }) {
  const create = useAddCacfpClaim();
  const thisMonth = todayIso().slice(0, 7);
  const taken = new Set(data.cacfpClaims.map(claim => claim.month));
  const [month, setMonth] = useState(taken.has(thisMonth) ? '' : thisMonth);
  const [error, setError] = useState('');
  return <Modal title="Start a claim" eyebrow="Monthly CACFP claim" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { const claim = await create.mutateAsync({ month }) as CacfpClaim; onClose(); onStarted?.(claim.id); } catch (failure) { setError(errorText(failure, 'Could not start this claim.')); }
    }}>
      <label>Claim month<input type="month" required max={thisMonth} value={month} onChange={event => setMonth(event.target.value)}/></label>
      {month && taken.has(month) ? <p className="form-error">There is already a claim for {monthLabel(month)}.</p> : null}
      <p className="field-hint">The claim fills in from the meal roster as the month goes. It stays an internal draft until the month ends and a claim preparer certifies it.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={!month || taken.has(month) || create.isPending}>{create.isPending ? 'Starting…' : 'Start claim'}</Button></div>
    </form>
  </Modal>;
}

export function ClaimsSection({ data, openId, onOpen }: { data: DashboardData; openId: string | null; onOpen: (id: string | null) => void }) {
  const [creating, setCreating] = useState(false);
  const claim = data.cacfpClaims.find(item => item.id === openId);
  if (claim) return <ClaimReview data={data} claim={claim} onBack={() => onOpen(null)}/>;
  return <>
    <article className="panel claims-panel">
      <header><h2>Monthly claims</h2><Button className="button-primary button-compact" onClick={() => setCreating(true)}><CalendarPlus size={14}/> Start a claim</Button></header>
      {data.cacfpClaims.map(item => { const { calc } = claimCalculation(data, item); return <button type="button" className={`claim-row claim-row-button ${item.status === 'draft' ? 'current' : ''}`} key={item.id} onClick={() => onOpen(item.id)}>
        <div><b>{monthLabel(item.month)}{(item.revision ?? 1) > 1 ? ` · revision ${item.revision}` : ''}</b><small>{item.status === 'draft' || item.status === 'needs_correction' ? `Estimate ${formatMoney(calc.total)} · ${calc.daysRecorded} days recorded · due ${fmtShortDate(calc.deadlines.due)}` : `${formatMoney(item.amount)} · ${calc.daysRecorded || item.daysSubmitted} days`}</small></div>
        <span className={`status-select ${claimTone(item.status)}`}>{CLAIM_STATUS_LABEL[item.status] ?? item.status}</span>
      </button>; })}
      {!data.cacfpClaims.length ? <p className="table-empty">No claims yet. Start this month’s claim when you begin recording meals.</p> : null}
      <p className="empty-note">Official claims are filed with your state agency or sponsor, in its own claim system. This page prepares the records; payment timing is set by the state.</p>
    </article>
    {creating ? <NewClaimModal data={data} onClose={() => setCreating(false)} onStarted={id => onOpen(id)}/> : null}
  </>;
}

type Step = 'certify' | 'needs_correction' | 'submitted' | 'approved' | 'denied' | 'paid' | 'revise';

function ClaimReview({ data, claim, onBack }: { data: DashboardData; claim: CacfpClaim; onBack: () => void }) {
  const user = useSession(state => state.user)!;
  const settings = settingsOf(data);
  const { calc, live } = claimCalculation(data, claim);
  const [step, setStep] = useState<Step | null>(null);
  const [drill, setDrill] = useState<string | null>(null);
  const [showDays, setShowDays] = useState(false);
  const remove = useDeleteCacfpClaim();
  const notes = useUpdateCacfpClaim();
  const [note, setNote] = useState(claim.notes ?? '');
  const monthOver = `${claim.month}-${String(daysInMonthOf(claim.month)).padStart(2, '0')}` < todayIso();
  const canCertify = mayActOnClaims(settings, user, 'certify');
  const canPay = mayActOnClaims(settings, user, 'financial');
  const paid = (claim.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0);
  const version = claim.versions?.at(-1);
  const due = calc.deadlines.due;
  const dayDetail = drill ? calc.days.find(day => day.date === drill) : undefined;
  const servingsOnDrill = drill ? (data.cacfpServings ?? []).filter(item => item.date === drill) : [];

  return <>
    <div className="claim-head">
      <Button className="button-ghost button-compact" onClick={onBack}><ArrowLeft size={14}/> All claims</Button>
      <div><h2>{monthLabel(claim.month)} claim{(claim.revision ?? 1) > 1 ? ` · revision ${claim.revision}` : ''}</h2><span className={`status-select ${claimTone(claim.status)}`}>{CLAIM_STATUS_LABEL[claim.status]}</span></div>
      <div className="section-head-actions">
        <Button className="button-soft" onClick={() => printReport(claimWorksheet(data, claim), data.center.name)}><Printer size={16}/> Print worksheet</Button>
        <Button className="button-soft" onClick={() => downloadCsv(`cacfp-claim-${claim.month}`, claimWorksheet(data, claim)[2]!)}><Download size={16}/> Daily CSV</Button>
      </div>
    </div>
    {live ? <p className="roster-warning">Internal draft: a working estimate from the records so far, not a completed official claim.</p> : <p className="roster-note">Certified by {version?.certifiedBy} on {version ? fmtDate(version.certifiedAt) : ''}. This snapshot doesn’t change when records are edited later; a correction starts a new revision.</p>}
    {calc.problems.map(problem => <p key={problem} className="roster-warning">{problem}</p>)}

    <section className="claim-summary">
      <div className="panel"><small>Site</small><b>{data.center.name}</b><span>{settings.siteId ? `Site ID ${settings.siteId}` : 'Add the site ID in settings'} · {settings.participation === 'sponsored' ? `Sponsor: ${settings.sponsorName || 'not named'}` : 'Direct participation'}</span></div>
      <div className="panel"><small>Operating days</small><b>{calc.operatingDays}</b><span>{calc.daysRecorded} with claimable meals · avg attendance {calc.averageDailyAttendance}</span></div>
      <div className="panel"><small>Enrolled · free / reduced / paid</small><b>{calc.enrolled}</b><span>{calc.eligibility.free} / {calc.eligibility.reduced} / {calc.eligibility.paid}</span></div>
      <div className="panel"><small>Due</small><b>{fmtShortDate(due)}</b><span>{daysUntil(due) >= 0 ? `${daysUntil(due)} days left` : `${Math.abs(daysUntil(due))} days past`}{calc.deadlines.sponsor ? ' · sponsor cutoff' : ' · 60 days after month end'}</span></div>
    </section>

    <article className="panel table-panel">
      <header><h2>Meals and estimate</h2><span className="muted-count">{calc.rateScheduleLabel ?? 'No rate schedule'} · {calc.method === 'actual' ? 'actual categories' : calc.method === 'percentages' ? 'claiming percentages' : 'blended rates'}</span></header>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Meal type</th><th>Free</th><th>Reduced</th><th>Paid</th><th>Excluded</th><th>Rates F / R / P</th><th>Estimate</th></tr></thead>
        <tbody>{calc.rows.map(row => <tr key={row.rateType}><td><b>{RATE_TYPE_LABEL[row.rateType]}</b><small>{row.method}</small></td><td>{row.counts.free}</td><td>{row.counts.reduced}</td><td>{row.counts.paid}</td><td>{row.excluded}</td><td>{rateLabel(row.rates.free)} / {rateLabel(row.rates.reduced)} / {rateLabel(row.rates.paid)}</td><td><strong>{formatMoney(row.amount)}</strong></td></tr>)}
          <tr className="total-row"><td><b>Total</b></td><td colSpan={5}>{calc.adults} adult meals counted apart, never claimed</td><td><strong>{formatMoney(calc.total)}</strong></td></tr></tbody>
      </table></div>
      <p className="field-hint">{calc.note}</p>
    </article>

    <section className="cacfp-lower">
      <article className="panel table-panel">
        <header><h2>Exceptions to review</h2><span className="muted-count">{calc.excludedTotal} excluded · {calc.missingServices.length} not recorded</span></header>
        {Object.entries(calc.excludedByReason).map(([flag, count]) => <p className="exception-line" key={flag}><b>{count}</b> {FLAG_TEXT[flag as keyof typeof FLAG_TEXT]}</p>)}
        {Object.entries(calc.warningsByReason).map(([flag, count]) => <p className="exception-line warn" key={flag}><b>{count}</b> {FLAG_TEXT[flag as keyof typeof FLAG_TEXT]} (warning)</p>)}
        {calc.missingServices.slice(0, 8).map(item => <p className="exception-line warn" key={`${item.date}${item.service}${item.classroomId}`}>{fmtShortDate(item.date)} · {roomName(data, item.classroomId)} · {serviceInfo(item.service).label} has no record</p>)}
        {calc.missingServices.length > 8 ? <p className="field-hint">And {calc.missingServices.length - 8} more; see the daily summary.</p> : null}
        {!calc.excludedTotal && !calc.missingServices.length && !Object.keys(calc.warningsByReason).length ? <p className="table-empty">Nothing to review.</p> : null}
        <p className="field-hint">Fix records in Daily meal counts. Meals are never filled in from attendance alone.</p>
      </article>
      <article className="panel">
        <header><h2>Financial summary</h2></header>
        <dl className="money-list">
          <div><dt>Calculated estimate</dt><dd>{formatMoney(calc.total)}</dd></div>
          <div><dt>Submitted</dt><dd>{claim.submitted ? `${formatMoney(claim.submitted.amount)} · ${fmtShortDate(claim.submitted.date)} · ref ${claim.submitted.reference}` : '—'}</dd></div>
          <div><dt>Approved</dt><dd>{claim.approved ? `${formatMoney(claim.approved.amount)} · ${fmtShortDate(claim.approved.date)} · ref ${claim.approved.reference}` : claim.denied ? `Denied ${fmtShortDate(claim.denied.date)} · ref ${claim.denied.reference}` : '—'}</dd></div>
          {claim.adjustments ? <div><dt>Adjustments</dt><dd>{claim.adjustments}</dd></div> : null}
          <div><dt>Payments received</dt><dd>{paid ? formatMoney(paid) : '—'}{(claim.payments ?? []).map(payment => <small key={payment.reference + payment.date}>{fmtShortDate(payment.date)} · {formatMoney(payment.amount)} · ref {payment.reference}</small>)}</dd></div>
          {claim.approved ? <div><dt>Variance (approved − paid)</dt><dd className={claim.approved.amount - paid ? 'variance' : ''}>{formatMoney(claim.approved.amount - paid)}</dd></div> : null}
        </dl>
        <label className="claim-notes">Notes<textarea rows={2} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} onBlur={() => { if (note !== (claim.notes ?? '')) void notes.mutateAsync({ claimId: claim.id, notes: note }); }}/></label>
      </article>
    </section>

    <article className="panel claim-actions">
      <header><h2>Next step</h2></header>
      <div className="claim-steps">{(['draft', 'ready', 'submitted', 'approved', 'paid'] as const).map(status => <span key={status} className={claim.status === status || (status === 'draft' && claim.status === 'needs_correction') || (status === 'approved' && claim.status === 'denied') ? 'on' : ''}>{status === 'approved' && claim.status === 'denied' ? 'Denied' : status === 'draft' && claim.status === 'needs_correction' ? 'Needs correction' : CLAIM_STATUS_LABEL[status]}</span>)}</div>
      <div className="modal-actions">
        {(claim.status === 'draft' || claim.status === 'needs_correction') ? <>
          {!claim.versions?.length && claim.status === 'draft' ? <Button className="button-ghost" disabled={remove.isPending} onClick={async () => { if (window.confirm(`Remove the ${monthLabel(claim.month)} draft?`)) { await remove.mutateAsync({ claimId: claim.id }); onBack(); } }}><Trash2 size={15}/> Remove draft</Button> : null}
          <Button className="button-primary" disabled={!monthOver || !canCertify} onClick={() => setStep('certify')}><FileCheck2 size={15}/> Review and certify</Button>
        </> : null}
        {claim.status === 'ready' ? <><Button className="button-ghost" onClick={() => setStep('needs_correction')}>Send back for correction</Button><Button className="button-primary" onClick={() => setStep('submitted')}>Mark submitted</Button></> : null}
        {claim.status === 'submitted' ? <><Button className="button-ghost" onClick={() => setStep('denied')}>Record denial</Button><Button className="button-primary" onClick={() => setStep('approved')}>Record approval</Button></> : null}
        {(claim.status === 'approved' || claim.status === 'paid') ? <Button className="button-primary" disabled={!canPay} onClick={() => setStep('paid')}>Record payment</Button> : null}
        {['submitted', 'approved', 'denied', 'paid'].includes(claim.status) ? <Button className="button-ghost" onClick={() => setStep('revise')}><RotateCcw size={15}/> Start a revision</Button> : null}
      </div>
      {!monthOver && (claim.status === 'draft' || claim.status === 'needs_correction') ? <p className="field-hint">You can certify once {monthLabel(claim.month)} has ended.</p> : null}
      {!canCertify && claim.status === 'draft' ? <p className="field-hint">Only the directors named as claim preparers in settings can certify.</p> : null}
    </article>

    <article className="panel table-panel">
      <header><h2>Daily detail</h2><button className="link-button" onClick={() => setShowDays(value => !value)}>{showDays ? 'Hide days' : `Show ${calc.days.length} days`}</button></header>
      {showDays ? <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Date</th><th>Present</th><th>Breakfast</th><th>Lunch / supper</th><th>Snack</th><th>Excluded</th><th>Adults</th><th>Not recorded</th></tr></thead>
        <tbody>{calc.days.map(day => <tr key={day.date} className={day.operating ? '' : 'closed-row'}>
          <td><button className="link-button" onClick={() => setDrill(day.date)}>{fmtShortDate(day.date)}</button>{day.operating ? null : <small>Closed</small>}</td>
          <td>{day.present}</td><td>{day.claimable.breakfast}</td><td>{day.claimable.lunch}</td><td>{day.claimable.snack}</td><td>{day.excluded}</td><td>{day.adults}</td><td>{day.missing.map(item => serviceInfo(item).label).join(', ')}</td>
        </tr>)}</tbody>
      </table></div> : null}
    </article>

    {claim.versions?.length ? <article className="panel table-panel">
      <header><h2>Versions</h2><span className="muted-count">Kept as certified</span></header>
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Revision</th><th>Certified</th><th>Estimate</th><th>Rate schedule</th><th>Outcome</th></tr></thead>
        <tbody>{claim.versions.map(item => <tr key={item.revision}><td>{item.revision}</td><td>{item.certifiedBy}<small>{fmtDate(item.certifiedAt)}{item.warningsAcknowledged ? ' · warnings acknowledged' : ''}</small></td><td>{formatMoney(item.calculation.total)}</td><td>{item.calculation.rateScheduleLabel}</td><td>{item.outcome ? `${CLAIM_STATUS_LABEL[item.outcome.status]}${item.outcome.approved ? ` ${formatMoney(item.outcome.approved.amount)}` : ''} · revised: ${item.outcome.reason}` : 'Current'}</td></tr>)}</tbody>
      </table></div>
    </article> : null}

    {step ? <StepModal claim={claim} step={step} estimate={calc.total} warnings={calc.excludedTotal + calc.missingServices.length + Object.values(calc.warningsByReason).reduce((sum, count) => sum + (count ?? 0), 0)} onClose={() => setStep(null)}/> : null}
    {dayDetail ? <Modal title={fmtDate(dayDetail.date)} eyebrow="Meals that day" onClose={() => setDrill(null)} wide>
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Service</th><th>Classroom</th><th>Children marked</th></tr></thead>
        <tbody>{CACFP_SERVICES.flatMap(item => data.classrooms.map(room => ({ item, room, count: servingsOnDrill.filter(serving => serving.service === item.id && serving.classroomId === room.id).length }))).filter(row => row.count).map(row => <tr key={row.item.id + row.room.id}><td>{row.item.label}</td><td>{row.room.name}</td><td>{row.count}</td></tr>)}</tbody>
      </table></div>
      <p className="field-hint">Open Daily meal counts on this date to see each child and fix records.</p>
    </Modal> : null}
  </>;
}

function StepModal({ claim, step, estimate, warnings, onClose }: { claim: CacfpClaim; step: Step; estimate: number; warnings: number; onClose: () => void }) {
  const certify = useCertifyClaim();
  const status = useClaimStatus();
  const revise = useReviseClaim();
  const [acknowledge, setAcknowledge] = useState(false);
  const [amount, setAmount] = useState(((step === 'approved' ? claim.submitted?.amount : step === 'paid' ? (claim.approved?.amount ?? 0) - (claim.payments ?? []).reduce((sum, payment) => sum + payment.amount, 0) : estimate) ?? estimate) / 100 + '');
  const [date, setDate] = useState(todayIso());
  const [reference, setReference] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const title = { certify: 'Certify the claim', needs_correction: 'Send back for correction', submitted: 'Mark submitted externally', approved: 'Record approval', denied: 'Record denial', paid: 'Record payment received', revise: 'Start a revision' }[step];
  const busy = certify.isPending || status.isPending || revise.isPending;
  const submit = async () => {
    setError('');
    try {
      if (step === 'certify') await certify.mutateAsync({ claimId: claim.id, acknowledgeWarnings: acknowledge, reason: text || undefined });
      else if (step === 'revise') await revise.mutateAsync({ claimId: claim.id, reason: text });
      else {
        const input: ClaimStatusInput = step === 'needs_correction' ? { status: step, reason: text }
          : step === 'denied' ? { status: step, date, reference, notes: text || undefined }
          : step === 'submitted' ? { status: step, amount: centsFrom(amount), date, reference, notes: text || undefined }
          : step === 'approved' ? { status: step, amount: centsFrom(amount), date, reference, adjustments: text || undefined }
          : { status: 'paid', amount: centsFrom(amount), date, reference, notes: text || undefined };
        await status.mutateAsync({ claimId: claim.id, ...input });
      }
      onClose();
    } catch (failure) { setError(errorText(failure, 'Could not save this step.')); }
  };
  const needsRef = step === 'submitted' || step === 'approved' || step === 'denied' || step === 'paid';
  return <Modal title={title} eyebrow={`${monthLabel(claim.month)} claim`} onClose={onClose}>
    <form className="stacked-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {step === 'certify' ? <>
        <p>You are certifying that these records are complete and correct for internal claim preparation. The estimate of <b>{formatMoney(estimate)}</b> and every count behind it are saved as revision {claim.revision ?? 1}, with your name.</p>
        {warnings ? <label className="checkbox-line"><input type="checkbox" checked={acknowledge} onChange={event => setAcknowledge(event.target.checked)}/> I reviewed the {warnings} exceptions and missing records for this month.</label> : null}
        <label>Note (optional)<input value={text} maxLength={300} onChange={event => setText(event.target.value)}/></label>
      </> : null}
      {needsRef ? <>
        {step !== 'denied' ? <label>{step === 'paid' ? 'Amount received ($)' : step === 'approved' ? 'Approved amount ($)' : 'Amount submitted ($)'}<input type="number" min={0} step="0.01" required value={amount} onChange={event => setAmount(event.target.value)}/></label> : null}
        <div className="form-row"><label>Date<input type="date" required value={date} max={todayIso()} onChange={event => setDate(event.target.value)}/></label>
          <label>{step === 'submitted' ? 'Confirmation number' : step === 'paid' ? 'Deposit or payment reference' : 'Notice or reference number'}<input required value={reference} maxLength={80} onChange={event => setReference(event.target.value)}/></label></div>
        <p className="field-hint">{step === 'submitted' ? 'Use the confirmation from CRRS or your sponsor. The app doesn’t file claims; it records that you did.' : 'Copy this from the state’s or sponsor’s notice so payments can be matched to approved amounts.'}</p>
        <label>{step === 'approved' ? 'Adjustments or disallowances' : 'Notes'}<textarea rows={2} maxLength={500} value={text} onChange={event => setText(event.target.value)}/></label>
      </> : null}
      {step === 'needs_correction' || step === 'revise' ? <label>{step === 'revise' ? 'Why is the claim being revised?' : 'What needs fixing?'}<textarea required rows={3} maxLength={300} value={text} onChange={event => setText(event.target.value)}/></label> : null}
      {step === 'revise' ? <p className="field-hint">The submitted version, its outcome and its evidence stay on record. The revision starts as a new draft from the current records.</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={busy || (step === 'certify' && warnings > 0 && !acknowledge)}>{busy ? 'Saving…' : 'Save'} <ChevronRight size={15}/></Button></div>
    </form>
  </Modal>;
}
