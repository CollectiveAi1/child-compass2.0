import { useState, type KeyboardEvent } from 'react';
import { Mail } from 'lucide-react';
import type { EmailChangeResult } from '@compass/shared';
import { Button } from '../../components/ui';

// A locked sign-in email with a way for a director to correct it. The person
// keeps the same account: the server moves it to the new address, or (if they
// never set a password) sends the invite to the new address instead.
//
// It lives inside the family and staff forms, so it is not a <form> itself:
// Enter in its box saves the email without submitting the form around it.

const looksLikeEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** What happened, in a line the director can pass on. */
export function emailChangeNote(first: string, result: EmailChangeResult): { tone: 'success' | 'error'; text: string } {
  const failed = result.invites.find(invite => invite.status === 'failed');
  if (failed) return { tone: 'error', text: `The email is now ${result.email}, but the invite to it didn’t go out. ${failed.message ?? ''} You can send it again later.` };
  if (result.account === 'moved') return { tone: 'success', text: `Saved. ${first} now signs in with ${result.email} and the same password as before. Nothing else on the account changes.` };
  if (result.invites.some(invite => invite.status === 'sent')) return { tone: 'success', text: `Saved. We emailed ${result.email} a fresh invite to set a password, on ${first}’s same account.` };
  return { tone: 'success', text: `Saved. The email is now ${result.email}.` };
}

export function LockedEmailField({ first, email, what, onChange, onChanged }: {
  /** The person's first name, for the hint. */
  first: string;
  email: string;
  /** What the email signs in to, e.g. "the parent app". */
  what: string;
  onChange: (email: string) => Promise<EmailChangeResult>;
  onChanged?: (result: EmailChangeResult) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const save = async () => {
    setError('');
    const next = value.trim();
    if (!looksLikeEmail(next)) { setError('Enter a full email address, like name@example.com.'); return; }
    if (next.toLowerCase() === email.trim().toLowerCase()) { setError('That is already the email on file.'); return; }
    setBusy(true);
    try {
      const result = await onChange(next);
      setNote(emailChangeNote(first, result));
      setEditing(false); setValue('');
      onChanged?.(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not change the email.');
    } finally { setBusy(false); }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') { event.preventDefault(); void save(); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditing(false); setError(''); }
  };
  return <div className="locked-email">
    {editing ? <div className="locked-email-edit">
      <label>New email for {first}
        <input type="email" autoFocus inputMode="email" autoComplete="off" maxLength={120} value={value} placeholder={email} onChange={event => setValue(event.target.value)} onKeyDown={onKeyDown}/>
      </label>
      <small className="field-hint">{first} keeps the same account. If they already set a password, they use it with the new email. If they haven’t, the new email gets the invite.</small>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <div className="locked-email-actions">
        <Button type="button" className="button-ghost button-compact" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>Cancel</Button>
        <Button type="button" className="button-teal button-compact" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save new email'}</Button>
      </div>
    </div> : <div className="locked-email-row">
      <small className="field-hint">This email is how {first} signs in to {what}.</small>
      <Button type="button" className="button-soft button-compact" onClick={() => { setEditing(true); setNote(null); }}><Mail size={13}/> Change email</Button>
    </div>}
    {note ? <div className={note.tone === 'success' ? 'form-success' : 'form-error'} role={note.tone === 'success' ? 'status' : 'alert'}>{note.text}</div> : null}
  </div>;
}
