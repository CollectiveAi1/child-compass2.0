import type { Express, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import type { CenterDocument, CenterDocumentDownload, CenterDocumentFile, FileAudience, FileStorageInfo, User } from '@compass/shared';
import { DOCUMENT_CATEGORIES, FILE_AUDIENCES, fileAudienceOf } from '@compass/shared';
import { asyncRoute, uid } from './accounts';
import { allow, authenticate, ticketSecret, type AuthRequest } from './auth';
import { store } from './store';

// Center files: directors share files with staff, one classroom, one family or
// everyone; teachers share with directors, staff, their classrooms and their
// families; parents download what is shared with them.
//
// Small files can live inline with the center's records. Once file storage is
// configured (COMPASS_FILES_BUCKET), the browser uploads straight to a private
// Supabase Storage bucket through a one-time signed upload link, and downloads
// through a five-minute signed link, so large files never pass through the
// serverless function or the record store.

/** Inline files are base64 inside a JSON request, which must stay under Vercel's ~4.5 MB body limit. */
export const INLINE_MAX_BYTES = 3 * 1024 * 1024;
export const BUCKET_MAX_BYTES = 25 * 1024 * 1024;

export interface StoredObject { size: number; contentType?: string }

export interface FileStorage {
  maxBytes: number;
  /** A one-time link the browser PUTs the file to. */
  createUpload(path: string): Promise<string>;
  /** The object's size once uploaded, or undefined while it is missing. */
  stat(path: string): Promise<StoredObject | undefined>;
  /** A short-lived link that downloads the object under the given file name. */
  downloadUrl(path: string, fileName: string): Promise<string>;
  remove(path: string): Promise<void>;
  /** The files directly inside a folder, e.g. "training". */
  list?(folder: string): Promise<{ name: string; size: number }[]>;
}

export class StorageError extends Error {}

/** Answers a file storage failure with 502 and a plain message; everything else falls through. */
export function storageErrors(error: unknown, _req: unknown, res: Response, next: (error?: unknown) => void) {
  if (error instanceof StorageError) {
    console.error(error.message);
    return res.status(502).json({ error: 'storage_failed', message: 'File storage is not responding. Please try again in a moment.' });
  }
  next(error);
}

export function supabaseFileStorage(options: { url: string; serviceKey: string; bucket: string; maxBytes?: number }, fetchImpl: typeof fetch = fetch): FileStorage {
  const base = `${options.url.replace(/\/$/, '')}/storage/v1`;
  const bucket = encodeURIComponent(options.bucket);
  const objectPath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
  async function call(method: string, path: string, body?: unknown) {
    const key = options.serviceKey;
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        apikey: key,
        // New-style secret keys go in apikey alone; a legacy JWT service key also as a bearer.
        ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new StorageError(`File storage answered ${response.status}: ${String(data.message ?? data.error ?? '').slice(0, 200)}`);
    return data;
  }
  return {
    maxBytes: options.maxBytes ?? BUCKET_MAX_BYTES,
    async createUpload(path) {
      const data = await call('POST', `/object/upload/sign/${bucket}/${objectPath(path)}`);
      if (typeof data.url !== 'string') throw new StorageError('File storage gave no upload link.');
      return `${base}${data.url}`;
    },
    async stat(path) {
      const slash = path.lastIndexOf('/');
      const rows = await call('POST', `/object/list/${bucket}`, { prefix: path.slice(0, slash), search: path.slice(slash + 1), limit: 10 });
      const list = Array.isArray(rows) ? rows : Object.values(rows);
      const match = (list as Array<{ name?: string; metadata?: { size?: number; mimetype?: string } }>).find(item => item.name === path.slice(slash + 1));
      return match ? { size: Number(match.metadata?.size ?? 0), contentType: match.metadata?.mimetype } : undefined;
    },
    async downloadUrl(path, fileName) {
      const data = await call('POST', `/object/sign/${bucket}/${objectPath(path)}`, { expiresIn: 300 });
      const signed = typeof data.signedURL === 'string' ? data.signedURL : typeof data.signedUrl === 'string' ? data.signedUrl : undefined;
      if (!signed) throw new StorageError('File storage gave no download link.');
      return `${base}${signed}${signed.includes('?') ? '&' : '?'}download=${encodeURIComponent(fileName)}`;
    },
    async remove(path) {
      await call('DELETE', `/object/${bucket}`, { prefixes: [path] });
    },
    async list(folder) {
      const rows = await call('POST', `/object/list/${bucket}`, { prefix: folder, limit: 100, offset: 0, sortBy: { column: 'name', order: 'asc' } });
      const items = (Array.isArray(rows) ? rows : Object.values(rows)) as Array<{ id?: string | null; name?: string; metadata?: { size?: number } }>;
      // Folders come back with no id; Supabase keeps an empty placeholder file in new folders.
      return items
        .filter(item => item.id && item.name && !item.name.startsWith('.'))
        .map(item => ({ name: item.name!, size: Number(item.metadata?.size ?? 0) }));
    },
  };
}

/** File storage, when COMPASS_FILES_BUCKET, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are all set. */
export function createFileStorage(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): FileStorage | undefined {
  const bucket = env.COMPASS_FILES_BUCKET?.trim();
  if (!bucket) return undefined;
  const url = env.SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) throw new Error('COMPASS_FILES_BUCKET needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  return supabaseFileStorage({ url, serviceKey, bucket }, fetchImpl);
}

export const fileStorageInfo = (storage: FileStorage | undefined): FileStorageInfo => storage ? { mode: 'bucket', maxBytes: storage.maxBytes } : { mode: 'inline', maxBytes: INLINE_MAX_BYTES };

const childrenOf = (user: User) => store().children.filter(child => user.childIds.includes(child.id) || child.guardianIds.includes(user.id));

/** Whether this person may see and download the file. */
export function canSee(user: User, document: CenterDocument): boolean {
  if (document.centerId !== user.centerId) return false;
  if (user.role === 'admin') return true;
  if (document.uploadedById ? document.uploadedById === user.id : user.role !== 'parent' && document.uploadedBy === user.name) return true;
  const audience = fileAudienceOf(document);
  if (audience === 'admins') return false;
  if (audience === 'person') return user.role !== 'parent' && document.staffId === user.id;
  if (audience === 'everyone') return true;
  if (user.role === 'teacher') {
    if (audience === 'staff') return true;
    if (audience === 'classroom') return !!document.classroomId && user.classroomIds.includes(document.classroomId);
    const child = store().children.find(item => item.id === document.childId);
    return !!child && user.classroomIds.includes(child.classroomId);
  }
  if (audience === 'staff') return false;
  const children = childrenOf(user);
  if (audience === 'classroom') return children.some(child => child.classroomId === document.classroomId);
  return children.some(child => child.id === document.childId);
}

/** Whether this person may rename, reshare or remove the file. */
export const canManage = (user: User, document: CenterDocument) =>
  document.centerId === user.centerId && (user.role === 'admin' || (user.role === 'teacher' && (document.uploadedById ? document.uploadedById === user.id : document.uploadedBy === user.name)));

const sharingSchema = z.object({
  audience: z.enum(FILE_AUDIENCES as [FileAudience, ...FileAudience[]]).default('staff'),
  classroomId: z.string().max(80).optional(),
  childId: z.string().max(80).optional(),
  staffId: z.string().max(80).optional(),
  credential: z.string().trim().max(80).optional(),
  note: z.string().max(300).optional(),
});
const metaSchema = sharingSchema.extend({
  name: z.string().trim().min(1).max(120),
  category: z.enum(DOCUMENT_CATEGORIES as [CenterDocument['category'], ...CenterDocument['category'][]]),
  contentType: z.string().min(1).max(100),
  size: z.number().int().min(0),
});
const inlineSchema = metaSchema.extend({ dataUrl: z.string().startsWith('data:').max(4_200_000) });
const updateSchema = sharingSchema.partial().extend({
  name: z.string().trim().min(1).max(120).optional(),
  category: metaSchema.shape.category.optional(),
});
type Sharing = z.infer<typeof sharingSchema>;

/**
 * Checks that the person may share with this audience, and keeps only the
 * classroom or child the audience needs. Answers an error message if not.
 */
function checkSharing(user: User, sharing: Sharing): { value: Pick<CenterDocument, 'audience' | 'classroomId' | 'childId' | 'staffId' | 'credential'> } | { error: string } {
  const data = store();
  if (sharing.audience === 'person') {
    const member = data.users.find(item => item.id === sharing.staffId && item.centerId === user.centerId && item.role !== 'parent');
    if (!member) return { error: 'Pick the staff member this file belongs to.' };
    if (user.role === 'teacher' && member.id !== user.id) return { error: 'Teachers can add files to their own staff file only.' };
    return { value: { audience: 'person', staffId: member.id, ...(sharing.credential ? { credential: sharing.credential } : {}) } };
  }
  if (sharing.audience === 'classroom') {
    const room = data.classrooms.find(item => item.id === sharing.classroomId);
    if (!room) return { error: 'Pick the classroom to share with.' };
    if (user.role === 'teacher' && !user.classroomIds.includes(room.id)) return { error: 'Teachers can share with their own classrooms only.' };
    return { value: { audience: 'classroom', classroomId: room.id } };
  }
  if (sharing.audience === 'family') {
    const child = data.children.find(item => item.id === sharing.childId);
    if (!child) return { error: 'Pick the child whose family should get this file.' };
    if (user.role === 'teacher' && !user.classroomIds.includes(child.classroomId)) return { error: 'Teachers can share with families in their own classrooms only.' };
    return { value: { audience: 'family', childId: child.id } };
  }
  if (sharing.audience === 'everyone' && user.role !== 'admin') return { error: 'Only directors can share a file with every family.' };
  // A director can keep a file on a staff member's record but hide it from
  // them (a reference letter, a write-up): directors only, filed under staffId.
  if (sharing.audience === 'admins' && sharing.staffId && user.role === 'admin') {
    const member = data.users.find(item => item.id === sharing.staffId && item.centerId === user.centerId && item.role !== 'parent');
    if (!member) return { error: 'Pick the staff member this file belongs to.' };
    return { value: { audience: 'admins', staffId: member.id, ...(sharing.credential ? { credential: sharing.credential } : {}) } };
  }
  // The same for a child's own file (a birth certificate, custody papers):
  // directors only, filed under childId so it shows on that child's profile.
  if (sharing.audience === 'admins' && sharing.childId && user.role === 'admin') {
    const child = data.children.find(item => item.id === sharing.childId && item.centerId === user.centerId);
    if (!child) return { error: 'Pick the child this file belongs to.' };
    return { value: { audience: 'admins', childId: child.id } };
  }
  return { value: { audience: sharing.audience } };
}

/** The file as the dashboard and lists show it: no bytes, no storage path. */
export const fileMeta = ({ dataUrl: _dataUrl, objectPath: _objectPath, ...meta }: CenterDocumentFile): CenterDocument => meta;

const safeName = (name: string) => name.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[._]+/, '').slice(-100) || 'file';

interface Ticket extends Omit<CenterDocument, 'uploadedAt' | 'storage'> { objectPath: string }

export function registerFileRoutes(app: Express, broadcast: (event: string, payload: unknown) => void, storage: FileStorage | undefined) {
  const find = (req: AuthRequest, res: Response) => {
    const document = store().documents.find(item => item.id === req.params.documentId && item.centerId === req.user!.centerId);
    if (!document || !canSee(req.user!, document)) { res.status(404).json({ error: 'not_found', message: 'File not found.' }); return undefined; }
    return document;
  };
  const invalid = (res: Response, message: string) => res.status(400).json({ error: 'invalid_request', message });
  const tooLarge = (res: Response, max: number) => res.status(413).json({ error: 'too_large', message: `Files up to ${Math.round(max / 1024 / 1024)} MB can be uploaded.` });

  // Small files, sent inline as a data URL. Used until file storage is configured.
  app.post('/api/documents', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    if (storage) return res.status(409).json({ error: 'use_upload_link', message: 'Files now upload through file storage. Reload the page and try again.' });
    const parsed = inlineSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, 'Please check the file details.');
    const body = parsed.data;
    if (body.size > INLINE_MAX_BYTES) return tooLarge(res, INLINE_MAX_BYTES);
    const sharing = checkSharing(req.user!, body);
    if ('error' in sharing) return invalid(res, sharing.error);
    const user = req.user!;
    const document: CenterDocumentFile = {
      id: uid('document'), centerId: user.centerId, name: body.name, category: body.category, contentType: body.contentType, size: body.size,
      uploadedBy: user.name, uploadedById: user.id, uploadedAt: new Date().toISOString(), ...sharing.value,
      ...(body.note ? { note: body.note } : {}), storage: 'inline', dataUrl: body.dataUrl,
    };
    store().documents.unshift(document);
    broadcast('data:updated', { type: 'document', id: document.id });
    return res.status(201).json(fileMeta(document));
  });

  // Large files, step 1: check the details and hand back a one-time upload link
  // plus a signed ticket that carries them to step 2.
  app.post('/api/documents/uploads', authenticate, allow('admin', 'teacher'), asyncRoute<AuthRequest>(async (req, res) => {
    if (!storage) return res.status(409).json({ error: 'storage_not_configured', message: 'File storage is not set up yet. Small files can still be uploaded.' });
    const parsed = metaSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, 'Please check the file details.');
    const body = parsed.data;
    if (body.size > storage.maxBytes) return tooLarge(res, storage.maxBytes);
    const sharing = checkSharing(req.user!, body);
    if ('error' in sharing) return invalid(res, sharing.error);
    const user = req.user!;
    const id = uid('document');
    const objectPath = `${user.centerId}/${id}/${safeName(body.name)}`;
    const uploadUrl = await storage.createUpload(objectPath);
    const ticket: Ticket = {
      id, centerId: user.centerId, name: body.name, category: body.category, contentType: body.contentType, size: body.size,
      uploadedBy: user.name, uploadedById: user.id, ...sharing.value, ...(body.note ? { note: body.note } : {}), objectPath,
    };
    return res.status(201).json({ uploadUrl, ticket: jwt.sign(ticket, ticketSecret(), { expiresIn: '30m' }) });
  }));

  // Large files, step 2: once the browser has uploaded, save the file to the center.
  app.post('/api/documents/uploads/complete', authenticate, allow('admin', 'teacher'), asyncRoute<AuthRequest>(async (req, res) => {
    if (!storage) return res.status(409).json({ error: 'storage_not_configured', message: 'File storage is not set up.' });
    let ticket: Ticket;
    try {
      ticket = jwt.verify(String(req.body?.ticket ?? ''), ticketSecret()) as Ticket;
    } catch { return invalid(res, 'This upload has expired. Please upload the file again.'); }
    const user = req.user!;
    if (ticket.centerId !== user.centerId || ticket.uploadedById !== user.id) return res.status(403).json({ error: 'forbidden', message: 'This upload belongs to someone else.' });
    const existing = store().documents.find(item => item.id === ticket.id);
    if (existing) return res.json(fileMeta(existing));
    const stored = await storage.stat(ticket.objectPath);
    if (!stored) return res.status(409).json({ error: 'not_uploaded', message: 'The file has not finished uploading.' });
    if (stored.size > storage.maxBytes) {
      await storage.remove(ticket.objectPath).catch(() => undefined);
      return tooLarge(res, storage.maxBytes);
    }
    const { iat: _iat, exp: _exp, ...fields } = ticket as Ticket & { iat?: number; exp?: number };
    const document: CenterDocumentFile = { ...fields, size: stored.size, uploadedAt: new Date().toISOString(), storage: 'bucket' };
    store().documents.unshift(document);
    broadcast('data:updated', { type: 'document', id: document.id });
    return res.status(201).json(fileMeta(document));
  }));

  app.get('/api/documents/:documentId', authenticate, asyncRoute<AuthRequest>(async (req, res) => {
    const document = find(req, res);
    if (!document) return;
    const download: CenterDocumentDownload = fileMeta(document);
    if (document.objectPath) {
      if (!storage) return res.status(503).json({ error: 'storage_unavailable', message: 'File storage is not set up, so this file cannot be downloaded right now.' });
      download.url = await storage.downloadUrl(document.objectPath, document.name);
    } else download.dataUrl = document.dataUrl;
    return res.json(download);
  }));

  app.patch('/api/documents/:documentId', authenticate, allow('admin', 'teacher'), (req: AuthRequest, res) => {
    const document = find(req, res);
    if (!document) return;
    if (!canManage(req.user!, document)) return res.status(403).json({ error: 'forbidden', message: 'Only a director or the person who uploaded this file can change it.' });
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, 'Please check the file details.');
    const body = parsed.data;
    if (body.audience) {
      const sharing = checkSharing(req.user!, { audience: body.audience, classroomId: body.classroomId, childId: body.childId, staffId: body.staffId, credential: body.credential });
      if ('error' in sharing) return invalid(res, sharing.error);
      delete document.classroomId;
      delete document.childId;
      delete document.staffId;
      delete document.credential;
      Object.assign(document, sharing.value);
    }
    if (body.name) document.name = body.name;
    if (body.category) document.category = body.category;
    if (body.note !== undefined) { if (body.note) document.note = body.note; else delete document.note; }
    broadcast('data:updated', { type: 'document', id: document.id });
    return res.json(fileMeta(document));
  });

  app.delete('/api/documents/:documentId', authenticate, allow('admin', 'teacher'), asyncRoute<AuthRequest>(async (req, res) => {
    const document = find(req, res);
    if (!document) return;
    if (!canManage(req.user!, document)) return res.status(403).json({ error: 'forbidden', message: 'Teachers can only remove files they uploaded.' });
    if (document.objectPath) {
      if (!storage) return res.status(503).json({ error: 'storage_unavailable', message: 'File storage is not set up, so this file cannot be removed right now.' });
      await storage.remove(document.objectPath);
    }
    const documents = store().documents;
    documents.splice(documents.indexOf(document), 1);
    broadcast('data:updated', { type: 'document', id: document.id });
    return res.json(fileMeta(document));
  }));
}
