import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Printer, Trash2 } from 'lucide-react';
import type { CacfpMenu, CacfpService, DashboardData, MealComponent } from '@compass/shared';
import { COMPONENT_LABEL, MEAL_COMPONENTS, missingComponents, serviceInfo } from '@compass/shared';
import { Button, Modal } from '../../../components/ui';
import { useDeleteMenu, useSaveMenu } from '../../../hooks/useCompass';
import { useSession } from '../../../lib/session';
import { printReport } from '../../../lib/reports';
import { fmtShortDate, todayIso } from '../common';
import { errorText, settingsOf } from './model';
import { menuReport } from './reports';

const weekStart = (date: string) => { const day = new Date(`${date}T12:00:00Z`); day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7)); return day.toISOString().slice(0, 10); };
const plus = (date: string, days: number) => { const day = new Date(`${date}T12:00:00Z`); day.setUTCDate(day.getUTCDate() + days); return day.toISOString().slice(0, 10); };

/** Weekly menu planner: planned against actually served, with a meal pattern check on what was served. */
export function MenusSection({ data }: { data: DashboardData }) {
  const role = useSession(state => state.user?.role);
  const settings = settingsOf(data);
  const [monday, setMonday] = useState(weekStart(todayIso()));
  const [editing, setEditing] = useState<{ date: string; service: CacfpService } | null>(null);
  const days = Array.from({ length: 7 }, (_, index) => plus(monday, index)).filter(date => settings.operatingDays.includes(new Date(`${date}T12:00:00Z`).getUTCDay()));
  const services = settings.approvedServices.map(item => item.service);
  const menus = data.cacfpMenus ?? [];
  const find = (date: string, service: CacfpService) => menus.find(menu => menu.date === date && menu.service === service && !menu.ageGroup);
  return <>
    <div className="menu-toolbar">
      <Button className="button-ghost button-compact" onClick={() => setMonday(plus(monday, -7))}>← Previous week</Button>
      <b>Week of {fmtShortDate(monday)}</b>
      <Button className="button-ghost button-compact" onClick={() => setMonday(plus(monday, 7))}>Next week →</Button>
      <Button className="button-soft button-compact" onClick={() => printReport(menuReport(data, monday, plus(monday, 6)), data.center.name)}><Printer size={14}/> Print menu & food service record</Button>
    </div>
    <article className="panel table-panel">
      <div className="table-scroll"><table className="data-table menu-table">
        <thead><tr><th>Service</th>{days.map(date => <th key={date}>{new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</th>)}</tr></thead>
        <tbody>{services.map(service => <tr key={service}><td><b>{serviceInfo(service).label}</b></td>{days.map(date => {
          const menu = find(date, service);
          const issue = menu?.served ? missingComponents(service, menu.components) : undefined;
          const due = date <= todayIso() && !menu?.served;
          const editable = role === 'admin' || date <= todayIso();
          return <td key={date}><button type="button" className={`menu-cell ${menu?.served ? 'served' : ''} ${due ? 'due' : ''}`} disabled={!editable} onClick={() => setEditing({ date, service })}>
            <span>{menu?.planned || (editable ? 'Plan menu' : '—')}</span>
            {menu?.served ? <small>{issue ? <><AlertTriangle size={12}/> Pattern check</> : <><CheckCircle2 size={12}/> Served recorded</>}</small> : due ? <small><AlertTriangle size={12}/> Record what was served</small> : null}
          </button></td>;
        })}</tr>)}</tbody>
      </table></div>
      <p className="empty-note">Claimed meals need an actual menu on record. Infant meals follow the infant pattern and aren’t checked here; note each infant’s feeding instructions on their eligibility record.</p>
    </article>
    {editing ? <MenuModal data={data} {...editing} existing={find(editing.date, editing.service)} onClose={() => setEditing(null)}/> : null}
  </>;
}

function MenuModal({ data, date, service, existing, onClose }: { data: DashboardData; date: string; service: CacfpService; existing?: CacfpMenu; onClose: () => void }) {
  const save = useSaveMenu();
  const remove = useDeleteMenu();
  const role = useSession(state => state.user?.role);
  const [form, setForm] = useState({ planned: existing?.planned ?? '', served: existing?.served ?? '', components: existing?.components ?? [] as MealComponent[], substitutions: existing?.substitutions ?? '', documentation: existing?.documentation ?? '' });
  const [error, setError] = useState('');
  const past = date <= todayIso();
  const issue = form.served ? missingComponents(service, form.components) : undefined;
  const previous = (data.cacfpMenus ?? []).filter(menu => menu.service === service && menu.date < date).sort((a, b) => b.date.localeCompare(a.date))[0];
  return <Modal title={`${serviceInfo(service).label} · ${fmtShortDate(date)}`} eyebrow="Menu" onClose={onClose} wide>
    <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { await save.mutateAsync({ date, service, ...form, served: form.served || undefined }); onClose(); } catch (failure) { setError(errorText(failure, 'Could not save this menu.')); }
    }}>
      <label>Planned menu<textarea rows={2} maxLength={400} value={form.planned} disabled={role !== 'admin'} onChange={event => setForm({ ...form, planned: event.target.value })}/>
        {previous && !form.planned && role === 'admin' ? <button type="button" className="link-button" onClick={() => setForm({ ...form, planned: previous.planned })}><Copy size={12}/> Use {fmtShortDate(previous.date)}’s menu</button> : null}</label>
      {past ? <>
        <label>What was actually served<textarea rows={2} maxLength={400} value={form.served} placeholder="Leave empty until the meal is served" onChange={event => setForm({ ...form, served: event.target.value })}/>
          {!form.served && form.planned ? <button type="button" className="link-button" onClick={() => setForm({ ...form, served: form.planned })}>Served as planned</button> : null}</label>
        <fieldset className="component-picks"><legend>Components served</legend>{MEAL_COMPONENTS.map(item => <label key={item} className="checkbox-line"><input type="checkbox" checked={form.components.includes(item)} onChange={event => setForm({ ...form, components: event.target.checked ? [...form.components, item] : form.components.filter(entry => entry !== item) })}/> {COMPONENT_LABEL[item]}</label>)}</fieldset>
        {issue ? <p className="roster-warning"><AlertTriangle size={14}/> {issue}</p> : null}
        <label>Substitutions and portion notes<input maxLength={400} value={form.substitutions} onChange={event => setForm({ ...form, substitutions: event.target.value })}/></label>
      </> : <p className="field-hint">Record what was actually served on the day of the meal.</p>}
      <label>Food documentation on file<input maxLength={400} value={form.documentation} placeholder="Nutrition labels, CN labels, product formulation statements" onChange={event => setForm({ ...form, documentation: event.target.value })}/></label>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions">
        {existing && role === 'admin' && !existing.served ? <Button type="button" className="button-ghost" onClick={async () => { await remove.mutateAsync({ id: existing.id }); onClose(); }}><Trash2 size={14}/> Remove</Button> : null}
        <Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save menu'}</Button>
      </div>
    </form>
  </Modal>;
}
