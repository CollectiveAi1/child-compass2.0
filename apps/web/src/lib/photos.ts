import type { FileStorageInfo } from '@compass/shared';
import { ApiFailure, api } from './api';

// Moment photos. Before upload, the browser redraws the photo as a JPEG no
// wider or taller than MAX_EDGE. That keeps uploads quick on a phone, and it
// drops the camera's hidden details (EXIF), including where it was taken.

export const MAX_EDGE = 1600;
/** The largest photo the form takes before shrinking it. */
export const PICK_MAX_BYTES = 25 * 1024 * 1024;

export type MomentPhotoField = { photoTicket: string } | { photoDataUrl: string };

/** Fits width × height inside a max × max square, keeping the shape. */
export function fitWithin(width: number, height: number, max = MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be opened as a photo. Try a JPEG or PNG.')); };
    image.src = url;
  });
}

/** The photo, shrunk and re-saved as a JPEG with no camera details. */
export async function preparePhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Pick a photo (JPEG, PNG, HEIC or WebP).');
  if (file.size > PICK_MAX_BYTES) throw new Error('This photo is over 25 MB. Pick a smaller one.');
  const image = await loadImage(file);
  const size = fitWithin(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not prepare the photo.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(image, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('This browser could not prepare the photo.');
  return blob;
}

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error('The photo could not be read.'));
  reader.readAsDataURL(blob);
});

/**
 * Sends a prepared photo where the server keeps them: straight to private file
 * storage through a one-time link, or inline before file storage is set up.
 * Answers the field to send with the moment.
 */
export async function sendMomentPhoto(photo: Blob, storage: FileStorageInfo | undefined, token: string): Promise<MomentPhotoField> {
  if (!storage || storage.mode === 'inline') return { photoDataUrl: await blobToDataUrl(photo) };
  const { uploadUrl, ticket } = await api<{ uploadUrl: string; ticket: string }>('/activities/photos/uploads', { method: 'POST', body: JSON.stringify({ contentType: 'image/jpeg', size: photo.size }) }, token);
  const sent = await fetch(uploadUrl, { method: 'PUT', body: photo, headers: { 'Content-Type': 'image/jpeg' } });
  if (!sent.ok) throw new ApiFailure('The photo did not finish uploading. Please try again.', sent.status);
  return { photoTicket: ticket };
}
