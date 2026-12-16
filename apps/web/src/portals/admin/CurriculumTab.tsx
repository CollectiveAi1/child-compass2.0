import { useState } from 'react';
import { BookOpen, Check, Download, Printer } from 'lucide-react';
import type { DashboardData } from '@compass/shared';
import { Button } from '../../components/ui';
import { FileList } from '../../components/FileCabinet';
import { downloadCsv, printReport } from '../../lib/reports';
import { fmtDateTime, roomName, SectionHead } from './common';

export function CurriculumTab({ data }: { data: DashboardData }) {
  const [roomId, setRoomId] = useState(data.curriculum[0]?.classroomId ?? data.classrooms[0]?.id ?? '');
  const plan = data.curriculum.find(item => item.classroomId === roomId) ?? data.curriculum[0];

  const printPlan = () => {
    if (!plan) return;
    printReport({
      title: `Lesson Plan — ${plan.theme}`, subtitle: `${roomName(data, plan.classroomId)} · ${fmtDateTime(plan.date)}`,
      columns: ['Time', 'Activity', 'Details'],
      rows: plan.schedule.map(item => [item.time, item.title, item.detail]),
      footer: `Goal: ${plan.goal} · Materials: ${plan.materials.join(', ')}`,
    }, data.center.name);
  };



  return <>
    <SectionHead title="Curriculum" subtitle="Weekly themes, daily rhythms, and shared teaching resources.">
      <Button className="button-soft" onClick={printPlan}><Printer size={16}/> Print plan</Button>
      {plan ? <Button className="button-soft" onClick={() => downloadCsv(`lesson-plan-${plan.classroomId}`, { title: plan.theme, columns: ['Time', 'Activity', 'Details'], rows: plan.schedule.map(item => [item.time, item.title, item.detail]) })}><Download size={16}/> CSV</Button> : null}
    </SectionHead>

    <div className="filter-chips room-tabs">{data.classrooms.map(room => <button key={room.id} className={roomId === room.id ? 'active' : ''} onClick={() => setRoomId(room.id)}><i style={{ background: room.color }}/>{room.name}</button>)}</div>

    {plan ? <section className="curriculum-admin-grid">
      <article className="panel curriculum-theme-card">
        <p className="eyebrow">{roomName(data, plan.classroomId)} · This week</p>
        <h2><BookOpen size={20} className="head-icon"/> {plan.theme}</h2>
        <p className="theme-goal">{plan.goal}</p>
        <h3>Materials basket</h3>
        <ul className="material-list">{plan.materials.map(item => <li key={item}><Check/>{item}</li>)}</ul>
      </article>
      <article className="panel">
        <header><h2>Day rhythm</h2></header>
        <div className="schedule-full">{plan.schedule.map(item => <div key={item.time}><time>{item.time}</time><i/><span><b>{item.title}</b><p>{item.detail}</p></span></div>)}</div>
      </article>
      <FileList data={data} category="curriculum" title="Teaching resources"/>
    </section> : <p className="empty-note">No curriculum plan found for this classroom yet.</p>}
  </>;
}
