import { Download, GraduationCap, PlayCircle } from 'lucide-react';
import type { DashboardData } from '@compass/shared';
import { PLANS } from '@compass/shared';
import { Button } from '../../components/ui';
import { useTraining } from '../../hooks/useCompass';
import { formatBytes } from '../../lib/reports';
import { EmptyNote, SectionHead } from './common';
import { includes } from './planAccess';

const isVideo = (fileName: string) => /\.(mp4|mov|m4v|webm)$/i.test(fileName);

/** Professional's training resources: guides and videos for directors and staff. */
export function TrainingTab({ data, onUpgrade }: { data: DashboardData; onUpgrade?: () => void }) {
  const unlocked = includes(data, 'training');
  const training = useTraining(unlocked);

  if (!unlocked) return <>
    <SectionHead title="Training" subtitle="Software guides, setup instructions and video walkthroughs for your directors and staff."/>
    <article className="panel shop-empty">
      <GraduationCap size={26}/>
      <h2>Training resources come with Professional</h2>
      <p>Professional adds Child Care Compass training videos, setup and orientation guides, staff user guides and step-by-step tutorials, plus advanced reporting, priority support and room for up to {PLANS.professional.childLimit} enrolled children.</p>
      {onUpgrade ? <Button className="button-primary" onClick={onUpgrade}>See plans</Button> : null}
    </article>
  </>;

  const resources = training.data?.resources ?? [];
  return <>
    <SectionHead title="Training" subtitle="Software guides, setup instructions and video walkthroughs for your directors and staff."/>
    {training.isLoading ? <EmptyNote>Loading training resources…</EmptyNote> : null}
    {training.isError ? <EmptyNote>Training resources couldn’t be loaded. Please try again in a moment.</EmptyNote> : null}
    {training.data && !resources.length ? <EmptyNote>New training resources are on the way. They will appear here as soon as they are published.</EmptyNote> : null}
    {resources.length ? <section className="report-grid">{resources.map(resource => <article className="panel report-card" key={resource.fileName}>
      <span className="report-icon tone-teal">{isVideo(resource.fileName) ? <PlayCircle/> : <GraduationCap/>}</span>
      <h3>{resource.name}</h3>
      <p>{isVideo(resource.fileName) ? 'Video' : 'Guide'} · {formatBytes(resource.size)}</p>
      <div className="report-actions">
        <a className="button button-teal button-compact" href={resource.url} target="_blank" rel="noopener noreferrer"><Download size={14}/> {isVideo(resource.fileName) ? 'Watch or download' : 'Download'}</a>
      </div>
    </article>)}</section> : null}
  </>;
}
