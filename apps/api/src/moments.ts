import type { Express, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import type { Activity, ActivityPhoto, ActivityPhotoLink, ActivityRecord, User } from '@compass/shared';
import { MOMENT_PHOTO_TYPES } from '@compass/shared';
import { asyncRoute, uid } from './accounts';
import { allow, authenticate, ticketSecret, type AuthRequest } from './auth';
import type { FileStorage } from './files';
import { store } from './store';

// Real photos on moments. A director or teacher picks a photo in the Moment
// form; the browser shrinks it to a JPEG (which also drops the camera's
// location data) and either uploads it to the private file-storage bucket
// through a one-time link, or, before file storage is set up, sends it inline.
//
// The photo belongs to the moment, not to the center's Files. It reaches only
// the people who can see that moment: directors, the teachers of a tagged
// child's classroom, and the families of the tagged children. The dashboard
// and live updates never carry the photo itself; GET /api/activities/:id/photo
// hands back a five-minute link after checking who is asking.

/** Inline photos ride inside the activity request, so they stay well under Vercel's body limit. */
export const INLINE_PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;
export const BUCKET_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

const photoType = z.enum(MOMENT_PHOTO_TYPES);
const uploadSchema = z.object({ contentType: photoType, size: z.number().int().min(1) });
const extensionOf = (contentType: string) => contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';

interface PhotoTicket { kind: 'moment-photo'; centerId: string; userId: string; photoPath: string; contentType: string }

/** The moment as the dashboard and live updates carry it: no photo bytes, no storage path. */
export const activityMeta = ({ photoDataUrl: _dataUrl, photoPath: _path, ...meta }: ActivityRecord): Activity => meta;

/** Whether this person can see the moment (and so its photo): the same rule the dashboard uses. */
export function canSeeActivity(user: User, activity: Activity): boolean {
  if (activity.centerId !== user.centerId) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'parent') return activity.childIds.some(id => user.childIds.includes(id));
  const rooms = new Set(store().children.filter(child => activity.childIds.includes(child.id)).map(child => child.classroomId));
  return user.classroomIds.some(id => rooms.has(id)) || user.classroomIds.includes(activity.classroomId);
}

/** Checks that the bytes really are the image type they claim to be. */
function looksLike(contentType: string, bytes: Buffer): boolean {
  if (contentType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

export type PhotoResult = { photo: ActivityPhoto; photoDataUrl?: string; photoPath?: string } | { status: number; error: string; message: string };

/**
 * Turns what the Moment form sent (an upload ticket or an inline data URL)
 * into the photo kept on the activity, or an error to answer with.
 */
export async function receivePhoto(user: User, body: { photoTicket?: string; photoDataUrl?: string }, storage: FileStorage | undefined): Promise<PhotoResult | undefined> {
  if (body.photoTicket) {
    if (!storage) return { status: 409, error: 'storage_not_configured', message: 'File storage is not set up. Please reload the page and try again.' };
    let ticket: PhotoTicket;
    try { ticket = jwt.verify(body.photoTicket, ticketSecret()) as PhotoTicket; } catch { return { status: 400, error: 'invalid_request', message: 'This photo upload has expired. Please add the photo again.' }; }
    if (ticket.kind !== 'moment-photo' || ticket.centerId !== user.centerId || ticket.userId !== user.id) return { status: 403, error: 'forbidden', message: 'This photo upload belongs to someone else.' };
    if (store().activities.some(activity => activity.photoPath === ticket.photoPath)) return { status: 409, error: 'already_used', message: 'This photo is already on a moment. Please add it again.' };
    const stored = await storage.stat(ticket.photoPath);
    if (!stored) return { status: 409, error: 'not_uploaded', message: 'The photo has not finished uploading.' };
    const badType = stored.contentType && !(MOMENT_PHOTO_TYPES as readonly string[]).includes(stored.contentType);
    if (stored.size > BUCKET_PHOTO_MAX_BYTES || badType) {
      await storage.remove(ticket.photoPath).catch(() => undefined);
      return badType
        ? { status: 400, error: 'invalid_request', message: 'Moments take JPEG, PNG or WebP photos.' }
        : { status: 413, error: 'too_large', message: 'Photos up to 10 MB can be shared.' };
    }
    return { photo: { contentType: ticket.contentType, size: stored.size, storage: 'bucket' }, photoPath: ticket.photoPath };
  }
  if (body.photoDataUrl) {
    if (storage) return { status: 409, error: 'use_upload_link', message: 'Photos now upload through file storage. Reload the page and try again.' };
    const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.photoDataUrl);
    if (!match) return { status: 400, error: 'invalid_request', message: 'Moments take JPEG, PNG or WebP photos.' };
    const bytes = Buffer.from(match[2]!, 'base64');
    if (bytes.length > INLINE_PHOTO_MAX_BYTES) return { status: 413, error: 'too_large', message: 'This photo is too large. Please pick a smaller one.' };
    if (!looksLike(match[1]!, bytes)) return { status: 400, error: 'invalid_request', message: 'That file is not a photo.' };
    return { photo: { contentType: match[1]!, size: bytes.length, storage: 'inline' }, photoDataUrl: body.photoDataUrl };
  }
  return undefined;
}

export function registerMomentRoutes(app: Express, broadcast: (event: string, payload: unknown) => void, storage: FileStorage | undefined) {
  const find = (req: AuthRequest, res: Response) => {
    const activity = store().activities.find(item => item.id === req.params.activityId && item.centerId === req.user!.centerId);
    if (!activity || !canSeeActivity(req.user!, activity)) { res.status(404).json({ error: 'not_found', message: 'Moment not found.' }); return undefined; }
    return activity;
  };

  // Step 1 of a photo in file storage: a one-time upload link and a ticket
  // that POST /api/activities trades for the photo.
  app.post('/api/activities/photos/uploads', authenticate, allow('admin', 'teacher'), asyncRoute<AuthRequest>(async (req, res) => {
    if (!storage) return res.status(409).json({ error: 'storage_not_configured', message: 'File storage is not set up yet. Small photos can still be shared.' });
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', message: 'Moments take JPEG, PNG or WebP photos.' });
    if (parsed.data.size > Math.min(BUCKET_PHOTO_MAX_BYTES, storage.maxBytes)) return res.status(413).json({ error: 'too_large', message: 'Photos up to 10 MB can be shared.' });
    const user = req.user!;
    const photoPath = `${user.centerId}/moments/${uid('photo')}.${extensionOf(parsed.data.contentType)}`;
    const uploadUrl = await storage.createUpload(photoPath);
    const ticket: PhotoTicket = { kind: 'moment-photo', centerId: user.centerId, userId: user.id, photoPath, contentType: parsed.data.contentType };
    return res.status(201).json({ uploadUrl, ticket: jwt.sign(ticket, ticketSecret(), { expiresIn: '30m' }) });
  }));

  app.get('/api/activities/:activityId/photo', authenticate, asyncRoute<AuthRequest>(async (req, res) => {
    const activity = find(req, res);
    if (!activity) return;
    if (!activity.photo) return res.status(404).json({ error: 'not_found', message: 'This moment has no photo.' });
    let link: ActivityPhotoLink;
    if (activity.photoPath) {
      if (!storage) return res.status(503).json({ error: 'storage_unavailable', message: 'File storage is not set up, so this photo cannot be shown right now.' });
      link = { url: await storage.downloadUrl(activity.photoPath, `moment.${extensionOf(activity.photo.contentType)}`) };
    } else link = { url: activity.photoDataUrl ?? '' };
    res.set('Cache-Control', 'private, no-store');
    return res.json(link);
  }));

  // A director can take down any moment (the wrong child tagged, the wrong
  // photo); a teacher can take down the moments they shared.
  app.delete('/api/activities/:activityId', authenticate, allow('admin', 'teacher'), asyncRoute<AuthRequest>(async (req, res) => {
    const activity = find(req, res);
    if (!activity) return;
    if (req.user!.role !== 'admin' && activity.authorId !== req.user!.id) return res.status(403).json({ error: 'forbidden', message: 'Teachers can only remove moments they shared.' });
    if (activity.photoPath) {
      if (!storage) return res.status(503).json({ error: 'storage_unavailable', message: 'File storage is not set up, so this moment cannot be removed right now.' });
      await storage.remove(activity.photoPath);
    }
    const activities = store().activities;
    activities.splice(activities.indexOf(activity), 1);
    broadcast('activity:updated', { id: activity.id });
    return res.json(activityMeta(activity));
  }));
}
