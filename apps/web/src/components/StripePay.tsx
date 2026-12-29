import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Invoice, StripePaymentsInfo } from '@compass/shared';
import { formatMoney } from '@compass/shared';
import { confirmStripePayment, startStripePayment, stripeFor, type StripeElements, type StripeInstance, type StripePaymentElement } from '../lib/stripe';
import { newIdempotencyKey } from '../lib/square';
import { useSession } from '../lib/session';
import { Button, Modal } from './ui';

/** Card payment for one invoice through the center's own Stripe account. */
export function StripePayModal({ invoice, payments, onClose }: { invoice: Invoice; payments: StripePaymentsInfo; onClose: () => void }) {
  const target = useRef<HTMLDivElement>(null);
  const stripe = useRef<{ stripe: StripeInstance; elements: StripeElements; element: StripePaymentElement; intentId: string }>();
  const [ready, setReady] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const token = useSession(state => state.token)!;
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ['dashboard'] });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const answer = await startStripePayment(invoice.id, newIdempotencyKey(), token);
      if (cancelled) return;
      if (answer.paid) { await refresh(); onClose(); return; }
      const instance = await stripeFor(answer.payments);
      if (cancelled || !target.current) return;
      const elements = instance.elements({ clientSecret: answer.clientSecret, appearance: { theme: 'stripe' } });
      const element = elements.create('payment', { layout: 'tabs' });
      element.on('ready', () => { if (!cancelled) setReady(true); });
      element.mount(target.current);
      stripe.current = { stripe: instance, elements, element, intentId: answer.paymentIntentId };
    })().catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'The card form could not load.'); });
    return () => { cancelled = true; stripe.current?.element.destroy(); stripe.current = undefined; };
    // One payment per opened form.
  }, [invoice.id]);

  async function submit() {
    const current = stripe.current;
    if (!current) return;
    setError('');
    setPaying(true);
    try {
      const result = await current.stripe.confirmPayment({ elements: current.elements, redirect: 'if_required', confirmParams: { return_url: window.location.href } });
      if (result.error) { setError(result.error.message ?? 'The payment did not go through.'); return; }
      const answer = await confirmStripePayment(invoice.id, result.paymentIntent?.id ?? current.intentId, token);
      await refresh();
      if (answer.status === 'processing') { setNote(answer.message ?? 'Your bank is still processing this payment.'); return; }
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The payment did not go through.');
    } finally {
      setPaying(false);
    }
  }

  return <Modal title={`Pay ${formatMoney(invoice.amount)}`} eyebrow={invoice.description} onClose={onClose}>
    <div className="square-pay stripe-pay">
      {payments.mode === 'test' ? <p className="square-test-note">Test mode: use Stripe’s test card 4242 4242 4242 4242 with any future date and any security code. No real money moves.</p> : null}
      <div ref={target} className="stripe-card-field" aria-busy={!ready}/>
      {!ready && !error ? <p className="square-muted">Loading the secure card form…</p> : null}
      {error ? <p className="square-error" role="alert">{error}</p> : null}
      {note ? <p className="square-muted" role="status">{note}</p> : null}
      <p className="square-muted">Your card is handled by Stripe; this app never sees the number.</p>
    </div>
    <div className="modal-actions"><Button className="button-ghost" onClick={onClose}>{note ? 'Close' : 'Cancel'}</Button>{note ? null : <Button className="button-primary" onClick={() => void submit()} disabled={!ready || paying}>{paying ? 'Paying…' : `Pay ${formatMoney(invoice.amount)}`}</Button>}</div>
  </Modal>;
}
