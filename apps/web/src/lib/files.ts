import type { CenterDocument, CenterDocumentDownload, DashboardData, DocumentCategory, FileAudience, FileStorageInfo, FileUploadTicket, Role } from '@compass/shared';
import { fileAudienceOf } from '@compass/shared';
import { ApiFailure, api } from './api';
import { formatBytes, readFileAsDataUrl, triggerDownload } from './reports';

/** Before the server reports its file storage, files are kept inline up to 3 MB. */
export const INLINE_STORAGE: FileStorageInfo = { mode: 'inline', maxBytes: 3 * 1024 * 1024 };

export interface FileSharing { audience: FileAudience; classroomId?: string; childId?: string; staffId?: string; credential?: string; note?: string }
export interface FileDetails extends FileSharing { name: string; category: DocumentCategory }

export const categoryLabel = (category: string) => category === 'personnel' ? 'Staff records' : category[0]!.toUpperCase() + category.slice(1);

/** Who can choose each audience, in the order the picker shows them. */
export function audienceChoices(role: Role): { value: FileAudience; label: string }[] {
  if (role === 'admin') return [
    { value: 'staff', label: 'All staff' },
    { value: 'admins', label: 'Directors only' },
    { value: 'classroom', label: 'One classroom (teachers and families)' },
    { value: 'family', label: 'One family' },
    { value: 'person', label: 'One staff member (their own staff file)' },
    { value: 'everyone', label: 'Everyone at the center' },
  ];
  if (role === 'teacher') return [
    { value: 'staff', label: 'All staff' },
    { value: 'admins', label: 'Directors only' },
    { value: 'classroom', label: 'My classroom (teachers and families)' },
    { value: 'family', label: 'One family in my classroom' },
    { value: 'person', label: 'My own staff file (me and directors)' },
  ];
  return [];
}

/** Whose staff record a file is kept on, if any: their own file, or directors only. */
export const isStaffRecord = (document: Pick<CenterDocument, 'audience' | 'staffId'>) =>
  !!document.staffId && (document.audience === 'person' || document.audience === 'admins');

/** Whether a file is kept on one child's profile: shared with their family, or directors only. */
export const isChildRecord = (document: Pick<CenterDocument, 'audience' | 'childId'>) =>
  !!document.childId && (document.audience === 'family' || document.audience === 'admins');

/** The choices on a file kept on a child's profile. */
export const childFileChoices = (): { value: FileAudience; label: string }[] => [
  { value: 'admins', label: 'Directors only' },
  { value: 'family', label: 'Their family and teachers' },
];

/** The choices on a file kept in one staff member's record. Teachers can only add to their own file. */
export function staffFileChoices(role: Role): { value: FileAudience; label: string }[] {
  const own = { value: 'person' as const, label: role === 'admin' ? 'Them and directors' : 'Me and directors' };
  return role === 'admin' ? [own, { value: 'admins', label: 'Directors only (hidden from them)' }] : [own];
}

/** A short "shared with" line for a file. */
export function sharedWith(document: CenterDocument, data: Pick<DashboardData, 'classrooms' | 'children'> & { staff?: DashboardData['staff'] }): string {
  const audience = fileAudienceOf(document);
  if (audience === 'admins') {
    const member = document.staffId ? data.staff?.find(item => item.id === document.staffId) : undefined;
    if (member) return `Directors only (${member.name}’s staff file)`;
    const child = document.childId ? data.children.find(item => item.id === document.childId) : undefined;
    return child ? `Directors only (${child.firstName} ${child.lastName}’s file)` : 'Directors only';
  }
  if (audience === 'person') {
    const member = data.staff?.find(item => item.id === document.staffId);
    return member ? `${member.name}’s staff file` : 'One staff member';
  }
  if (audience === 'staff') return 'All staff';
  if (audience === 'everyone') return 'Everyone';
  if (audience === 'classroom') {
    const room = data.classrooms.find(item => item.id === document.classroomId);
    return room ? `${room.name} classroom` : 'One classroom';
  }
  const child = data.children.find(item => item.id === document.childId);
  return child ? `${child.firstName} ${child.lastName}’s family` : 'One family';
}

/**
 * Uploads a file to the center. With file storage on, the browser sends the
 * bytes straight to the private bucket through a one-time link; otherwise they
 * travel inline with the request.
 */
export async function uploadCenterFile(file: File, details: FileDetails, storage: FileStorageInfo | undefined, token: string): Promise<CenterDocument> {
  const info = storage ?? INLINE_STORAGE;
  if (file.size > info.maxBytes) throw new Error(`Files up to ${formatBytes(info.maxBytes)} can be uploaded. This one is ${formatBytes(file.size)}.`);
  const meta = { ...details, note: details.note?.trim() || undefined, contentType: file.type || 'application/octet-stream', size: file.size };
  if (info.mode === 'inline') {
    const dataUrl = await readFileAsDataUrl(file);
    return api<CenterDocument>('/documents', { method: 'POST', body: JSON.stringify({ ...meta, dataUrl }) }, token);
  }
  const { uploadUrl, ticket } = await api<FileUploadTicket>('/documents/uploads', { method: 'POST', body: JSON.stringify(meta) }, token);
  const sent = await fetch(uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': meta.contentType } });
  if (!sent.ok) throw new ApiFailure('The file did not finish uploading. Please try again.', sent.status);
  return api<CenterDocument>('/documents/uploads/complete', { method: 'POST', body: JSON.stringify({ ticket }) }, token);
}

export async function downloadCenterFile(documentId: string, name: string, token: string) {
  const file = await api<CenterDocumentDownload>(`/documents/${documentId}`, {}, token);
  const href = file.url ?? file.dataUrl;
  if (!href) throw new Error('This file has no content to download.');
  triggerDownload(href, name);
}
