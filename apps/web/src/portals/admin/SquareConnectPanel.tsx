import { useState } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, Link2, Unlink } from 'lucide-react';
import type { DashboardData } from '@compass/shared';
import { Button, Modal } from '../../components/ui';
import { useChooseSquareLocation, useConnectSquare, useDisconnectSquare } from '../../hooks/useCompass';
import type { takeSquareReturn } from '../../lib/squareConnect';
import { fmtShortDate } from './common';

type SquareReturnNote = ReturnType<typeof takeSquareReturn>;

function LocationPicker({ data, onDone }: { data: DashboardData; onDone?: () => void }) {
  const link = data.center.squareConnection!;
  const choose = useChooseSquareLocation();
  const [locationId, setLocationId] = useState(link.locationId ?? link.locations[0]?.id ?? '');
  if (!link.locations.length) return <p className="square-connect-note">Your Square account has no active location that takes cards yet. Add one in Square, then connect again to see it here.</p>;
  return <form className="square-location-form" onSubmit={async event => {
    event.preventDefault();
    await choose.mutateAsync({ locationId });
    onDone?.();
  }}>
    <label>Square location that receives tuition
      <select value={locationId} onChange={event => setLocationId(event.target.value)} required>
        {link.locations.map(location => <option key={location.id} value={location.id}>{location.name} ({location.currency})</option>)}
      </select>
    </label>
    <div className="square-connect-actions">
      <Button type="submit" className="button-primary button-compact" disabled={choose.isPending}>{choose.isPending ? 'Saving…' : 'Use this location'}</Button>
      {onDone ? <Button type="button" className="button-ghost button-compact" onClick={onDone}>Cancel</Button> : null}
    </div>
    {choose.error ? <p className="form-error" role="alert">{choose.error.message}</p> : null}
  </form>;
}

/**
 * Billing's "Card payments" panel: the director links the center's own Square
 * account, picks the location that receives tuition, and can disconnect.
 */
export function SquareConnectPanel({ data, returned }: { data: DashboardData; returned?: SquareReturnNote }) {
  const connect = useConnectSquare();
  const disconnect = useDisconnectSquare();
  const [confirming, setConfirming] = useState(false);
  const [changing, setChanging] = useState(false);
  if (!data.squareConnect) return null;
  const link = data.center.squareConnection;
  const sandbox = data.squareConnect.environment === 'sandbox';
  // "Choose a location" stops applying once a location is chosen.
  const note = returned && !((returned.outcome === 'choose_location' || returned.outcome === 'no_locations') && link?.status !== 'choose_location') ? returned : undefined;
  const connectButton = (label: string) => <Button className="button-primary" disabled={connect.isPending} onClick={() => connect.mutate()}><Link2 size={15}/> {connect.isPending ? 'Opening Square…' : label}</Button>;

  return <article className="panel square-connect">
    <header>
      <div><h2><CreditCard size={17}/> Card payments</h2><p>Families pay invoices by card in the parent app, and the money goes straight into your center’s Square account.</p></div>
      {sandbox ? <span className="active-pill">Test mode</span> : null}
    </header>
    {note ? <p className={`square-connect-return ${note.tone}`} role="status">{note.tone === 'ok' ? <CheckCircle2 size={15}/> : <AlertTriangle size={15}/>}<span>{note.text}</span></p> : null}

    {!link ? <div className="square-connect-body">
      <p className="square-connect-note">Connect the Square account your center already uses. You’ll sign in to Square and approve card payments for Child Care Compass. Square pays out to your bank as usual{sandbox ? '. In test mode, only Square’s test cards work and no real money moves' : ''}.</p>
      <div className="square-connect-actions">{connectButton('Connect Square')}</div>
    </div> : null}

    {link?.status === 'needs_reconnect' ? <div className="square-connect-body">
      <p className="square-connect-warning" role="alert"><AlertTriangle size={15}/><span>Square stopped accepting this link to <b>{link.businessName ?? 'your account'}</b>, so card payments are paused and families see “pay the office”. Reconnect to turn them back on.</span></p>
      <div className="square-connect-actions">{connectButton('Reconnect Square')}<Button className="button-ghost button-compact" onClick={() => setConfirming(true)}><Unlink size={14}/> Disconnect</Button></div>
    </div> : null}

    {link?.status === 'choose_location' ? <div className="square-connect-body">
      <p className="square-connect-note">Connected to <b>{link.businessName ?? 'your Square account'}</b>. Card payments turn on once you choose a location.</p>
      <LocationPicker data={data}/>
    </div> : null}

    {link?.status === 'connected' ? <div className="square-connect-body">
      <dl className="square-connect-facts">
        <div><dt>Square account</dt><dd>{link.businessName ?? link.merchantId}</dd></div>
        <div><dt>Receives tuition at</dt><dd>{link.locationName}</dd></div>
        <div><dt>Connected</dt><dd>{fmtShortDate(link.connectedAt.slice(0, 10))} by {link.connectedBy}</dd></div>
      </dl>
      {changing ? <LocationPicker data={data} onDone={() => setChanging(false)}/> : <div className="square-connect-actions">
        {link.locations.length > 1 ? <Button className="button-soft button-compact" onClick={() => setChanging(true)}>Change location</Button> : null}
        <Button className="button-ghost button-compact" onClick={() => setConfirming(true)}><Unlink size={14}/> Disconnect</Button>
      </div>}
    </div> : null}
    {connect.error ? <p className="form-error" role="alert">{connect.error.message}</p> : null}

    {confirming ? <Modal title="Disconnect Square?" eyebrow="Card payments" onClose={() => setConfirming(false)}>
      <div className="stacked-form">
        <p>Families won’t be able to pay by card until you connect Square again. Payments already made stay in your Square account, and recorded payments in Billing don’t change.</p>
        <div className="modal-actions">
          <Button className="button-ghost" onClick={() => setConfirming(false)}>Keep it connected</Button>
          <Button className="button-primary button-danger" disabled={disconnect.isPending} onClick={async () => { await disconnect.mutateAsync(); setConfirming(false); }}>{disconnect.isPending ? 'Disconnecting…' : 'Disconnect Square'}</Button>
        </div>
        {disconnect.error ? <p className="form-error" role="alert">{disconnect.error.message}</p> : null}
      </div>
    </Modal> : null}
  </article>;
}
