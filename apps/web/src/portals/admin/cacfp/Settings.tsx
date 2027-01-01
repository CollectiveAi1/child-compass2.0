import { useState } from 'react';
import { Save } from 'lucide-react';
import type { ApprovedService, CacfpSettings, DashboardData, EligibilityCategory, RateType } from '@compass/shared';
import { CACFP_SERVICES, DEFAULT_TIME_ZONE, RATE_SCHEDULES, rateLabel, US_TIME_ZONES } from '@compass/shared';
import { Button } from '../../../components/ui';
import { useCacfpSettings } from '../../../hooks/useCompass';
import { fmtDate } from '../common';
import { errorText, settingsOf } from './model';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function SettingsSection({ data }: { data: DashboardData }) {
  const save = useCacfpSettings();
  const current = settingsOf(data);
  const directors = data.staff.filter(member => member.role === 'admin');
  const [timeZone, setTimeZone] = useState(data.center.timeZone || DEFAULT_TIME_ZONE);
  const [form, setForm] = useState<CacfpSettings>(current);
  const [closed, setClosed] = useState(current.closedDates.join('\n'));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<CacfpSettings>) => { setSaved(false); setForm(value => ({ ...value, ...patch })); };
  const toggleService = (service: ApprovedService['service'], on: boolean) => set({ approvedServices: on ? [...form.approvedServices, { service, start: '12:00', end: '13:00' }].sort((a, b) => CACFP_SERVICES.findIndex(item => item.id === a.service) - CACFP_SERVICES.findIndex(item => item.id === b.service)) : form.approvedServices.filter(item => item.service !== service) });
  const setWindow = (service: ApprovedService['service'], patch: Partial<ApprovedService>) => set({ approvedServices: form.approvedServices.map(item => item.service === service ? { ...item, ...patch } : item) });
  const toggleId = (key: 'claimPreparerIds' | 'financialReviewerIds', id: string, on: boolean) => set({ [key]: on ? [...form[key], id] : form[key].filter(item => item !== id) });
  const pct = form.claimingPercentages ?? { free: 0, reduced: 0, paid: 100 };
  const blended = form.blendedRates ?? { breakfast: 0, lunch: 0, snack: 0 };

  return <form className="settings-cacfp" onSubmit={async event => {
    event.preventDefault(); setError(''); setSaved(false);
    const closedDates = closed.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
    if (closedDates.some(item => !/^\d{4}-\d{2}-\d{2}$/.test(item))) { setError('Write closed dates like 2026-12-25, one per line.'); return; }
    const { updatedAt: _a, updatedBy: _b, ...rest } = form;
    try { await save.mutateAsync({ ...rest, closedDates, timeZone, agreementStart: form.agreementStart ?? '', agreementEnd: form.agreementEnd ?? '', effectiveFrom: form.effectiveFrom ?? '' }); setSaved(true); } catch (failure) { setError(errorText(failure, 'Could not save these settings.')); }
  }}>
    <article className="panel">
      <header><h2>Program details</h2></header>
      <div className="stacked-form">
        <div className="form-row form-row-3">
          <label>Site ID<input maxLength={60} value={form.siteId ?? ''} onChange={event => set({ siteId: event.target.value })}/></label>
          <label>State<input maxLength={2} value={form.state} onChange={event => set({ state: event.target.value.toUpperCase() })}/></label>
          <label>Site time zone<select value={timeZone} onChange={event => { setSaved(false); setTimeZone(event.target.value); }}>{US_TIME_ZONES.map(zone => <option key={zone.id} value={zone.id}>{zone.label}</option>)}</select><span className="field-hint">“Today” and every service date follow this zone, wherever you sign in from.</span></label>
        </div>
        <div className="form-row form-row-3">
          <label>Program type<select value={form.programType} onChange={event => set({ programType: event.target.value as CacfpSettings['programType'] })}><option value="center">Child care center</option><option value="at_risk">At-risk afterschool</option><option value="outside_school_hours">Outside-school-hours</option><option value="head_start">Head Start</option><option value="family_home">Family child care home</option></select>{form.programType !== 'center' ? <span className="field-hint">Only ordinary centers are calculated today. Other types need their own rules.</span> : null}</label>
          <label>Ownership<select value={form.ownership} onChange={event => set({ ownership: event.target.value as CacfpSettings['ownership'] })}><option value="nonprofit">Nonprofit</option><option value="for_profit">For-profit</option><option value="public">Public</option></select></label>
          <label>Participation<select value={form.participation} onChange={event => set({ participation: event.target.value as CacfpSettings['participation'] })}><option value="direct">Direct with the state</option><option value="sponsored">Through a sponsor</option></select></label>
        </div>
        <div className="form-row">
          {form.participation === 'sponsored' ? <label>Sponsor name<input maxLength={120} value={form.sponsorName ?? ''} onChange={event => set({ sponsorName: event.target.value })}/></label> : null}
          <label>Program identifiers<input maxLength={160} value={form.programIds ?? ''} placeholder="e.g. state site ID, agreement number" onChange={event => set({ programIds: event.target.value })}/></label>
        </div>
      </div>
    </article>

    <article className="panel">
      <header><h2>Operating rules</h2></header>
      <div className="stacked-form">
        <div className="form-row form-row-3">
          <label>Agreement start<input type="date" value={form.agreementStart ?? ''} onChange={event => set({ agreementStart: event.target.value })}/></label>
          <label>Agreement end<input type="date" value={form.agreementEnd ?? ''} onChange={event => set({ agreementEnd: event.target.value })}/></label>
          <label>Licensed capacity<input value={data.center.capacity} disabled/><span className="field-hint">From the center profile under Settings.</span></label>
        </div>
        <fieldset className="component-picks"><legend>Approved days</legend>{DAYS.map((day, index) => <label key={day} className="checkbox-line"><input type="checkbox" checked={form.operatingDays.includes(index)} onChange={event => set({ operatingDays: event.target.checked ? [...form.operatingDays, index] : form.operatingDays.filter(item => item !== index) })}/> {day}</label>)}</fieldset>
        <fieldset className="service-windows"><legend>Approved meal services and times</legend>{CACFP_SERVICES.map(item => { const on = form.approvedServices.find(entry => entry.service === item.id); return <div key={item.id} className="service-window">
          <label className="checkbox-line"><input type="checkbox" checked={Boolean(on)} onChange={event => toggleService(item.id, event.target.checked)}/> {item.label}</label>
          {on ? <><input type="time" value={on.start} aria-label={`${item.label} starts`} onChange={event => setWindow(item.id, { start: event.target.value })}/><span>to</span><input type="time" value={on.end} aria-label={`${item.label} ends`} onChange={event => setWindow(item.id, { end: event.target.value })}/></> : null}
        </div>; })}</fieldset>
        <p className="field-hint">Children can be claimed for up to two meals and one snack, or one meal and two snacks, each day. Extra meals can be logged but stay out of the claim.</p>
        <label>Closed days and holidays<textarea rows={3} value={closed} placeholder={'2026-12-25\n2027-01-01'} onChange={event => { setSaved(false); setClosed(event.target.value); }}/><span className="field-hint">One date per line. Missing meal records aren’t flagged on these days.</span></label>
      </div>
    </article>

    <article className="panel">
      <header><h2>Claiming</h2></header>
      <div className="stacked-form">
        <div className="form-row form-row-3">
          <label>Claiming method<select value={form.claimingMethod} onChange={event => set({ claimingMethod: event.target.value as CacfpSettings['claimingMethod'] })}><option value="actual">Actual categories (count × rate)</option><option value="percentages">Claiming percentages</option><option value="blended">Blended rate</option></select></label>
          <label>Rate region<select value={form.rateRegion} onChange={event => set({ rateRegion: event.target.value as CacfpSettings['rateRegion'] })}><option value="contiguous">Contiguous states</option><option value="alaska">Alaska</option><option value="hawaii">Hawaii, Guam, Puerto Rico, Virgin Islands</option></select></label>
          <label className="checkbox-line"><input type="checkbox" checked={form.requireEnrollmentForm} onChange={event => set({ requireEnrollmentForm: event.target.checked })}/> Claim only children with a CACFP enrollment form</label>
        </div>
        {form.claimingMethod === 'percentages' ? <div className="form-row form-row-3">
          {(['free', 'reduced', 'paid'] as EligibilityCategory[]).map(category => <label key={category}>{category === 'reduced' ? 'Reduced-price' : category[0]!.toUpperCase() + category.slice(1)} %<input type="number" min={0} max={100} step="0.01" value={pct[category]} onChange={event => set({ claimingPercentages: { ...pct, [category]: Number(event.target.value) || 0 } })}/></label>)}
          <label>Rounding<select value={form.percentageRounding ?? 'round_meals'} onChange={event => set({ percentageRounding: event.target.value as CacfpSettings['percentageRounding'] })}><option value="round_meals">Round to whole meals per category</option><option value="round_amount">Round the dollar amount</option></select></label>
        </div> : null}
        {form.claimingMethod === 'blended' ? <div className="form-row form-row-3">{(['breakfast', 'lunch', 'snack'] as RateType[]).map(type => <label key={type}>{type === 'lunch' ? 'Lunch / supper' : type[0]!.toUpperCase() + type.slice(1)} blended rate ($)<input type="number" min={0} step="0.0001" value={(blended[type] / 100).toFixed(2)} onChange={event => set({ blendedRates: { ...blended, [type]: Math.round((Number(event.target.value) || 0) * 100) } })}/></label>)}</div> : null}
        <div className="form-row form-row-3">
          <label>Sponsor cutoff (day of next month)<input type="number" min={0} max={31} value={form.sponsorCutoffDay ?? 0} onChange={event => set({ sponsorCutoffDay: Number(event.target.value) || 0 })}/><span className="field-hint">0 = none. Federal rules allow 60 days after month end.</span></label>
          <label>Filing deadline (days after month end)<input type="number" min={1} max={365} value={form.filingDeadlineDays} onChange={event => set({ filingDeadlineDays: Number(event.target.value) || 60 })}/></label>
          <label>Settings apply from<input type="date" value={form.effectiveFrom ?? ''} onChange={event => set({ effectiveFrom: event.target.value })}/></label>
        </div>
        <label>Source of these settings<input maxLength={300} value={form.sourceNote ?? ''} placeholder="e.g. Agreement 2025-26, sponsor letter of Aug 4" onChange={event => set({ sourceNote: event.target.value })}/></label>
        <div className="rate-preview">{RATE_SCHEDULES.map(schedule => <div key={schedule.id}><b>{schedule.label}</b>{(['breakfast', 'lunch', 'snack'] as RateType[]).map(type => <small key={type}>{type === 'lunch' ? 'Lunch/supper' : type}: {rateLabel(schedule.rates[form.rateRegion][type].free)} / {rateLabel(schedule.rates[form.rateRegion][type].reduced)} / {rateLabel(schedule.rates[form.rateRegion][type].paid)}</small>)}<small className="muted">{schedule.source}</small></div>)}</div>
      </div>
    </article>

    <article className="panel">
      <header><h2>Who does what</h2></header>
      <p className="field-hint">Teachers record meals for their own classrooms and never see eligibility or money. Directors review. If you name people below, only they can certify claims or record payments and expenses; with nobody named, every director can.</p>
      <div className="form-row">
        <fieldset className="component-picks"><legend>Authorized claim preparers</legend>{directors.map(member => <label key={member.id} className="checkbox-line"><input type="checkbox" checked={form.claimPreparerIds.includes(member.id)} onChange={event => toggleId('claimPreparerIds', member.id, event.target.checked)}/> {member.name}</label>)}</fieldset>
        <fieldset className="component-picks"><legend>Financial reviewers</legend>{directors.map(member => <label key={member.id} className="checkbox-line"><input type="checkbox" checked={form.financialReviewerIds.includes(member.id)} onChange={event => toggleId('financialReviewerIds', member.id, event.target.checked)}/> {member.name}</label>)}</fieldset>
      </div>
    </article>

    <div className="settings-save">
      {current.updatedAt ? <small>Last changed by {current.updatedBy} on {fmtDate(current.updatedAt)}. Every change goes into the change history.</small> : <small>Every change goes into the change history.</small>}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {saved ? <p className="form-notice" role="status">Settings saved.</p> : null}
      <Button className="button-primary" disabled={save.isPending}><Save size={15}/> {save.isPending ? 'Saving…' : 'Save settings'}</Button>
    </div>
  </form>;
}
