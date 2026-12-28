import { useState, type ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Download, FileText, FolderOpen, Share2, Trash2, Upload } from 'lucide-react';
import type { CenterDocument, DashboardData, DocumentCategory, FileAudience } from '@compass/shared';
import { DOCUMENT_CATEGORIES, fileAudienceOf } from '@compass/shared';
import { Button, Modal } from './ui';
import { useDeleteDocument, useUpdateDocument, useUploadDocument } from '../hooks/useCompass';
import { audienceChoices, categoryLabel, childFileChoices, downloadCenterFile, INLINE_STORAGE, isChildRecord, isStaffRecord, sharedWith, staffFileChoices, type FileDetails } from '../lib/files';
import { formatBytes } from '../lib/reports';
import { useSession } from '../lib/session';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

/** Whether the signed-in person may rename, reshare or remove this file. */
function canManage(user: { id: string; name: string; role: string }, document: CenterDocument) {
  if (user.role === 'admin') return true;
  if (user.role !== 'teacher') return false;
  return document.uploadedById ? document.uploadedById === user.id : document.uploadedBy === user.name;
}

// Upload a new file, or change an existing file's name, category and who can see it.
export function FileForm({ data, categories, defaultCategory, defaultAudience, document, staffFile, childFile, onClose }: {
  data: DashboardData; categories: DocumentCategory[]; defaultCategory: DocumentCategory; defaultAudience: FileAudience; document?: CenterDocument;
  /** Upload straight into one staff member's own file, optionally for one of their credentials. */
  staffFile?: { staffId: string; credential?: string };
  /** Upload straight onto one child's profile (directors). */
  childFile?: { childId: string };
  onClose: () => void;
}) {
  const user = useSession(state => state.user)!;
  const token = useSession(state => state.token)!;
  const upload = useUploadDocument();
  const update = useUpdateDocument();
  const choices = staffFile ? staffFileChoices(user.role) : childFile && user.role === 'admin' ? childFileChoices() : audienceChoices(user.role);
  const team = data.staff ?? [];
  const staffChoices = user.role === 'admin' ? team : team.filter(member => member.id === user.id);
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState<FileDetails>(() => ({
    name: document?.name ?? '',
    category: document?.category ?? defaultCategory,
    audience: document ? fileAudienceOf(document) : staffFile ? 'person' : childFile ? 'admins' : defaultAudience,
    classroomId: document?.classroomId ?? data.classrooms[0]?.id,
    childId: childFile?.childId ?? document?.childId ?? data.children[0]?.id,
    staffId: staffFile?.staffId ?? document?.staffId ?? (user.role === 'admin' ? team[0]?.id : user.id),
    credential: staffFile?.credential ?? document?.credential ?? '',
    note: document?.note ?? '',
  }));
  const staffMember = team.find(member => member.id === form.staffId);
  const credentialNames = [...new Set((staffMember?.credentials ?? []).map(credential => credential.name).filter(Boolean))];
  const [error, setError] = useState('');
  const storage = data.fileStorage ?? INLINE_STORAGE;
  const busy = upload.isPending || update.isPending;
  const audienceAllowed = choices.some(choice => choice.value === form.audience) ? form.audience : choices[0]?.value ?? 'staff';
  // "Directors only" on a staff record keeps the file filed under that person.
  const keepsRecord = user.role === 'admin' && (!!staffFile || (!!document && isStaffRecord(document)));
  // The same on a child's profile: filed under that child.
  const keepsChildRecord = user.role === 'admin' && !keepsRecord && (!!childFile || (!!document && isChildRecord(document)));
  const childOnFile = data.children.find(child => child.id === form.childId);

  const submit = async () => {
    setError('');
    const details: FileDetails = {
      name: form.name.trim() || file?.name || '',
      category: form.category,
      audience: audienceAllowed,
      ...(audienceAllowed === 'classroom' ? { classroomId: form.classroomId } : {}),
      ...(audienceAllowed === 'family' || (audienceAllowed === 'admins' && keepsChildRecord) ? { childId: form.childId } : {}),
      ...(audienceAllowed === 'person' || (audienceAllowed === 'admins' && keepsRecord) ? { staffId: form.staffId, ...(form.credential ? { credential: form.credential } : {}) } : {}),
      note: form.note?.trim() ?? '',
    };
    try {
      if (document) await update.mutateAsync({ documentId: document.id, ...details });
      else {
        if (!file) { setError('Choose a file to upload.'); return; }
        await upload.mutateAsync({ file, details: { ...details, note: details.note || undefined }, storage: data.fileStorage, token });
      }
      onClose();
    } catch (failure) { setError(errorText(failure, document ? 'Could not save the changes.' : 'Upload failed.')); }
  };

  return <Modal title={document ? 'File details' : 'Upload a file'} eyebrow={document ? document.name : 'Center files'} onClose={onClose}>
    <form className="stacked-form file-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {document ? null : <label>File<input type="file" aria-label="File to upload" required onChange={event => {
        const picked = event.target.files?.[0] ?? null;
        setFile(picked);
        if (picked && !form.name) setForm(current => ({ ...current, name: picked.name.slice(0, 120) }));
      }}/><small className="field-hint">Up to {formatBytes(storage.maxBytes)}.</small></label>}
      <label>Name<input required={!!document} maxLength={120} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Shown to everyone who can see the file"/></label>
      <div className="form-row">
        <label>Category<select value={form.category} onChange={event => setForm({ ...form, category: event.target.value as DocumentCategory })}>{categories.map(category => <option key={category} value={category}>{categoryLabel(category)}</option>)}</select></label>
        <label>Who can see it<select value={audienceAllowed} disabled={choices.length < 2} onChange={event => setForm({ ...form, audience: event.target.value as FileAudience })}>{choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
      </div>
      {audienceAllowed === 'classroom' ? <label>Classroom<select required value={form.classroomId ?? ''} onChange={event => setForm({ ...form, classroomId: event.target.value })}>{data.classrooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label> : null}
      {audienceAllowed === 'person' && !staffFile && staffChoices.length > 1 ? <label>Staff member<select required value={form.staffId ?? ''} onChange={event => setForm({ ...form, staffId: event.target.value, credential: '' })}>{staffChoices.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label> : null}
      {staffFile && audienceAllowed === 'admins' ? <small className="field-hint">Stays in {staffMember?.name.split(' ')[0] ?? 'their'}’s staff file, but only directors can open it.</small> : null}
      {(audienceAllowed === 'person' || (audienceAllowed === 'admins' && keepsRecord)) && credentialNames.length ? <label>For a credential (optional)<select value={form.credential ?? ''} onChange={event => setForm({ ...form, credential: event.target.value })}><option value="">Not for a credential</option>{credentialNames.map(name => <option key={name} value={name}>{name}</option>)}</select></label> : null}
      {keepsChildRecord && audienceAllowed === 'admins' ? <small className="field-hint">Stays on {childOnFile?.firstName ?? 'the child'}’s profile, but only directors can open it.</small> : null}
      {keepsChildRecord && audienceAllowed === 'family' ? <small className="field-hint">{childOnFile?.firstName ?? 'The child'}’s parents and teachers can open it too.</small> : null}
      {audienceAllowed === 'family' && !childFile ? <label>Family of<select required value={form.childId ?? ''} onChange={event => setForm({ ...form, childId: event.target.value })}>{data.children.map(child => <option key={child.id} value={child.id}>{child.firstName} {child.lastName}</option>)}</select></label> : null}
      <label>Note (optional)<input maxLength={300} value={form.note ?? ''} onChange={event => setForm({ ...form, note: event.target.value })} placeholder="Please sign and return by Friday"/></label>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button>
        <Button className="button-primary" disabled={busy || (!document && !file)}>{busy ? 'Saving…' : document ? 'Save changes' : <><Upload size={16}/> Upload</>}</Button>
      </div>
    </form>
  </Modal>;
}

// The center's shared files: upload, choose who can see each file, download,
// reshare and remove. Directors see every file; teachers see what is shared
// with staff, their classrooms and their families, plus their own uploads.
export function FileCabinet({ data, categories = DOCUMENT_CATEGORIES, defaultCategory = 'other', defaultAudience = 'staff', title = 'Center files', subtitle, headerExtra, className = '' }: {
  data: DashboardData; categories?: DocumentCategory[]; defaultCategory?: DocumentCategory; defaultAudience?: FileAudience; title?: string; subtitle?: string; headerExtra?: ReactNode; className?: string;
}) {
  const user = useSession(state => state.user)!;
  const token = useSession(state => state.token)!;
  const remove = useDeleteDocument();
  const [categoryFilter, setCategoryFilter] = useState<'all' | DocumentCategory>('all');
  const [editing, setEditing] = useState<CenterDocument | 'new' | null>(null);
  const [error, setError] = useState('');
  const scoped = data.documents.filter(document => categories.includes(document.category));
  const documents = scoped.filter(document => categoryFilter === 'all' || document.category === categoryFilter);

  const download = async (document: CenterDocument) => {
    setError('');
    try { await downloadCenterFile(document.id, document.name, token); } catch (failure) { setError(errorText(failure, 'Download failed.')); }
  };
  const destroy = async (document: CenterDocument) => {
    if (!window.confirm(`Remove “${document.name}” for everyone it is shared with?`)) return;
    setError('');
    try { await remove.mutateAsync({ documentId: document.id }); } catch (failure) { setError(errorText(failure, 'Could not remove the file.')); }
  };

  return <article className={`panel document-vault ${className}`}>
    <header>
      <div><h2><FolderOpen size={19} className="head-icon"/> {title}</h2>{subtitle ? <p>{subtitle}</p> : null}</div>
      <div className="vault-upload">
        {headerExtra}
        <Button className="button-primary" onClick={() => setEditing('new')}><Upload size={16}/> Upload file</Button>
      </div>
    </header>
    {error ? <p className="form-error">{error}</p> : null}
    {categories.length > 1 ? <div className="filter-chips">
      <button className={categoryFilter === 'all' ? 'active' : ''} onClick={() => setCategoryFilter('all')}>All ({scoped.length})</button>
      {categories.map(category => { const count = scoped.filter(document => document.category === category).length; return count ? <button key={category} className={categoryFilter === category ? 'active' : ''} onClick={() => setCategoryFilter(category)}>{categoryLabel(category)} ({count})</button> : null; })}
    </div> : null}
    <div className="table-scroll">
      <table className="data-table">
        <thead><tr><th>File</th><th>Category</th><th>Shared with</th><th>Size</th><th>Uploaded by</th><th>Date</th><th>Actions</th></tr></thead>
        <tbody>{documents.map(document => { const manage = canManage(user, document); return <tr key={document.id}>
          <td><span className="cell-person"><span className="doc-icon"><FileText size={16}/></span><span><b>{document.name}</b>{document.note ? <small className="file-note">{document.note}</small> : null}</span></span></td>
          <td>{categoryLabel(document.category)}</td>
          <td><span className={`audience-chip audience-${fileAudienceOf(document)}`}>{sharedWith(document, data)}</span></td>
          <td>{formatBytes(document.size)}</td>
          <td>{document.uploadedBy}</td>
          <td>{fmtDate(document.uploadedAt)}</td>
          <td><div className="row-actions">
            <Button className="button-soft button-compact" aria-label={`Download ${document.name}`} onClick={() => void download(document)}><Download size={14}/> Download</Button>
            {manage ? <Button className="button-ghost button-compact" aria-label={`Share ${document.name}`} onClick={() => setEditing(document)}><Share2 size={14}/></Button> : null}
            {manage ? <Button className="button-ghost button-compact" aria-label={`Delete ${document.name}`} disabled={remove.isPending} onClick={() => void destroy(document)}><Trash2 size={14}/></Button> : null}
          </div></td>
        </tr>; })}</tbody>
      </table>
      {!documents.length ? <p className="empty-note">No files here yet. Upload the first one.</p> : null}
    </div>
    <AnimatePresence>{editing ? <FileForm data={data} categories={categories} defaultCategory={defaultCategory} defaultAudience={defaultAudience} document={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)}/> : null}</AnimatePresence>
  </article>;
}

// A compact card of one category's files, with upload: curriculum resources
// on the Curriculum pages.
export function FileList({ data, category, title, eyebrow }: { data: DashboardData; category: DocumentCategory; title: string; eyebrow?: string }) {
  const user = useSession(state => state.user)!;
  const token = useSession(state => state.token)!;
  const remove = useDeleteDocument();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const documents = data.documents.filter(document => document.category === category);
  return <article className="panel documents-card">
    {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
    <header><h2>{title}</h2><Button className="button-teal button-compact" onClick={() => setEditing(true)}><Upload size={14}/> Upload</Button></header>
    {error ? <p className="form-error">{error}</p> : null}
    {documents.length ? documents.map(document => <div className="document-row" key={document.id}>
      <span className="doc-icon"><FileText/></span>
      <div><b>{document.name}</b><small>{formatBytes(document.size)} · {document.uploadedBy} · {sharedWith(document, data)}</small></div>
      <div className="row-actions">
        <Button className="button-soft button-compact" aria-label={`Download ${document.name}`} onClick={() => { setError(''); downloadCenterFile(document.id, document.name, token).catch(failure => setError(errorText(failure, 'Download failed.'))); }}><Download size={14}/></Button>
        {canManage(user, document) ? <Button className="button-ghost button-compact" aria-label={`Delete ${document.name}`} disabled={remove.isPending} onClick={() => { if (window.confirm(`Remove “${document.name}” for everyone it is shared with?`)) remove.mutate({ documentId: document.id }, { onError: failure => setError(errorText(failure, 'Could not remove the file.')) }); }}><Trash2 size={14}/></Button> : null}
      </div>
    </div>) : <p className="empty-note">No shared resources yet. Upload the first one.</p>}
    <AnimatePresence>{editing ? <FileForm data={data} categories={[category]} defaultCategory={category} defaultAudience="staff" onClose={() => setEditing(false)}/> : null}</AnimatePresence>
  </article>;
}

// Families: everything the center has shared with them, ready to download.
export function FamilyFiles({ data }: { data: DashboardData }) {
  const token = useSession(state => state.token)!;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const download = async (document: CenterDocument) => {
    setError('');
    setBusy(document.id);
    try { await downloadCenterFile(document.id, document.name, token); } catch (failure) { setError(errorText(failure, 'Download failed.')); } finally { setBusy(null); }
  };
  return <section className="parent-files">
    <div className="mobile-section-head"><div><p className="eyebrow">From your center</p><h1>Files</h1></div></div>
    {error ? <p className="form-error">{error}</p> : null}
    {data.documents.length ? <div className="family-file-list">{data.documents.map(document => <article className="family-file" key={document.id}>
      <span className="doc-icon"><FileText size={18}/></span>
      <div>
        <b>{document.name}</b>
        <small>{categoryLabel(document.category)} · {formatBytes(document.size)} · {fmtDate(document.uploadedAt)}</small>
        {document.note ? <p>{document.note}</p> : null}
      </div>
      <Button className="button-soft button-compact" aria-label={`Download ${document.name}`} disabled={busy === document.id} onClick={() => void download(document)}><Download size={15}/></Button>
    </article>)}</div> : <p className="empty-note">Nothing has been shared with your family yet. Forms, newsletters and handbooks from the center will show up here.</p>}
  </section>;
}
