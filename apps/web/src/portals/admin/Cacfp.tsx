import { useState } from 'react';
import { CalendarPlus, CheckCircle2, Coffee, Cookie, Download, Pencil, Printer, RefreshCw, Save, Trash2, UtensilsCrossed } from 'lucide-react';
import type { CacfpClaim, DashboardData, MealType } from '@compass/shared';
import { formatMoney } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { useAddCacfpClaim, useDeleteCacfpClaim, useRecordMeal, useUpdateCacfpClaim, useUpdateCenter } from '../../hooks/useCompass';
import { downloadCsv, printReport } from '../../lib/reports';
import { cacfpReport } from './reportDefs';
import { daysUntil, fmtDate, fmtShortDate, SectionHead, StatCard, todayIso } from './common';

const MEALS: { id: MealType; label: string; icon: typeof Coffee }[] = [
  { id: 'breakfast', label: 'Breakfast', icon: Coffee },
  { id: 'lunch', label: 'Lunch', icon: UtensilsCrossed },
  { id: 'snack', label: 'Snack', icon: Cookie },
];

const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
export const monthLabel = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' });
const CLAIM_STATUS: CacfpClaim['status'][] = ['draft', 'submitted', 'approved', 'paid'];
const CLAIM_STATUS_LABEL: Record<CacfpClaim['status'], string> = { draft: 'Draft', submitted: 'Submitted', approved: 'Approved', paid: 'Paid' };

/**
 * The center's CACFP renewal date: the one the director set, or an older
 * "renewal" event on the calendar. Undefined until one of them exists.
 */
export function cacfpRenewal(data: DashboardData): string | undefined {
  return data.center.cacfpRenewalDate || data.events.find(event => event.title.toLowerCase().includes('renewal'))?.date || undefined;
}

function MealCard({ data, date, meal, label, icon: Icon }: { data: DashboardData; date: string; meal: MealType; label: string; icon: typeof Coffee }) {
  const record = useRecordMeal();
  const existing = data.meals.find(item => item.date === date && item.meal === meal);
  const presentNow = data.children.filter(child => child.attendanceStatus !== 'expected').length;
  const [editing, setEditing] = useState(false);
  const [children, setChildren] = useState('');
  const [adults, setAdults] = useState('');
  const [error, setError] = useState('');
  const open = () => {
    setChildren(String(existing?.childCount ?? (date === todayIso() ? presentNow : 0)));
    setAdults(String(existing?.adultCount ?? 0));
    setError('');
    setEditing(true);
  };
  return <article className={`panel meal-card ${existing ? 'recorded' : ''}`}>
    <header><span className="meal-icon"><Icon/></span><div><h3>{label}</h3><small>{existing ? `Recorded by ${existing.recordedBy}` : 'Not recorded yet'}</small></div>{existing ? <CheckCircle2 className="meal-check" size={19}/> : null}</header>
    {editing ? <form className="meal-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try {
        await record.mutateAsync({ date, meal, childCount: Number(children) || 0, adultCount: Number(adults) || 0 });
        setEditing(false);
      } catch (failure) { setError(errorText(failure, 'Could not save these counts.')); }
    }}>
      <label>Children<input type="number" min={0} max={500} value={children} onChange={event => setChildren(event.target.value)}/></label>
      <label>Adults<input type="number" min={0} max={100} value={adults} onChange={event => setAdults(event.target.value)}/></label>
      <Button className="button-teal button-compact" disabled={record.isPending}><Save size={14}/> {record.isPending ? 'Saving…' : 'Save'}</Button>
      <Button type="button" className="button-ghost button-compact" onClick={() => setEditing(false)}>Cancel</Button>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </form> : <div className="meal-counts">
      <div><h2>{existing ? existing.childCount : '—'}</h2><small>Children</small></div>
      <div><h2>{existing ? existing.adultCount : '—'}</h2><small>Adults</small></div>
      <Button className={existing ? 'button-soft button-compact' : 'button-teal button-compact'} onClick={open}>{existing ? 'Edit counts' : 'Record counts'}</Button>
    </div>}
  </article>;
}

function RenewalModal({ data, onClose }: { data: DashboardData; onClose: () => void }) {
  const update = useUpdateCenter();
  const [date, setDate] = useState(cacfpRenewal(data) ?? '');
  const [error, setError] = useState('');
  return <Modal title="CACFP renewal date" eyebrow="Food program" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await update.mutateAsync({ cacfpRenewalDate: date }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save the renewal date.')); }
    }}>
      <label>Next renewal is due on<input type="date" value={date} onChange={event => setDate(event.target.value)}/></label>
      <p className="field-hint">Use the date on your sponsor’s or state agency’s renewal notice. Leave it empty to clear it.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={update.isPending}>{update.isPending ? 'Saving…' : 'Save date'}</Button></div>
    </form>
  </Modal>;
}

function NewClaimModal({ data, onClose }: { data: DashboardData; onClose: () => void }) {
  const create = useAddCacfpClaim();
  const thisMonth = todayIso().slice(0, 7);
  const taken = new Set(data.cacfpClaims.map(claim => claim.month));
  const [month, setMonth] = useState(taken.has(thisMonth) ? '' : thisMonth);
  const [error, setError] = useState('');
  return <Modal title="Start a claim" eyebrow="Monthly CACFP claim" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await create.mutateAsync({ month }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not start this claim.')); }
    }}>
      <label>Claim month<input type="month" required max={thisMonth} value={month} onChange={event => setMonth(event.target.value)}/></label>
      {month && taken.has(month) ? <p className="form-error">There is already a claim for {monthLabel(month)}.</p> : null}
      <p className="field-hint">Days entered fill in from the meal counts you record for that month. You can change the amount and status as the claim moves along.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={!month || taken.has(month) || create.isPending}>{create.isPending ? 'Starting…' : 'Start claim'}</Button></div>
    </form>
  </Modal>;
}

function ClaimModal({ data, claim, onClose }: { data: DashboardData; claim: CacfpClaim; onClose: () => void }) {
  const update = useUpdateCacfpClaim();
  const remove = useDeleteCacfpClaim();
  const mealDays = new Set(data.meals.filter(meal => meal.date.startsWith(claim.month)).map(meal => meal.date)).size;
  const [form, setForm] = useState({ status: claim.status, amount: (claim.amount / 100).toFixed(2), daysSubmitted: String(claim.daysSubmitted) });
  const [error, setError] = useState('');
  return <Modal title={`${monthLabel(claim.month)} claim`} eyebrow="Monthly CACFP claim" onClose={onClose}>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try {
        await update.mutateAsync({ claimId: claim.id, status: form.status, amount: Math.round((Number(form.amount) || 0) * 100), daysSubmitted: Math.min(Number(form.daysSubmitted) || 0, claim.daysInMonth) });
        onClose();
      } catch (failure) { setError(errorText(failure, 'Could not save this claim.')); }
    }}>
      <div className="form-row">
        <label>Status<select value={form.status} onChange={event => setForm({ ...form, status: event.target.value as CacfpClaim['status'] })}>{CLAIM_STATUS.map(status => <option key={status} value={status}>{CLAIM_STATUS_LABEL[status]}</option>)}</select></label>
        <label>Reimbursement amount ($)<input type="number" min={0} step="0.01" value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })}/></label>
      </div>
      <label>Days entered (of {claim.daysInMonth})<input type="number" min={0} max={claim.daysInMonth} value={form.daysSubmitted} onChange={event => setForm({ ...form, daysSubmitted: event.target.value })}/></label>
      <p className="field-hint">You have meal counts recorded on {mealDays} day{mealDays === 1 ? '' : 's'} in {monthLabel(claim.month)}.{mealDays !== Number(form.daysSubmitted) ? <> <button type="button" className="link-button" onClick={() => setForm({ ...form, daysSubmitted: String(mealDays) })}>Use {mealDays}</button></> : null}</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions">
        {claim.status === 'draft' ? <Button type="button" className="button-ghost" disabled={remove.isPending} onClick={async () => {
          if (!window.confirm(`Remove the ${monthLabel(claim.month)} draft claim?`)) return;
          setError('');
          try { await remove.mutateAsync({ claimId: claim.id }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not remove this claim.')); }
        }}><Trash2 size={15}/> Remove draft</Button> : null}
        <Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button>
        <Button className="button-primary" disabled={update.isPending}>{update.isPending ? 'Saving…' : 'Save claim'}</Button>
      </div>
    </form>
  </Modal>;
}

export function CacfpTab({ data }: { data: DashboardData }) {
  const [serviceDate, setServiceDate] = useState(todayIso());
  const [renewalOpen, setRenewalOpen] = useState(false);
  const [newClaim, setNewClaim] = useState(false);
  const [editingClaim, setEditingClaim] = useState<string | null>(null);
  const mealsOnDate = data.meals.filter(record => record.date === serviceDate);
  const mealsToday = data.meals.filter(record => record.date === todayIso());
  const totalToday = mealsToday.reduce((sum, record) => sum + record.childCount + record.adultCount, 0);
  const currentClaim = data.cacfpClaims.find(claim => claim.status === 'draft');
  const pastClaims = data.cacfpClaims.filter(claim => claim.status !== 'draft');
  const renewal = cacfpRenewal(data);
  const claimBeingEdited = data.cacfpClaims.find(claim => claim.id === editingClaim);
  const report = () => cacfpReport(data);
  const scrollToClaims = () => document.getElementById('cacfp-claims')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return <>
    <SectionHead title="CACFP — Food Program" subtitle="Daily meal counts, monthly claims, and program renewal.">
      <Button className="button-soft" onClick={() => printReport(report(), data.center.name)}><Printer size={16}/> Print counts</Button>
      <Button className="button-soft" onClick={() => downloadCsv('cacfp-meal-counts', report())}><Download size={16}/> CSV</Button>
      <Button className="button-primary" onClick={() => setNewClaim(true)}><CalendarPlus size={16}/> Start a claim</Button>
    </SectionHead>

    <section className="stat-grid stat-grid-4">
      <StatCard icon={<UtensilsCrossed/>} tone="teal" label="Meals Served Today" value={totalToday} actionLabel={`${mealsToday.length} of 3 services recorded`} onClick={() => setServiceDate(todayIso())}/>
      <StatCard icon={<CheckCircle2/>} tone="blue" label="Claim Month" value={currentClaim ? monthLabel(currentClaim.month) : '—'} actionLabel={currentClaim ? `${currentClaim.daysSubmitted} / ${currentClaim.daysInMonth} days · Open claim` : 'Start a claim'} onClick={() => currentClaim ? setEditingClaim(currentClaim.id) : setNewClaim(true)}/>
      <StatCard icon={<CheckCircle2/>} tone="green" label="Last Claim" value={pastClaims[0] ? formatMoney(pastClaims[0].amount) : '—'} actionLabel={pastClaims[0] ? `${monthLabel(pastClaims[0].month)} · ${CLAIM_STATUS_LABEL[pastClaims[0].status]}` : 'See claims history'} onClick={scrollToClaims}/>
      <StatCard icon={<RefreshCw/>} tone="amber" label="Renewal Due" value={renewal ? fmtShortDate(renewal) : 'Not set'} actionLabel={renewal ? (daysUntil(renewal) < 0 ? `${Math.abs(daysUntil(renewal))} days past · Change date` : `${daysUntil(renewal)} days remaining · Change date`) : 'Set renewal date'} onClick={() => setRenewalOpen(true)}/>
    </section>

    <div className="meal-service-head">
      <h2 className="subsection-title">{serviceDate === todayIso() ? 'Today’s' : 'Earlier'} meal service — {fmtDate(serviceDate)}</h2>
      <label className="inline-date">Meal service date<input type="date" max={todayIso()} value={serviceDate} onChange={event => setServiceDate(event.target.value || todayIso())}/></label>
    </div>
    <section className="meal-grid">{MEALS.map(({ id, label, icon }) => <MealCard key={`${serviceDate}-${id}`} data={data} date={serviceDate} meal={id} label={label} icon={icon}/>)}</section>
    {serviceDate !== todayIso() && !mealsOnDate.length ? <p className="empty-note">Nothing recorded for {fmtDate(serviceDate)} yet. Record each meal above to add it to that month’s claim.</p> : null}

    <section className="cacfp-lower" id="cacfp-claims">
      <article className="panel table-panel">
        <header><h2>Meal count log</h2><span className="muted-count">{data.meals.length} records</span></header>
        <div className="table-scroll">
          <table className="data-table">
            <thead><tr><th>Date</th><th>Meal</th><th>Children</th><th>Adults</th><th>Total</th><th>Recorded by</th><th></th></tr></thead>
            <tbody>{[...data.meals].sort((a, b) => b.date.localeCompare(a.date) || a.meal.localeCompare(b.meal)).map(record => <tr key={record.id}>
              <td>{fmtShortDate(record.date)}</td><td className="capitalize">{record.meal}</td><td>{record.childCount}</td><td>{record.adultCount}</td><td><strong>{record.childCount + record.adultCount}</strong></td><td>{record.recordedBy}</td>
              <td><Button className="button-ghost button-compact" aria-label={`Edit ${record.meal} on ${fmtShortDate(record.date)}`} onClick={() => { setServiceDate(record.date); window.scrollTo({ top: 0, behavior: 'smooth' }); }}><Pencil size={14}/></Button></td>
            </tr>)}</tbody>
          </table>
        </div>
        {!data.meals.length ? <p className="table-empty">No meal counts yet. Record breakfast, lunch and snack above each day.</p> : null}
      </article>
      <article className="panel claims-panel">
        <header><h2>Claims history</h2><Button className="button-soft button-compact" onClick={() => setNewClaim(true)}><CalendarPlus size={14}/> Start a claim</Button></header>
        {data.cacfpClaims.map(claim => <button type="button" className={`claim-row claim-row-button ${claim.status === 'draft' ? 'current' : ''}`} key={claim.id} onClick={() => setEditingClaim(claim.id)}>
          <div><b>{monthLabel(claim.month)}</b><small>{claim.status === 'draft' ? `In progress — ${claim.daysSubmitted} of ${claim.daysInMonth} days entered` : `${claim.daysSubmitted} of ${claim.daysInMonth} days · ${formatMoney(claim.amount)}`}</small></div>
          {claim.status === 'draft' ? <div className="claim-progress"><i style={{ width: `${Math.round((claim.daysSubmitted / Math.max(claim.daysInMonth, 1)) * 100)}%` }}/></div> : null}
          <span className={`status-select status-${claim.status === 'draft' ? 'inquiry' : claim.status === 'submitted' ? 'waitlist' : claim.status === 'approved' ? 'approved' : 'enrolled'}`}>{CLAIM_STATUS_LABEL[claim.status]}</span>
        </button>)}
        {!data.cacfpClaims.length ? <p className="table-empty">No claims yet. Start this month’s claim when you begin recording meals.</p> : null}
        <p className="empty-note">Reimbursement deposits post 4–6 weeks after state approval.</p>
      </article>
    </section>
    {renewalOpen ? <RenewalModal data={data} onClose={() => setRenewalOpen(false)}/> : null}
    {newClaim ? <NewClaimModal data={data} onClose={() => setNewClaim(false)}/> : null}
    {claimBeingEdited ? <ClaimModal data={data} claim={claimBeingEdited} onClose={() => setEditingClaim(null)}/> : null}
  </>;
}
