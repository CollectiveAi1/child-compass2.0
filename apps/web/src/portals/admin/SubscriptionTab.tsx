import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, ExternalLink, RefreshCw } from 'lucide-react';
import type { PaymentsInfo, PlanId, PlanOffer, SubscriptionView } from '@compass/shared';
import { PAST_DUE_GRACE_DAYS, PLANS, formatMoney } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { useCancelSubscription, useChangePlan, useRefreshSubscription, useResumeSubscription, useSubscription, useSubscriptionCard, useSubscriptionCheckout } from '../../hooks/useCompass';
import { attachCard, newIdempotencyKey, storeDetails, tokenizeCard, type SquareCard } from '../../lib/square';
import { useSession } from '../../lib/session';
import { SectionHead } from './common';

const longDate = (iso?: string) => iso ? new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '';
const failure = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

const STATUS: Record<string, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'pill-good' },
  past_due: { label: 'Payment due', tone: 'pill-warn' },
  paused: { label: 'Paused', tone: 'pill-bad' },
  canceled: { label: 'Ended', tone: 'pill-bad' },
  pending: { label: 'Starting soon', tone: 'pill-info' },
};

/** The director's plan, the monthly charge and every change Square allows. */
export function SubscriptionTab() {
  const query = useSubscription();
  const view = query.data;
  if (!view) return <>
    <SectionHead title="Subscription" subtitle="Your Child Care Compass plan and monthly billing."/>
    <section className="panel subscription-panel">{query.isError ? <p className="square-error" role="alert">{failure(query.error)}</p> : <p className="square-muted">Loading your plan…</p>}</section>
  </>;
  return <>
    <SectionHead title="Subscription" subtitle="Your Child Care Compass plan and monthly billing, handled by Square."/>
    {view.subscription && view.subscription.status !== 'canceled' ? <CurrentPlan view={view} payments={view.cardForm}/> : <ChoosePlan view={view}/>}
  </>;
}

function CurrentPlan({ view, payments }: { view: SubscriptionView; payments?: PaymentsInfo }) {
  const sub = view.subscription!;
  const plan = PLANS[sub.plan];
  const refresh = useRefreshSubscription();
  const changePlan = useChangePlan();
  const cancel = useCancelSubscription();
  const resume = useResumeSubscription();
  const [confirming, setConfirming] = useState<'cancel' | PlanId | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [error, setError] = useState('');
  const status = STATUS[sub.status] ?? STATUS.active!;
  const limit = view.limit ?? plan.childLimit;
  const used = Math.min(100, Math.round((view.enrolled / Math.max(1, limit)) * 100));
  const other: PlanId = sub.plan === 'essentials' ? 'professional' : 'essentials';
  const busy = refresh.isPending || changePlan.isPending || cancel.isPending || resume.isPending;
  const run = async (action: () => Promise<unknown>) => { setError(''); try { await action(); setConfirming(null); } catch (reason) { setError(failure(reason)); } };
  const lockDate = sub.pastDueSince ? new Date(new Date(`${sub.pastDueSince}T12:00:00`).getTime() + PAST_DUE_GRACE_DAYS * 86_400_000).toISOString().slice(0, 10) : undefined;

  return <div className="subscription-grid">
    <section className="panel subscription-panel">
      <header>
        <div><p className="eyebrow">Your plan</p><h2>{plan.name} · {formatMoney(plan.monthlyPrice)}/month</h2></div>
        <span className={`pill ${status.tone}`}>{status.label}</span>
      </header>

      {sub.setupIssue ? <p className="subscription-alert" role="alert"><AlertTriangle size={16}/> {sub.setupIssue}</p> : null}
      {sub.status === 'past_due' ? <div className="subscription-alert" role="alert">
        <AlertTriangle size={16}/>
        <div>
          <strong>Square couldn’t collect this month’s payment.</strong>
          <p>{view.lock ? 'Your center is read-only until it’s paid.' : `Your center keeps working until ${longDate(lockDate)}. After that it becomes read-only until it’s paid.`} Pay the open invoice or save a new card; Square retries the charge on the new card.</p>
          <div className="subscription-actions">
            {sub.openInvoiceUrl ? <a className="button button-primary button-compact" href={sub.openInvoiceUrl} target="_blank" rel="noreferrer">Pay the open invoice <ExternalLink size={14}/></a> : null}
            <Button className="button-ghost button-compact" onClick={() => void run(() => refresh.mutateAsync())} disabled={busy}><RefreshCw size={14}/> I’ve paid, check again</Button>
          </div>
        </div>
      </div> : null}
      {sub.status === 'paused' ? <p className="subscription-alert" role="alert"><AlertTriangle size={16}/> This subscription is paused in Square, so your center is read-only. Contact support to restart it.</p> : null}

      <dl className="subscription-facts">
        <div><dt>Enrolled children</dt><dd>{view.enrolled} of {limit}</dd></div>
        <div><dt>{sub.cancelsOn ? 'Service ends' : 'Next charge'}</dt><dd>{sub.cancelsOn ? longDate(sub.cancelsOn) : sub.paidThrough ? `After ${longDate(sub.paidThrough)}` : 'Set by Square'}</dd></div>
        <div><dt>Card on file</dt><dd>{sub.card ?? 'Kept by Square'}</dd></div>
      </dl>
      <div className="subscription-usage" role="meter" aria-label="Enrolled children against the plan limit" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={view.enrolled}><span style={{ width: `${used}%` }} className={used >= 90 ? 'near-limit' : ''}/></div>
      {used >= 90 && sub.plan === 'essentials' ? <p className="square-muted">You’re close to the Essentials limit of {PLANS.essentials.childLimit} children. Professional covers up to {PLANS.professional.childLimit}.</p> : null}

      {sub.pendingPlan ? <p className="subscription-note"><CheckCircle2 size={16}/> Moving to {PLANS[sub.pendingPlan].name} on {longDate(sub.pendingPlanOn ?? sub.paidThrough)}.{PLANS[sub.pendingPlan].childLimit > plan.childLimit ? ` Its ${PLANS[sub.pendingPlan].childLimit}-child limit already applies.` : ''}</p> : null}
      {sub.cancelsOn ? <p className="subscription-note"><AlertTriangle size={16}/> Canceled. Everything keeps working until {longDate(sub.cancelsOn)}, then your center becomes read-only.</p> : null}

      {error ? <p className="square-error" role="alert">{error}</p> : null}
      <div className="subscription-actions">
        {sub.cancelsOn
          ? <Button className="button-primary" onClick={() => void run(() => resume.mutateAsync())} disabled={busy}>Keep my subscription</Button>
          : <>
            {sub.pendingPlan
              ? <Button className="button-ghost" onClick={() => void run(() => changePlan.mutateAsync({ plan: sub.plan }))} disabled={busy}>Stay on {plan.name}</Button>
              : <Button className={other === 'professional' ? 'button-primary' : 'button-ghost'} onClick={() => setConfirming(other)} disabled={busy}>{other === 'professional' ? 'Upgrade to Professional' : 'Switch to Essentials'}</Button>}
            {payments ? <Button className="button-ghost" onClick={() => setCardOpen(true)} disabled={busy}><CreditCard size={15}/> Update card</Button> : null}
            <Button className="button-ghost subscription-cancel" onClick={() => setConfirming('cancel')} disabled={busy}>Cancel subscription</Button>
          </>}
      </div>
    </section>

    <PlanList offers={view.plans} current={sub.plan}/>

    {confirming === 'cancel' ? <Modal title="Cancel your subscription?" onClose={() => setConfirming(null)}>
      <p>You won’t be charged again. Everything keeps working until {longDate(sub.paidThrough) || 'the end of the month you paid for'}, then your center becomes read-only for staff and families. You can keep the subscription any time before then.</p>
      {error ? <p className="square-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button className="button-ghost" onClick={() => setConfirming(null)}>Keep it</Button><Button className="button-primary button-danger" onClick={() => void run(() => cancel.mutateAsync())} disabled={busy}>{cancel.isPending ? 'Canceling…' : 'Cancel subscription'}</Button></div>
    </Modal> : null}
    {confirming === 'professional' || confirming === 'essentials' ? <Modal title={`Switch to ${PLANS[confirming].name}?`} onClose={() => setConfirming(null)}>
      <p>{confirming === 'professional'
        ? `Square starts charging ${formatMoney(PLANS.professional.monthlyPrice)} a month from your next billing date${sub.paidThrough ? ` after ${longDate(sub.paidThrough)}` : ''}. The ${PLANS.professional.childLimit}-child limit, advanced reports, training resources and priority support start now.`
        : `Square starts charging ${formatMoney(PLANS.essentials.monthlyPrice)} a month from your next billing date${sub.paidThrough ? ` after ${longDate(sub.paidThrough)}` : ''}, when the limit drops to ${PLANS.essentials.childLimit} children and advanced reports, training resources and priority support end.`}</p>
      {error ? <p className="square-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><Button className="button-ghost" onClick={() => setConfirming(null)}>Not now</Button><Button className="button-primary" onClick={() => void run(() => changePlan.mutateAsync({ plan: confirming }))} disabled={busy}>{changePlan.isPending ? 'Saving…' : `Switch to ${PLANS[confirming].name}`}</Button></div>
    </Modal> : null}
    {cardOpen && payments ? <SubscriptionCardModal payments={payments} onClose={() => setCardOpen(false)}/> : null}
  </div>;
}

function ChoosePlan({ view }: { view: SubscriptionView }) {
  const checkout = useSubscriptionCheckout();
  const [error, setError] = useState('');
  const ended = view.subscription?.status === 'canceled';
  const start = async (plan: PlanId) => {
    setError('');
    try { window.location.assign((await checkout.mutateAsync(plan)).url); } catch (reason) { setError(failure(reason)); }
  };
  return <section className="panel subscription-panel">
    <header><div><p className="eyebrow">{ended ? 'Subscription ended' : 'Choose a plan'}</p><h2>{ended ? 'Restart Child Care Compass' : 'Pick the plan for your center'}</h2><p>{view.available ? 'You’ll pay on Square’s secure checkout, then come back here. Your center’s records stay as they are.' : 'Subscriptions aren’t switched on yet. Please check back soon.'}</p></div></header>
    {error ? <p className="square-error" role="alert">{error}</p> : null}
    <div className="plan-cards">{view.plans.map(offer => <PlanCard key={offer.id} offer={offer} enrolled={view.enrolled} action={view.available ? <Button className={offer.id === 'professional' ? 'button-primary' : 'button-ghost'} onClick={() => void start(offer.id)} disabled={checkout.isPending || view.enrolled > offer.childLimit}>{checkout.isPending && checkout.variables === offer.id ? 'Opening Square…' : `Choose ${offer.name}`}</Button> : null}/>)}</div>
  </section>;
}

function PlanList({ offers, current }: { offers: PlanOffer[]; current: PlanId }) {
  return <section className="panel subscription-panel"><header><div><p className="eyebrow">Plans</p><h2>What each plan includes</h2></div></header>
    <div className="plan-cards">{offers.map(offer => <PlanCard key={offer.id} offer={offer} current={offer.id === current}/>)}</div>
  </section>;
}

function PlanCard({ offer, current, enrolled, action }: { offer: PlanOffer; current?: boolean; enrolled?: number; action?: ReactNode }) {
  return <article className={`plan-card ${current ? 'current' : ''}`}>
    <h3>{offer.name}{current ? <span className="pill pill-info">Your plan</span> : null}</h3>
    <p className="plan-price">{formatMoney(offer.monthlyPrice)}<small>/month</small></p>
    <ul>{offer.features.map(feature => <li key={feature}><CheckCircle2 size={14}/> {feature}</li>)}</ul>
    {enrolled !== undefined && enrolled > offer.childLimit ? <p className="square-muted">You have {enrolled} children enrolled, more than this plan covers.</p> : null}
    {action}
  </article>;
}

/** A new card for the monthly charge, in Square's own card form. */
function SubscriptionCardModal({ payments, onClose }: { payments: PaymentsInfo; onClose: () => void }) {
  const target = useRef<HTMLDivElement>(null);
  const card = useRef<SquareCard>();
  const idempotencyKey = useRef(newIdempotencyKey());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const save = useSubscriptionCard();
  const user = useSession(state => state.user);

  useEffect(() => {
    let cancelled = false;
    if (!target.current) return;
    attachCard(payments, target.current).then(created => {
      if (cancelled) { void created.destroy(); return; }
      card.current = created;
      setReady(true);
    }).catch((reason: unknown) => { if (!cancelled) setError(failure(reason)); });
    return () => { cancelled = true; void card.current?.destroy(); card.current = undefined; };
  }, [payments]);

  async function submit() {
    if (!card.current) return;
    setError('');
    try {
      const sourceId = await tokenizeCard(card.current, storeDetails(user ?? undefined));
      await save.mutateAsync({ sourceId, idempotencyKey: idempotencyKey.current });
      onClose();
    } catch (reason) {
      idempotencyKey.current = newIdempotencyKey();
      setError(failure(reason));
    }
  }

  return <Modal title="Update your card" eyebrow="Monthly subscription" onClose={onClose}>
    <div className="square-pay">
      {payments.environment === 'sandbox' ? <p className="square-test-note">Test mode: use Square’s test card 4111 1111 1111 1111. No real money moves.</p> : null}
      <div ref={target} className="square-card-field" aria-busy={!ready}/>
      {!ready && !error ? <p className="square-muted">Loading the secure card form…</p> : null}
      {error ? <p className="square-error" role="alert">{error}</p> : null}
      <p className="square-muted">Square saves the card and charges it each month. This app never sees the number.</p>
    </div>
    <div className="modal-actions"><Button className="button-ghost" onClick={onClose}>Cancel</Button><Button className="button-primary" onClick={() => void submit()} disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save card'}</Button></div>
  </Modal>;
}
