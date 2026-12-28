import { useState } from 'react';
import { BookOpen, Check, Download, Pencil, Plus, Printer, Trash2, X } from 'lucide-react';
import type { Curriculum, DashboardData } from '@compass/shared';
import { currentLessonPlan } from '@compass/shared';
import { Button, IconButton, Modal } from '../../components/ui';
import { FileList } from '../../components/FileCabinet';
import { useAddLessonPlan, useDeleteLessonPlan, useUpdateLessonPlan } from '../../hooks/useCompass';
import { downloadCsv, printReport } from '../../lib/reports';
import { roomName, SectionHead } from './common';

type Row = { time: string; title: string; detail: string };

const localToday = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
const dateLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const blankRow = (): Row => ({ time: '', title: '', detail: '' });

/** The New / Edit lesson plan form. */
export function LessonPlanModal({ data, plan, classroomId, onClose, onSaved }: { data: DashboardData; plan?: Curriculum; classroomId: string; onClose: () => void; onSaved: (plan: Curriculum) => void }) {
  const add = useAddLessonPlan();
  const update = useUpdateLessonPlan();
  const [roomId, setRoomId] = useState(plan?.classroomId ?? classroomId);
  const [date, setDate] = useState(plan?.date ?? localToday());
  const [theme, setTheme] = useState(plan?.theme ?? '');
  const [goal, setGoal] = useState(plan?.goal ?? '');
  const [materials, setMaterials] = useState((plan?.materials ?? []).join('\n'));
  const [rows, setRows] = useState<Row[]>(plan?.schedule.length ? plan.schedule.map(row => ({ ...row })) : [blankRow()]);
  const [error, setError] = useState('');
  const busy = add.isPending || update.isPending;
  const setRow = (index: number, field: keyof Row, value: string) => setRows(items => items.map((row, at) => at === index ? { ...row, [field]: value } : row));
  // A row needs a time and an activity; empty rows are dropped on save.
  const schedule = rows.map(row => ({ time: row.time.trim(), title: row.title.trim(), detail: row.detail.trim() })).filter(row => row.time || row.title || row.detail);
  const halfRow = schedule.find(row => !row.time || !row.title);
  const missing = !theme.trim() ? 'Give the plan a theme.' : halfRow ? 'Each day-rhythm row needs a time and an activity.' : '';

  return <Modal title={plan ? 'Edit lesson plan' : 'New lesson plan'} eyebrow="Curriculum" onClose={onClose} wide>
    <form className="stacked-form lesson-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      if (missing) return setError(missing);
      const input = { classroomId: roomId, date, theme: theme.trim(), goal: goal.trim(), materials: materials.split('\n').map(item => item.trim()).filter(Boolean), schedule };
      try {
        const saved = plan ? await update.mutateAsync({ planId: plan.id, ...input }) : await add.mutateAsync(input);
        onSaved(saved as Curriculum);
        onClose();
      } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save this lesson plan.'); }
    }}>
      <div className="form-row">
        <label>Classroom<select value={roomId} onChange={event => setRoomId(event.target.value)}>{data.classrooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label>
        <label>Plan date<input type="date" required value={date} onChange={event => setDate(event.target.value)}/></label>
      </div>
      <label>Theme<input required maxLength={100} value={theme} onChange={event => setTheme(event.target.value)} placeholder="Little Garden, Big Ideas"/></label>
      <label>Learning goal<textarea maxLength={400} value={goal} onChange={event => setGoal(event.target.value)} placeholder="What children will notice, practice or discover" rows={2}/></label>
      <label>Materials basket (one item per line)<textarea value={materials} onChange={event => setMaterials(event.target.value)} placeholder={'Magnifying glasses\nLeaf rubbing crayons'} rows={3}/></label>
      <div className="field-group">
        <label>Day rhythm</label>
        <div className="schedule-editor">
          {rows.map((row, index) => <div className="schedule-row" key={index}>
            <input aria-label={`Time ${index + 1}`} maxLength={20} value={row.time} onChange={event => setRow(index, 'time', event.target.value)} placeholder="9:00 AM"/>
            <input aria-label={`Activity ${index + 1}`} maxLength={80} value={row.title} onChange={event => setRow(index, 'title', event.target.value)} placeholder="Circle time"/>
            <input aria-label={`Details ${index + 1}`} maxLength={400} value={row.detail} onChange={event => setRow(index, 'detail', event.target.value)} placeholder="Details (optional)"/>
            <IconButton type="button" label={`Remove row ${index + 1}`} onClick={() => setRows(items => items.length > 1 ? items.filter((_, at) => at !== index) : [blankRow()])}><X size={15}/></IconButton>
          </div>)}
          <button type="button" className="link-button" onClick={() => setRows(items => [...items, blankRow()])}><Plus size={14}/> Add a time block</button>
        </div>
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={busy || !theme.trim()}>{busy ? 'Saving…' : plan ? 'Save changes' : 'Save lesson plan'}</Button></div>
    </form>
  </Modal>;
}

export function CurriculumTab({ data }: { data: DashboardData }) {
  const [roomId, setRoomId] = useState(data.classrooms[0]?.id ?? data.curriculum[0]?.classroomId ?? '');
  const [planId, setPlanId] = useState<string>();
  const [editing, setEditing] = useState<'new' | Curriculum | null>(null);
  const [error, setError] = useState('');
  const remove = useDeleteLessonPlan();
  const roomPlans = data.curriculum.filter(item => item.classroomId === roomId).sort((a, b) => b.date.localeCompare(a.date));
  const current = currentLessonPlan(data.curriculum, roomId);
  const plan = roomPlans.find(item => item.id === planId) ?? current;

  const printPlan = () => {
    if (!plan) return;
    printReport({
      title: `Lesson Plan — ${plan.theme}`, subtitle: `${roomName(data, plan.classroomId)} · ${dateLabel(plan.date)}`,
      columns: ['Time', 'Activity', 'Details'],
      rows: plan.schedule.map(item => [item.time, item.title, item.detail]),
      footer: `Goal: ${plan.goal} · Materials: ${plan.materials.join(', ')}`,
    }, data.center.name);
  };
  const deletePlan = () => {
    if (!plan || !window.confirm(`Delete the “${plan.theme}” lesson plan for ${roomName(data, plan.classroomId)}?`)) return;
    setError('');
    remove.mutate({ planId: plan.id }, { onSuccess: () => setPlanId(undefined), onError: failure => setError(failure instanceof Error ? failure.message : 'Could not delete this lesson plan.') });
  };

  return <>
    <SectionHead title="Curriculum" subtitle="Weekly themes, daily rhythms, and shared teaching resources.">
      {data.classrooms.length ? <Button className="button-primary" onClick={() => setEditing('new')}><Plus size={16}/> New lesson plan</Button> : null}
      {plan ? <Button className="button-soft" onClick={printPlan}><Printer size={16}/> Print plan</Button> : null}
      {plan ? <Button className="button-soft" onClick={() => downloadCsv(`lesson-plan-${plan.classroomId}-${plan.date}`, { title: plan.theme, columns: ['Time', 'Activity', 'Details'], rows: plan.schedule.map(item => [item.time, item.title, item.detail]) })}><Download size={16}/> CSV</Button> : null}
    </SectionHead>

    <div className="filter-chips room-tabs">{data.classrooms.map(room => <button key={room.id} className={roomId === room.id ? 'active' : ''} onClick={() => { setRoomId(room.id); setPlanId(undefined); }}><i style={{ background: room.color }}/>{room.name}</button>)}</div>

    {roomPlans.length > 1 ? <div className="plan-picker">
      <label htmlFor="plan-select" className="eyebrow">Plans for this room</label>
      <select id="plan-select" value={plan?.id} onChange={event => setPlanId(event.target.value)}>{roomPlans.map(item => <option key={item.id} value={item.id}>{dateLabel(item.date)} · {item.theme}{item.id === current?.id ? ' (current)' : ''}</option>)}</select>
    </div> : null}
    {error ? <p className="form-error" role="alert">{error}</p> : null}

    {plan ? <section className="curriculum-admin-grid">
      <article className="panel curriculum-theme-card">
        <p className="eyebrow">{roomName(data, plan.classroomId)} · {plan.id === current?.id ? 'Current plan' : dateLabel(plan.date)}</p>
        <h2><BookOpen size={20} className="head-icon"/> {plan.theme}</h2>
        <p className="theme-goal">{plan.goal}</p>
        <h3>Materials basket</h3>
        {plan.materials.length ? <ul className="material-list">{plan.materials.map(item => <li key={item}><Check/>{item}</li>)}</ul> : <p className="empty-note">No materials listed.</p>}
        <div className="modal-actions">
          <Button className="button-soft button-compact" onClick={() => setEditing(plan)}><Pencil size={14}/> Edit plan</Button>
          <Button className="button-ghost button-compact" aria-label={`Delete ${plan.theme}`} disabled={remove.isPending} onClick={deletePlan}><Trash2 size={14}/> Delete</Button>
        </div>
        <p className="plan-meta">Plan date {dateLabel(plan.date)}{plan.updatedBy ? ` · Saved by ${plan.updatedBy}` : ''}</p>
      </article>
      <article className="panel">
        <header><h2>Day rhythm</h2></header>
        {plan.schedule.length ? <div className="schedule-full">{plan.schedule.map((item, index) => <div key={`${item.time}-${index}`}><time>{item.time}</time><i/><span><b>{item.title}</b><p>{item.detail}</p></span></div>)}</div> : <p className="empty-note">No time blocks yet. Edit the plan to add the day’s rhythm.</p>}
      </article>
      <FileList data={data} category="curriculum" title="Teaching resources"/>
    </section> : <article className="panel empty-panel">
      <p className="empty-note">{data.classrooms.length ? 'No lesson plan for this classroom yet.' : 'Add a classroom in Settings first, then write its lesson plans here.'}</p>
      {data.classrooms.length ? <Button className="button-primary" onClick={() => setEditing('new')}><Plus size={16}/> New lesson plan</Button> : null}
    </article>}

    {editing ? <LessonPlanModal data={data} plan={editing === 'new' ? undefined : editing} classroomId={roomId} onClose={() => setEditing(null)} onSaved={saved => { setRoomId(saved.classroomId); setPlanId(saved.id); }}/> : null}
  </>;
}
