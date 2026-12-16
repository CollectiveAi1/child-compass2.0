import type { ReactNode } from 'react';
import { Download, Printer } from 'lucide-react';
import type { DashboardData, DocumentCategory } from '@compass/shared';
import { DOCUMENT_CATEGORIES } from '@compass/shared';
import { FileCabinet } from '../../components/FileCabinet';
import { Button, Modal } from '../../components/ui';
import { downloadCsv, printReport, type ReportTable } from '../../lib/reports';

// The Reports tab (all categories) and Licensing Compliance forms (licensing
// records) show the same file cabinet as the Files tab, narrowed by category.
export function DocumentVault({ data, categories = DOCUMENT_CATEGORIES, defaultCategory = 'other', title = 'Document Vault', subtitle = 'Upload, store, and share center files: forms, records, licenses, and curriculum resources.', headerExtra }: {
  data: DashboardData; categories?: DocumentCategory[]; defaultCategory?: DocumentCategory; title?: string; subtitle?: string; headerExtra?: ReactNode;
}) {
  return <FileCabinet data={data} categories={categories} defaultCategory={defaultCategory} title={title} subtitle={subtitle} headerExtra={headerExtra}/>;
}

// Shared report preview with print / CSV actions.
export function ReportPreviewModal({ table, centerName, onClose }: { table: ReportTable; centerName: string; onClose: () => void }) {
  return <Modal title={table.title} eyebrow={table.subtitle ?? 'Report preview'} onClose={onClose} wide>
    <div className="table-scroll preview-scroll">
      <table className="data-table preview-table">
        <thead><tr>{table.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {table.footer ? <p className="empty-note">{table.footer}</p> : null}
    <div className="modal-actions">
      <Button className="button-soft" onClick={() => printReport(table, centerName)}><Printer size={16}/> Print / Save PDF</Button>
      <Button className="button-primary" onClick={() => downloadCsv(table.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), table)}><Download size={16}/> Download CSV</Button>
    </div>
  </Modal>;
}
