import { createTransport } from 'nodemailer';
import { z } from 'zod';
import { PLANS, type PlanId } from '@compass/shared';

// Email alerts to the people who run Child Care Compass (not to centers): one
// when a subscription opens or joins a center, and one when Square took a
// payment but no center could be opened.
//
// Supabase Auth sends the director's welcome email, but it only sends its own
// auth emails, so these go straight through the same SMTP account Supabase
// uses (Supabase → Authentication → Emails → SMTP settings).

export interface AlertMessage { subject: string; text: string }

export interface AdminAlerts {
  recipients: string[];
  /** Sends one alert, to `to` when given, otherwise to the recipients. May throw; callers use sendAlert, which never does. */
  send(message: AlertMessage, to?: string[]): Promise<void>;
}

export interface SmtpSettings { host: string; port: number; user?: string; pass?: string; from: string }

export type MailSender = (message: AlertMessage & { from: string; to: string[] }) => Promise<void>;

function smtpSender(settings: SmtpSettings): MailSender {
  const transport = createTransport({
    host: settings.host, port: settings.port, secure: settings.port === 465,
    ...(settings.user ? { auth: { user: settings.user, pass: settings.pass ?? '' } } : {}),
    // The webhook runs in a 10-second function: give up fast rather than hold it.
    connectionTimeout: 4000, greetingTimeout: 4000, socketTimeout: 5000,
  });
  return async message => { await transport.sendMail(message); };
}

const emailList = (value: string | undefined) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean);
const isEmail = (value: string) => z.string().email().safeParse(value).success;
/** The address inside "Name <address>", or the value itself. */
const bareAddress = (value: string) => value.match(/<([^<>]+)>\s*$/)?.[1]?.trim() ?? value;

/**
 * Alerts from COMPASS_ALERT_EMAILS (comma-separated recipients) and
 * COMPASS_SMTP_HOST, COMPASS_SMTP_PORT (default 465), COMPASS_SMTP_USER,
 * COMPASS_SMTP_PASS and COMPASS_SMTP_FROM. Off when no recipient is set. A
 * half setup logs what is missing and stays off, so the app still starts.
 */
export function createAlertsFromEnv(env: NodeJS.ProcessEnv = process.env, makeSender: (settings: SmtpSettings) => MailSender = smtpSender): AdminAlerts | undefined {
  const recipients = emailList(env.COMPASS_ALERT_EMAILS);
  if (!recipients.length) return undefined;
  const host = env.COMPASS_SMTP_HOST?.trim();
  const from = env.COMPASS_SMTP_FROM?.trim();
  const port = Number(env.COMPASS_SMTP_PORT?.trim() || 465);
  const problems = [
    ...recipients.filter(item => !isEmail(item)).map(item => `COMPASS_ALERT_EMAILS has "${item}", which is not an email address`),
    ...(host ? [] : ['COMPASS_SMTP_HOST is not set']),
    ...(from && isEmail(bareAddress(from)) ? [] : ['COMPASS_SMTP_FROM needs a sender address, e.g. Child Care Compass <alerts@example.com>']),
    ...(Number.isInteger(port) && port > 0 && port < 65536 ? [] : ['COMPASS_SMTP_PORT is not a port number']),
  ];
  if (problems.length) {
    console.error(`Admin alerts are off: ${problems.join('; ')}.`);
    return undefined;
  }
  const send = makeSender({ host: host!, port, from: from!, user: env.COMPASS_SMTP_USER?.trim() || undefined, pass: env.COMPASS_SMTP_PASS || undefined });
  return { recipients, send: (message, to) => send({ ...message, from: from!, to: to?.length ? to : recipients }) };
}

/**
 * Sends an alert and reports whether it went. Never throws and never waits
 * longer than timeoutMs, so an alert can't hold up or undo opening a center.
 */
export async function sendAlert(alerts: AdminAlerts | undefined, message: AlertMessage, timeoutMs = 4000): Promise<boolean> {
  return (await trySendAlert(alerts, message, undefined, timeoutMs)).sent;
}

/** sendAlert, with the reason when it didn't go. */
export async function trySendAlert(alerts: AdminAlerts | undefined, message: AlertMessage, to?: string[], timeoutMs = 4000): Promise<{ sent: boolean; error?: string }> {
  if (!alerts) return { sent: false, error: 'Admin alerts are not set up on this server.' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      alerts.send(message, to),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs); }),
    ]);
    return { sent: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`Admin alert "${message.subject}" was not sent:`, reason);
    return { sent: false, error: reason.slice(0, 300) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A sample new-center alert, marked as a test, for checking the email settings. */
export function testAlert(appUrl: string, timeZone?: string): AlertMessage {
  const sample = newCenterAlert({
    centerName: 'Sample Learning Center', plan: 'essentials', directorName: 'Sample Director', directorEmail: 'director@example.com',
    at: new Date(), timeZone, login: { sent: true }, appUrl,
  });
  return { subject: `TEST: ${sample.subject}`, text: `This is a test of the Child Care Compass new-center alert. No center signed up.\n\n${sample.text}` };
}

/** One line of text from a value that came from Square (no line breaks). */
const line = (value: string) => value.replace(/[\r\n\t]+/g, ' ').trim();

export function alertTime(at: Date, timeZone = 'America/New_York'): string {
  try {
    return at.toLocaleString('en-US', { timeZone, year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  } catch {
    return at.toISOString();
  }
}

export interface NewCenterDetails {
  centerName: string;
  plan: PlanId;
  directorName: string;
  directorEmail: string;
  at: Date;
  timeZone?: string;
  /** True when the center already used the app and has now subscribed. */
  existingCenter?: boolean;
  /** Whether the director's login email went out, and if not, why. */
  login: { sent: true } | { sent: false; issue?: string };
  appUrl: string;
}

export function newCenterAlert(details: NewCenterDetails): AlertMessage {
  const plan = PLANS[details.plan];
  const center = line(details.centerName);
  const price = `$${(plan.monthlyPrice / 100).toFixed(0)}/month`;
  const login = details.existingCenter
    ? 'The director already signs in to this center.'
    : details.login.sent
      ? 'The director has been emailed a link to set a password and sign in.'
      : `The director's login email has not gone out yet. ${details.login.issue ? line(details.login.issue) : 'Square will send the payment notice again and the app will retry.'}`;
  return {
    subject: line(`${details.existingCenter ? 'Center subscribed' : 'New center'}: ${center} (${plan.name})`),
    text: [
      details.existingCenter ? `${center} has subscribed to Child Care Compass.` : `A new center has signed up for Child Care Compass.`,
      '',
      `Center: ${center}`,
      `Plan: ${plan.name} (${price})`,
      `Director: ${line(details.directorName)}`,
      `Director email: ${line(details.directorEmail)}`,
      `Signed up: ${alertTime(details.at, details.timeZone)}`,
      '',
      login,
      '',
      `Child Care Compass: ${details.appUrl}`,
    ].join('\n'),
  };
}

export interface UnopenedPaymentDetails {
  squareSubscriptionId: string;
  squareCustomerId?: string;
  reason: string;
  at: Date;
  timeZone?: string;
}

export function unopenedPaymentAlert(details: UnopenedPaymentDetails): AlertMessage {
  return {
    subject: 'Action needed: Square payment received, no center opened',
    text: [
      'Square took a Child Care Compass subscription payment, but the app could not open a center for it.',
      '',
      `Why: ${line(details.reason)}`,
      `Square subscription: ${line(details.squareSubscriptionId)}`,
      ...(details.squareCustomerId ? [`Square customer: ${line(details.squareCustomerId)}`] : []),
      `When: ${alertTime(details.at, details.timeZone)}`,
      '',
      'Add the customer\'s email address in Square. The center opens the next time Square sends news about this subscription, or sooner when subscriptions are re-checked.',
    ].join('\n'),
  };
}
