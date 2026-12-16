import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MailCheck, Send } from 'lucide-react';
import type { InviteResult } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { getAuthConfig } from '../../lib/api';
import { useInviteGuardian, useResendInvite } from '../../hooks/useCompass';

/** Real sign-in (and so invite emails) is set up on this server. */
export function useInvitesEnabled(): boolean {
  return useQuery({ queryKey: ['auth-config'], queryFn: getAuthConfig, staleTime: Infinity }).data?.password ?? false;
}

export const invitesFrom = (result: unknown): InviteResult[] => (result as { invites?: InviteResult[] } | undefined)?.invites ?? [];

/** One line per invite that went out or failed. Demo servers skip invites, and say nothing. */
export function InviteNotice({ invites }: { invites: InviteResult[] }) {
  const shown = invites.filter(invite => invite.status !== 'skipped');
  if (!shown.length) return null;
  return <>{shown.map(invite => invite.status === 'sent'
    ? <div key={invite.email} className="form-success" role="status">We emailed {invite.email} an invite to set a password and sign in.</div>
    : <div key={invite.email} className="form-error" role="alert">The invite to {invite.email} didn’t go out. {invite.message ?? ''} You can send it again later.</div>)}</>;
}

export function ResendInviteButton({ userId }: { userId: string }) {
  const resend = useResendInvite();
  const [note, setNote] = useState('');
  if (!useInvitesEnabled()) return null;
  return <span className="resend-invite">
    <Button type="button" className="button-ghost button-compact" disabled={resend.isPending} onClick={async () => {
      setNote('');
      try { await resend.mutateAsync({ userId }); setNote('Invite sent'); } catch (error) { setNote(error instanceof Error ? error.message : 'Could not send the invite.'); }
    }}><Send size={13}/> {resend.isPending ? 'Sending…' : 'Resend invite'}</Button>
    {note ? <small>{note}</small> : null}
  </span>;
}

export function InviteParentModal({ childId, childName, onClose }: { childId: string; childName: string; onClose: () => void }) {
  const invite = useInviteGuardian();
  const [form, setForm] = useState({ name: '', email: '' });
  const [result, setResult] = useState<InviteResult[] | null>(null);
  const [error, setError] = useState('');
  return <Modal title={`Give a parent a login for ${childName}`} eyebrow="Family access" onClose={onClose}>
    {result ? <>
      <InviteNotice invites={result}/>
      {!result.length ? <div className="form-success" role="status"><MailCheck size={14}/> That parent already has a login, and can now see {childName} too.</div> : null}
      <div className="modal-actions"><Button className="button-primary" onClick={onClose}>Done</Button></div>
    </> : <form className="stacked-form" onSubmit={async event => {
      event.preventDefault(); setError('');
      try { setResult(invitesFrom(await invite.mutateAsync({ childId, name: form.name.trim(), email: form.email.trim() }))); } catch (err) { setError(err instanceof Error ? err.message : 'Could not add this parent.'); }
    }}>
      <p className="muted">They’ll get an email to set a password, then see {childName}’s day, messages and invoices.</p>
      <div className="form-row">
        <label>Parent name<input required maxLength={80} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })}/></label>
        <label>Email<input type="email" required maxLength={120} value={form.email} onChange={event => setForm({ ...form, email: event.target.value })}/></label>
      </div>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <div className="modal-actions"><Button type="button" className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" disabled={invite.isPending}>{invite.isPending ? 'Sending…' : 'Send invite'}</Button></div>
    </form>}
  </Modal>;
}
