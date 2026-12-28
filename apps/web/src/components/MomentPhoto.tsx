import { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, X } from 'lucide-react';
import type { Activity } from '@compass/shared';
import { useMomentPhoto } from '../hooks/useCompass';
import { resolveMedia } from '../assets/momentPhoto';
import { preparePhoto } from '../lib/photos';

/** Whether the moment has a picture to show: a real photo, or an older moment's sample photo. */
export const hasPicture = (activity: Activity) => !!activity.photo || !!activity.mediaUrl;

/**
 * A moment's photo. Real photos load through the API, which checks that this
 * person may see the moment and answers a short-lived link.
 */
export function MomentPhoto({ activity, alt, className }: { activity: Activity; alt: string; className?: string }) {
  const real = !!activity.photo;
  const photo = useMomentPhoto(activity.id, real);
  const src = real ? photo.data : resolveMedia(activity.mediaUrl);
  if (!src) return <span className={`moment-photo-loading ${className ?? ''}`} role="img" aria-label={photo.isError ? 'Photo could not load' : 'Loading photo'}><Camera size={20}/></span>;
  return <img className={className} src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer"/>;
}

/**
 * The photo part of the Moment form: pick a photo from the camera roll (or take
 * one on a phone), see it, swap or remove it. Hands back the shrunk JPEG.
 */
export function PhotoPicker({ photo, onChange }: { photo: Blob | null; onChange: (photo: Blob | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!photo) { setPreview(undefined); return; }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  const pick = async (file?: File) => {
    if (!file) return;
    setError(''); setBusy(true);
    try { onChange(await preparePhoto(file)); } catch (failure) { setError(failure instanceof Error ? failure.message : 'This photo could not be added.'); } finally { setBusy(false); }
  };
  return <div className="field-group photo-picker">
    <label>Photo <small>Only the families of the children you tag will see it.</small></label>
    <input ref={input} type="file" accept="image/*" hidden aria-label="Choose a photo" onChange={event => { void pick(event.target.files?.[0]); event.target.value = ''; }}/>
    {preview ? <div className="photo-preview">
      <img src={preview} alt="The photo you picked"/>
      <div><button type="button" className="link-button" onClick={() => input.current?.click()}>Change photo</button><button type="button" className="photo-remove" aria-label="Remove photo" onClick={() => onChange(null)}><X size={15}/></button></div>
    </div> : <button type="button" className="photo-drop" disabled={busy} onClick={() => input.current?.click()}><ImagePlus size={22}/><span><b>{busy ? 'Preparing photo…' : 'Add a photo'}</b><small>Take one or choose from your photos</small></span></button>}
    {error ? <p className="form-error" role="alert">{error}</p> : null}
  </div>;
}
