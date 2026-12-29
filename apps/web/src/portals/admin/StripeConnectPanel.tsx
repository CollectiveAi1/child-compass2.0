import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, Link2, Unlink } from 'lucide-react';
import type { CardProvider, DashboardData } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { useAddStripe, useCardProvider, useRefreshStripe, useTurnOffStripe } from '../../hooks/useCompass';
import type { StripeReturn } from '../../lib/stripe';
import { fmtShortDate } from './common';

/** The center's Stripe link in the server's mode (a test account means nothing to a live server). */
export function stripeLink(data: DashboardData) {
  const link = data.center.stripeConnection;
  return data.stripeConnect && link && link.mode === data.stripeConnect.mode ? link : undefined;
}

/** Both of the center's own accounts take cards, so the director chooses which one families pay into. */
export function bothConnected(data: DashboardData) {
  const square = data.squareConnect ? data.center.squareConnection : undefined;
  return square?.status === 'connected' && Boolean(square.locationId) && stripeLink(data)?.status === 'connected';
}

const NAMES: Record<CardProvider, string> = { square: 'Square', stripe: 'Stripe' };

/** With both connected: which account families pay into. */
export function CardProviderChoice({ data }: { data: DashboardData }) {
  const choose = useCardProvider();
  if (!bothConnected(data)) return null;
  const current = data.payments?.provider;
  return <article className="panel square-connect card-provider-choice">
    <header><div><h2><CreditCard size={17}/> Where families pay</h2><p>Square and Stripe are both connected. Families pay every invoice into the one you choose here, and you can switch any time.</p></div></header>
    <div className="card-provider-options" role="radiogroup" aria-label="Card payments go to">
      {(['square', 'stripe'] as const).map(provider => <Button key={provider} role="radio" aria-checked={current === provider} className={current === provider ? 'button-primary button-compact' : 'button-soft button-compact'} disabled={choose.isPending || current === provider} onClick={() => choose.mutate({ provider })}>
        {current === provider ? <CheckCircle2 size={14}/> : null} {NAMES[provider]}
      </Button>)}
    </div>
    {choose.error ? <p className="form-error" role="alert">{choose.error.message}</p> : null}
  </article>;
}

const REASONS: Record<string, string> = {
  'requirements.past_due': 'Stripe needs more details from you.',
  'requirements.pending_verification': 'Stripe is checking the details you sent.',
  under_review: 'Stripe is reviewing the account.',
  rejected: 'Stripe declined the account. Contact Stripe support.',
};
const reasonText = (reason?: string) => reason ? REASONS[reason] ?? (reason.startsWith('rejected') ? REASONS.rejected : 'Stripe needs something before the account can take cards.') : undefined;

/**
 * Billing's "Stripe" panel: the director adds the center's own Stripe account
 * through Stripe's setup pages, sees when it can take cards, and can turn it off.
 */
export function StripeConnectPanel({ data, returned }: { data: DashboardData; returned?: StripeReturn }) {
  const add = useAddStripe();
  const refresh = useRefreshStripe();
  const turnOff = useTurnOffStripe();
  const [confirming, setConfirming] = useState(false);
  const checked = useRef(false);
  const link = stripeLink(data);

  // Back from Stripe's setup pages: read the account's state once.
  useEffect(() => {
    if (returned && link && link.status !== 'off' && !checked.current) { checked.current = true; refresh.mutate(); }
  }, [returned, link, refresh]);

  if (!data.stripeConnect) return null;
  const test = data.stripeConnect.mode === 'test';
  const active = link && link.status !== 'off' ? link : undefined;
  const addButton = (label: string) => <Button className="button-primary" disabled={add.isPending} onClick={() => add.mutate()}><Link2 size={15}/> {add.isPending ? 'Opening Stripe…' : label}</Button>;
  const paysHere = data.payments?.provider === 'stripe';
  const note = returned === 'refresh' ? { tone: 'warn', text: 'That Stripe setup link expired. Press Continue Stripe setup to pick up where you left off.' }
    : returned === 'return' && active?.status === 'connected' ? { tone: 'ok', text: 'Stripe is connected. Families can pay invoices by card into your Stripe account.' }
    : returned === 'return' && refresh.isPending ? { tone: 'ok', text: 'Checking your Stripe account…' }
    : undefined;

  return <article className="panel square-connect stripe-connect">
    <header>
      <div><h2><CreditCard size={17}/> Stripe</h2><p>Take family card payments through your center’s own Stripe account instead of, or as well as, Square.</p></div>
      {test ? <span className="active-pill">Test mode</span> : null}
    </header>
    {note ? <p className={`square-connect-return ${note.tone}`} role="status">{note.tone === 'ok' ? <CheckCircle2 size={15}/> : <AlertTriangle size={15}/>}<span>{note.text}</span></p> : null}

    {!active ? <div className="square-connect-body">
      <p className="square-connect-note">{link?.status === 'off'
        ? <>Stripe is turned off here, so families don’t pay through it. Your Stripe account <b>{link.businessName ?? ''}</b> is unchanged, and adding Stripe again turns it back on.</>
        : <>Stripe sets up an account for your center and asks for your business and bank details. If you already use Stripe, sign in with that login during setup. Stripe’s card fees come out of each payment, and Stripe pays out to your bank{test ? '. In test mode, only Stripe’s test cards work and no real money moves' : ''}.</>}</p>
      <div className="square-connect-actions">{addButton('Add Stripe')}</div>
    </div> : null}

    {active?.status === 'onboarding' ? <div className="square-connect-body">
      <p className="square-connect-note">Your Stripe account is started but not finished. Card payments through Stripe turn on once you complete Stripe’s setup.</p>
      <div className="square-connect-actions">{addButton('Continue Stripe setup')}<Button className="button-ghost button-compact" onClick={() => setConfirming(true)}><Unlink size={14}/> Turn off</Button></div>
    </div> : null}

    {active?.status === 'pending' ? <div className="square-connect-body">
      <p className="square-connect-warning" role="status"><AlertTriangle size={15}/><span>Your Stripe setup is sent, but Stripe isn’t letting the account take cards yet. {reasonText(active.disabledReason) ?? ''}</span></p>
      <div className="square-connect-actions">{addButton('Open Stripe setup')}<Button className="button-soft button-compact" disabled={refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? 'Checking…' : 'Check again'}</Button></div>
    </div> : null}

    {active?.status === 'needs_reconnect' ? <div className="square-connect-body">
      <p className="square-connect-warning" role="alert"><AlertTriangle size={15}/><span>Stripe stopped letting Child Care Compass use <b>{active.businessName ?? 'your Stripe account'}</b>, so card payments through Stripe are paused. Add Stripe again to set up a new link.</span></p>
      <div className="square-connect-actions">{addButton('Add Stripe again')}<Button className="button-ghost button-compact" onClick={() => setConfirming(true)}><Unlink size={14}/> Turn off</Button></div>
    </div> : null}

    {active?.status === 'connected' ? <div className="square-connect-body">
      <dl className="square-connect-facts">
        <div><dt>Stripe account</dt><dd>{active.businessName ?? active.accountId}</dd></div>
        <div><dt>Families pay here</dt><dd>{paysHere ? 'Yes' : 'No, Square is chosen'}</dd></div>
        <div><dt>Connected</dt><dd>{fmtShortDate((active.connectedAt ?? active.createdAt).slice(0, 10))} by {active.createdBy}</dd></div>
      </dl>
      {active.payoutsEnabled === false ? <p className="square-connect-note">Payouts to your bank aren’t on yet in Stripe. Payments still collect in your Stripe balance until they are.</p> : null}
      <div className="square-connect-actions"><Button className="button-ghost button-compact" onClick={() => setConfirming(true)}><Unlink size={14}/> Turn off</Button></div>
    </div> : null}
    {add.error ? <p className="form-error" role="alert">{add.error.message}</p> : null}
    {refresh.error ? <p className="form-error" role="alert">{refresh.error.message}</p> : null}

    {confirming ? <Modal title="Turn off Stripe?" eyebrow="Card payments" onClose={() => setConfirming(false)}>
      <div className="stacked-form">
        <p>Families won’t pay through Stripe here{data.center.squareConnection?.status === 'connected' ? ' and pay through Square instead' : ' and will see “pay the office” until you connect a card processor again'}. Your Stripe account and the payments already in it don’t change.</p>
        <div className="modal-actions">
          <Button className="button-ghost" onClick={() => setConfirming(false)}>Keep it on</Button>
          <Button className="button-primary button-danger" disabled={turnOff.isPending} onClick={async () => { await turnOff.mutateAsync(); setConfirming(false); }}>{turnOff.isPending ? 'Turning off…' : 'Turn off Stripe'}</Button>
        </div>
        {turnOff.error ? <p className="form-error" role="alert">{turnOff.error.message}</p> : null}
      </div>
    </Modal> : null}
  </article>;
}
