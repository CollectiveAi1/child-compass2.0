import { useState } from 'react';
import { Download, Eye, LockKeyhole, Printer } from 'lucide-react';
import type { AdvancedReportId, DashboardData, PlanAccess, PlanFeature, ReportTable } from '@compass/shared';
import { PLAN_FEATURES } from '@compass/shared';
import { Button } from '../../components/ui';
import { useAdvancedReportLoader } from '../../hooks/useCompass';
import { downloadCsv, printReport } from '../../lib/reports';

/** The plan limits the server sent. A server from before plan gating sends none: nothing is held back. */
export function accessOf(data: DashboardData): PlanAccess {
  return data.access ?? { features: [...PLAN_FEATURES.professional] };
}

export const includes = (data: DashboardData, feature: PlanFeature) => accessOf(data).features.includes(feature);

/** The small "Professional" lock shown in place of a Professional-only action. */
export function ProfessionalLock({ onUpgrade, label = 'See plans' }: { onUpgrade?: () => void; label?: string }) {
  return <div className="report-actions">
    <span className="pill pill-info"><LockKeyhole size={12}/> Professional</span>
    {onUpgrade ? <Button className="button-ghost button-compact" onClick={onUpgrade}>{label}</Button> : null}
  </div>;
}

/**
 * Preview, print and CSV for one of Professional's reports, which the server
 * builds. Centers without advanced reporting see the Professional lock.
 */
export function AdvancedReportActions({ reportId, data, onPreview, onUpgrade, compact = true }: {
  reportId: AdvancedReportId; data: DashboardData; onPreview?: (table: ReportTable) => void; onUpgrade?: () => void; compact?: boolean;
}) {
  const load = useAdvancedReportLoader();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!includes(data, 'advanced_reports')) return <ProfessionalLock onUpgrade={onUpgrade}/>;
  const run = async (use: (table: ReportTable) => void) => {
    setBusy(true);
    setError(null);
    try { use(await load(reportId)); } catch (failure) { setError(failure instanceof Error ? failure.message : 'This report couldn’t be built. Please try again.'); } finally { setBusy(false); }
  };
  const size = compact ? ' button-compact' : '';
  return <>
    <div className="report-actions">
      {onPreview ? <Button className={`button-ghost${size}`} disabled={busy} onClick={() => void run(onPreview)}><Eye size={14}/> Preview</Button> : null}
      <Button className={`button-soft${size}`} disabled={busy} onClick={() => void run(table => printReport(table, data.center.name))}><Printer size={14}/> Print</Button>
      <Button className={`button-teal${size}`} disabled={busy} onClick={() => void run(table => downloadCsv(reportId, table))}><Download size={14}/> CSV</Button>
    </div>
    {error ? <p className="square-muted" role="alert">{error}</p> : null}
  </>;
}
