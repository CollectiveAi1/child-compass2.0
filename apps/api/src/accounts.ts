import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { AuthConfig, Child, EmailChangeResult, InviteResult, PlanOffer, User } from '@compass/shared';
import { withoutPrivate } from '@compass/shared';
import { hasPrivateSecret, signUser } from './auth';
import type { AdminAlerts } from './alerts';
import { IdentityError, type AuthAccount, type Identity } from './identity';
import { CenterNotFound, type CenterData } from './persistence';
import { DEMO_CENTER_ID, createCenterStore, store, today } from './store';

// Accounts: signing in, accepting an invite, resetting a password, opening a
// new center, and inviting staff and parents into one.

export const DEMO_PASSWORD = 'demo123';

export interface AccountContext {
  data: CenterData;
  /** Supabase Auth, when SUPABASE_SERVICE_ROLE_KEY is set. Without it, real accounts cannot sign in or be invited. */
  identity?: Identity;
  /** Demo sign-in (any demo-center account with the shared demo password). Never on for real centers. */
  demoLogin: boolean;
  /** Whether anyone may open a new center from the sign-in page. */
  openSignup: boolean;
  /** Where invite and reset emails send people back to. */
  appUrl(req: Request): string;
  /** Plans with a public Square checkout link, for the sign-in page. */
  plans?: () => PlanOffer[];
  /** Plans a new center can sign up for on the sign-in page (POST /api/auth/subscribe), when center subscriptions are on. */
  subscribePlans?: () => PlanOffer[];
  /** Emails to the people who run Child Care Compass, e.g. when a new center subscribes. */
  alerts?: AdminAlerts;
  /** The time zone alert emails give times in (IANA name). */
  alertTimeZone?: string;
}

export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase() || '?';

/** Runs an async route and hands any failure to the error handler. */
export const asyncRoute = <R extends Request>(handler: (req: R, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: R, res: Response, next: NextFunction) => { handler(req, res, next).catch(next); };

/** Answers IdentityError with its status and message; everything else falls through. */
export function identityErrors(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (error instanceof IdentityError) return res.status(error.status).json({ error: error.code, message: error.message });
  next(error);
}

/** Small per-instance limiter for the sign-in endpoints. */
export function rateLimit(limit: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
    const key = `${req.ip}|${req.path}`;
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 5000) for (const [stale, value] of hits) if (value.resetAt <= now) hits.delete(stale);
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > limit) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Please wait a minute and try again.' });
    }
    next();
  };
}

/**
 * Invites a user of the center in scope to set a password, and links their
 * Supabase Auth account to them. 'skipped' when invites are not set up (demo).
 */
export async function inviteUser(ctx: AccountContext, req: Request, user: User): Promise<'sent' | 'skipped'> {
  if (!ctx.identity) return 'skipped';
  const authUserId = await ctx.identity.invite(user.email, `${ctx.appUrl(req)}/`, user.name);
  const linked = await ctx.data.putMember({ authUserId, centerId: user.centerId, userId: user.id });
  if (!linked) throw new IdentityError('That email already has a Child Care Compass account with another center or person.', 409, 'email_exists');
  return 'sent';
}

export type InviteOutcome = InviteResult;

/** Like inviteUser, but reports a failure instead of throwing, for steps where the invite is a side effect. */
export async function tryInvite(ctx: AccountContext, req: Request, user: User): Promise<InviteOutcome> {
  try {
    return { email: user.email, status: await inviteUser(ctx, req, user) };
  } catch (error) {
    if (!(error instanceof IdentityError)) console.error('Invite failed:', error);
    return { email: user.email, status: 'failed', message: error instanceof IdentityError ? error.message : 'The invite email could not be sent. Try again from the family file.' };
  }
}

/** Another person in the center in scope already signs in with this email. */
export function emailTaken(email: string, exceptUserId?: string): boolean {
  const wanted = email.trim().toLowerCase();
  return store().users.some(item => item.id !== exceptUserId && item.email.trim().toLowerCase() === wanted);
}

/**
 * Changes the email a staff member or parent signs in with, keeping the same
 * person: the same app user (so their children, messages, photos and history
 * stay theirs) and the same Supabase Auth account (so a password they set
 * still works). Their family files follow the new address too.
 *
 * Someone who has not accepted their invite yet gets a fresh one at the new
 * address. The Auth account is only touched when compass.members links it to
 * exactly this person in this center.
 */
export async function changeLoginEmail(ctx: AccountContext, req: Request, user: User, newEmail: string): Promise<EmailChangeResult> {
  const email = newEmail.trim();
  const previousEmail = user.email;
  if (emailTaken(email, user.id)) throw new IdentityError('Someone else at this center already signs in with that email.', 409, 'email_exists');
  const applyToRecords = () => {
    const before = previousEmail.trim().toLowerCase();
    user.email = email;
    for (const application of store().enrollments) {
      if (application.centerId !== user.centerId) continue;
      for (const guardian of application.guardians) if (guardian.email?.trim().toLowerCase() === before) guardian.email = email;
    }
  };
  if (!ctx.identity) {
    applyToRecords();
    return { email, previousEmail, account: 'none', invites: [] };
  }
  const identity = ctx.identity;
  // This person's own Auth account under an address, or undefined.
  const ownAccount = async (address: string): Promise<AuthAccount | undefined> => {
    const account = await identity.findByEmail(address);
    if (!account) return undefined;
    const member = await ctx.data.member(account.id);
    return member && member.centerId === user.centerId && member.userId === user.id ? account : undefined;
  };
  // A change that reached Supabase but not the center's records last time is found under the new address.
  const account = await ownAccount(previousEmail) ?? (email.toLowerCase() !== previousEmail.trim().toLowerCase() ? await ownAccount(email) : undefined);
  const holder = await identity.findByEmail(email);
  if (holder && holder.id !== account?.id) throw new IdentityError('That email already has a Child Care Compass account.', 409, 'email_exists');
  if (account && account.email.toLowerCase() !== email.toLowerCase()) await identity.changeEmail(account.id, email, account.confirmed);
  applyToRecords();
  if (account?.confirmed) return { email, previousEmail, account: 'moved', invites: [] };
  // Not accepted yet (or never invited): the invite goes to the new address, on the same account when there is one.
  return { email, previousEmail, account: 'invited', invites: [await tryInvite(ctx, req, user)] };
}

/**
 * Finds the parent account with this email in the center in scope, or creates
 * one, and links it to the child: on the child's guardian list, the parent's
 * children, and any of the child's invoices that had no one to bill yet.
 */
export function linkGuardian(child: Child, guardian: { name: string; email: string }): { user: User; created: boolean } {
  const email = guardian.email.trim();
  let user = store().users.find(item => item.centerId === child.centerId && item.email.toLowerCase() === email.toLowerCase());
  const created = !user;
  if (!user) {
    user = { id: uid('user'), centerId: child.centerId, name: guardian.name, email, role: 'parent', avatar: initials(guardian.name), classroomIds: [], childIds: [] };
    store().users.push(user);
  }
  if (!user.childIds.includes(child.id)) user.childIds.push(child.id);
  if (!child.guardianIds.includes(user.id)) child.guardianIds.push(user.id);
  for (const invoice of store().invoices) {
    if (invoice.childId === child.id && !invoice.guardianId) invoice.guardianId = user.id;
  }
  return { user, created };
}

const loginSchema = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) });
const forgotSchema = z.object({ email: z.string().trim().email() });
const acceptSchema = z.object({ accessToken: z.string().min(20).max(4000), password: z.string().min(8, 'Use at least 8 characters for your password.').max(200) });
const signupSchema = z.object({ centerName: z.string().trim().min(2).max(100), name: z.string().trim().min(1).max(80), email: z.string().trim().email().max(120) });

function invalid(res: Response, error: z.ZodError) {
  return res.status(400).json({ error: 'validation_error', message: error.issues[0]?.message ?? 'Please check the form and try again.' });
}

const badLogin = (res: Response) => res.status(401).json({ error: 'invalid_credentials', message: 'That email and password do not match.' });

/** Sign-in, invite acceptance, password reset and center signup. None of these need a session. */
export function registerAccountRoutes(app: Express, ctx: AccountContext) {
  const realSignIn = () => Boolean(ctx.identity) && hasPrivateSecret();
  const limited = rateLimit(10, 60_000);

  app.get('/api/auth/config', (_req, res) => {
    const plans = ctx.plans?.() ?? [];
    const subscribe = realSignIn() ? ctx.subscribePlans?.() ?? [] : [];
    const config: AuthConfig = { demo: ctx.demoLogin, password: realSignIn(), signup: realSignIn() && ctx.openSignup, ...(plans.length ? { plans } : {}), ...(subscribe.length ? { subscribe } : {}) };
    res.json(config);
  });

  app.post('/api/auth/login', limited, asyncRoute(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    const { email, password } = parsed.data;

    if (ctx.demoLogin) {
      const demoUser = await ctx.data.withCenter(DEMO_CENTER_ID, () => store().users.find(item => item.email.toLowerCase() === email.toLowerCase()))
        .catch(error => { if (error instanceof CenterNotFound) return undefined; throw error; });
      if (demoUser) return password === DEMO_PASSWORD ? res.json({ token: signUser(demoUser), user: withoutPrivate(demoUser) }) : badLogin(res);
    }
    if (!realSignIn()) {
      return ctx.demoLogin ? badLogin(res) : res.status(503).json({ error: 'signin_unavailable', message: 'Sign-in is not set up on this server yet.' });
    }

    const result = await ctx.identity!.signIn(email, password);
    if (!result.ok) {
      if (result.reason === 'unconfirmed') return res.status(403).json({ error: 'email_not_confirmed', message: 'Please open the invite we emailed you to set your password first.' });
      return badLogin(res);
    }
    const member = await ctx.data.member(result.user.id);
    const user = member && await ctx.data.withCenter(member.centerId, () => store().users.find(item => item.id === member.userId))
      .catch(error => { if (error instanceof CenterNotFound) return undefined; throw error; });
    if (!user) return res.status(403).json({ error: 'no_center', message: 'This account is not linked to a center. Ask your center director to invite you.' });
    return res.json({ token: signUser(user), user: withoutPrivate(user) });
  }));

  app.post('/api/auth/forgot', limited, asyncRoute(async (req, res) => {
    const parsed = forgotSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    if (!ctx.identity) return res.status(503).json({ error: 'signin_unavailable', message: 'Password reset is not set up on this server yet.' });
    await ctx.identity.sendPasswordReset(parsed.data.email, `${ctx.appUrl(req)}/`);
    return res.json({ message: 'If that email has an account, a reset link is on its way.' });
  }));

  // The page an invite or reset email links to sends its access token here
  // together with the new password; the answer is a normal session.
  app.post('/api/auth/accept', limited, asyncRoute(async (req, res) => {
    const parsed = acceptSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    if (!realSignIn()) return res.status(503).json({ error: 'signin_unavailable', message: 'Sign-in is not set up on this server yet.' });
    const authUser = await ctx.identity!.userForToken(parsed.data.accessToken);
    if (!authUser) return res.status(401).json({ error: 'link_expired', message: 'This link has expired. Ask your center for a new invite, or request a new reset email.' });
    const member = await ctx.data.member(authUser.id);
    if (!member) return res.status(403).json({ error: 'no_center', message: 'This account is not linked to a center. Ask your center director to invite you.' });
    await ctx.identity!.setPassword(parsed.data.accessToken, parsed.data.password);
    const user = await ctx.data.withCenter(member.centerId, () => store().users.find(item => item.id === member.userId))
      .catch(error => { if (error instanceof CenterNotFound) return undefined; throw error; });
    if (!user) return res.status(403).json({ error: 'no_center', message: 'This account is not linked to a center. Ask your center director to invite you.' });
    return res.json({ token: signUser(user), user: withoutPrivate(user) });
  }));

  // A new center: its director gets an invite email to set a password, and
  // signs in to an empty center ready to set up.
  app.post('/api/centers', limited, asyncRoute(async (req, res) => {
    if (!realSignIn() || !ctx.openSignup) return res.status(403).json({ error: 'signup_closed', message: 'New centers cannot be opened here yet.' });
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    const { centerName, name, email } = parsed.data;
    const centerId = uid('center');
    const admin: User = { id: uid('user'), centerId, name, email, role: 'admin', avatar: initials(name), classroomIds: [], childIds: [], title: 'Director', hiredOn: today(), credentials: [] };
    const authUserId = await ctx.identity!.invite(email, `${ctx.appUrl(req)}/`, name);
    if (await ctx.data.member(authUserId)) throw new IdentityError('That email already has a Child Care Compass account.', 409, 'email_exists');
    const created = await ctx.data.createCenter(createCenterStore({ id: centerId, name: centerName, address: '', phone: '', license: '', capacity: 0, autoWeeklyBilling: false }, admin));
    if (!created) throw new Error('Center id collision');
    await ctx.data.putMember({ authUserId, centerId, userId: admin.id });
    return res.status(201).json({ message: `We sent an email to ${email}. Open it to set your password and sign in.` });
  }));
}
