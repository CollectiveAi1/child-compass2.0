import { useEffect, useRef, useState } from 'react';
import type { Invoice, PaymentsInfo } from '@compass/shared';
import { formatMoney } from '@compass/shared';
import { usePayment } from '../hooks/useCompass';
import { attachCard, newIdempotencyKey, tokenizeCard, chargeDetails, type SquareCard } from '../lib/square';
import { useSession } from '../lib/session';
import { Button, Modal } from './ui';

/** Card payment for one invoice through Square. */
export function SquarePayModal({ invoice, payments, onClose }: { invoice: Invoice; payments: PaymentsInfo; onClose: () => void }) {
  const target = useRef<HTMLDivElement>(null);
  const card = useRef<SquareCard>();
  // One key per open form, so a retried request can't charge twice.
  const idempotencyKey = useRef(newIdempotencyKey());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const pay = usePayment();
  const user = useSession(state => state.user);

  useEffect(() => {
    let cancelled = false;
    if (!target.current) return;
    attachCard(payments, target.current).then(created => {
      if (cancelled) { void created.destroy(); return; }
      card.current = created;
      setReady(true);
    }).catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'The card form could not load.'); });
    return () => { cancelled = true; void card.current?.destroy(); card.current = undefined; };
  }, [payments]);

  async function submit() {
    if (!card.current) return;
    setError('');
    try {
      const sourceId = await tokenizeCard(card.current, chargeDetails(invoice.amount, payments.currency, user ?? undefined));
      await pay.mutateAsync({ invoiceId: invoice.id, sourceId, idempotencyKey: idempotencyKey.current });
      onClose();
    } catch (reason) {
      // A declined or failed charge can be retried with a fresh key.
      idempotencyKey.current = newIdempotencyKey();
      setError(reason instanceof Error ? reason.message : 'The payment did not go through.');
    }
  }

  return <Modal title={`Pay ${formatMoney(invoice.amount)}`} eyebrow={invoice.description} onClose={onClose}>
    <div className="square-pay">
      {payments.environment === 'sandbox' ? <p className="square-test-note">Test mode: use Square’s test card 4111 1111 1111 1111. No real money moves.</p> : null}
      <div ref={target} className="square-card-field" aria-busy={!ready}/>
      {!ready && !error ? <p className="square-muted">Loading the secure card form…</p> : null}
      {error ? <p className="square-error" role="alert">{error}</p> : null}
      <p className="square-muted">Your card is handled by Square; this app never sees the number.</p>
    </div>
    <div className="modal-actions"><Button className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" onClick={() => void submit()} disabled={!ready || pay.isPending}>{pay.isPending ? 'Paying…' : `Pay ${formatMoney(invoice.amount)}`}</Button></div>
  </Modal>;
}
