import { API_BASE } from './api';

/**
 * Leaves for Square's permission page. The ticket goes in a form post, not the
 * address bar, so it never lands in browser history; the server answers with a
 * redirect to Square, and Square brings the director back to /?square=….
 */
export function goToSquare(startUrl: string, ticket: string) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = `${API_BASE}${startUrl}`;
  form.style.display = 'none';
  const field = document.createElement('input');
  field.type = 'hidden';
  field.name = 'ticket';
  field.value = ticket;
  form.appendChild(field);
  document.body.appendChild(form);
  form.submit();
}

export type SquareReturn = 'connected' | 'choose_location' | 'denied' | 'error' | 'expired' | 'no_locations';

const RETURN_MESSAGES: Record<SquareReturn, { tone: 'ok' | 'warn'; text: string }> = {
  connected: { tone: 'ok', text: 'Square is connected. Families can now pay invoices by card, straight into your Square account.' },
  choose_location: { tone: 'ok', text: 'Square is connected. Choose which of your Square locations should receive tuition.' },
  no_locations: { tone: 'warn', text: 'Square is connected, but your account has no active location that takes cards yet. Set one up in Square, then choose it here.' },
  denied: { tone: 'warn', text: 'Square wasn’t connected, because the permission was declined in Square.' },
  expired: { tone: 'warn', text: 'That Square connection timed out. Please press Connect Square again.' },
  error: { tone: 'warn', text: 'Square couldn’t be connected just now. Please try again, and contact support if it keeps happening.' },
};

/** What a ?square=… outcome in an address means for the director, or undefined. */
export function squareReturnNote(search: string) {
  const value = new URLSearchParams(search).get('square') as SquareReturn | null;
  return value && RETURN_MESSAGES[value] ? { outcome: value, ...RETURN_MESSAGES[value] } : undefined;
}

let taken: { note: ReturnType<typeof squareReturnNote> } | undefined;

/** The outcome Square's redirect left in this page's address, read once and then cleared from the address. */
export function takeSquareReturn() {
  if (taken) return taken.note;
  const note = squareReturnNote(window.location.search);
  taken = { note };
  const params = new URLSearchParams(window.location.search);
  if (params.has('square')) {
    params.delete('square');
    const rest = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  }
  return note;
}
