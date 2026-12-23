import { describe, expect, it, vi } from 'vitest';
import { alertTime, createAlertsFromEnv, newCenterAlert, sendAlert, type MailSender, type SmtpSettings } from './alerts';

const smtp = { COMPASS_SMTP_HOST: 'smtp.example.test', COMPASS_SMTP_USER: 'apikey', COMPASS_SMTP_PASS: 'secret', COMPASS_SMTP_FROM: 'Child Care Compass <alerts@compass.test>' };

describe('alert settings', () => {
  it('stays off with no recipient', () => {
    expect(createAlertsFromEnv({ ...smtp })).toBeUndefined();
  });

  it('stays off, saying why, when the email settings are incomplete or wrong', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(createAlertsFromEnv({ COMPASS_ALERT_EMAILS: 'owner@compass.test' })).toBeUndefined();
    expect(error.mock.calls[0][0]).toMatch(/COMPASS_SMTP_HOST is not set.*COMPASS_SMTP_FROM/);
    expect(createAlertsFromEnv({ ...smtp, COMPASS_ALERT_EMAILS: 'not-an-email' })).toBeUndefined();
    expect(error.mock.calls[1][0]).toMatch(/not-an-email/);
    error.mockRestore();
  });

  it('sends to every recipient from the sender, over the SMTP account given', async () => {
    let settings: SmtpSettings | undefined;
    const sent: Parameters<MailSender>[0][] = [];
    const alerts = createAlertsFromEnv({ ...smtp, COMPASS_ALERT_EMAILS: ' owner@compass.test, ops@compass.test ', COMPASS_SMTP_PORT: '587' }, given => {
      settings = given;
      return async message => { sent.push(message); };
    });
    expect(settings).toEqual({ host: 'smtp.example.test', port: 587, user: 'apikey', pass: 'secret', from: 'Child Care Compass <alerts@compass.test>' });
    await alerts!.send({ subject: 'Hi', text: 'There' });
    expect(sent).toEqual([{ subject: 'Hi', text: 'There', from: 'Child Care Compass <alerts@compass.test>', to: ['owner@compass.test', 'ops@compass.test'] }]);
  });
});

describe('sending an alert', () => {
  it('never throws, and gives up on a slow mail server', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await sendAlert(undefined, { subject: 'x', text: 'y' })).toBe(false);
    expect(await sendAlert({ recipients: [], send: async () => { throw new Error('down'); } }, { subject: 'x', text: 'y' })).toBe(false);
    expect(await sendAlert({ recipients: [], send: () => new Promise(() => undefined) }, { subject: 'x', text: 'y' }, 20)).toBe(false);
    expect(await sendAlert({ recipients: [], send: async () => undefined }, { subject: 'x', text: 'y' })).toBe(true);
    error.mockRestore();
  });

  it('keeps a line break in a Square name out of the subject', () => {
    const message = newCenterAlert({ centerName: 'Sunny\r\nBcc: someone@else.test', plan: 'essentials', directorName: 'Ada', directorEmail: 'ada@sunny.test', at: new Date(), login: { sent: true }, appUrl: 'https://compass.test' });
    expect(message.subject).toBe('New center: Sunny Bcc: someone@else.test (Essentials)');
    expect(message.subject).not.toMatch(/[\r\n]/);
  });

  it('gives the time in the chosen time zone', () => {
    expect(alertTime(new Date('2026-12-23T17:05:00Z'), 'America/New_York')).toBe('December 23, 2026 at 12:05 PM EST');
    expect(alertTime(new Date('2026-12-23T17:05:00Z'), 'Not/A_Zone')).toBe('2026-12-23T17:05:00.000Z');
  });
});
