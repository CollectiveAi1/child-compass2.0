import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role, User } from '@compass/shared';
import { store } from './store';

const DEMO_SECRET = 'compass-demo-secret-change-in-production';
const secret = () => process.env.JWT_SECRET || DEMO_SECRET;
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
  console.warn('JWT_SECRET is not set — tokens are signed with the built-in demo secret, so only demo sign-in is allowed. Set JWT_SECRET before real use.');
}
/** Signs upload tickets; derived so a ticket can never pass as a session token. */
export const ticketSecret = () => `${secret()}:file-upload`;
/** Real (non-demo) sessions need a private signing secret. */
export const hasPrivateSecret = () => secret() !== DEMO_SECRET;

export interface AuthRequest extends Request { user?: User }

interface Claims { sub: string; centerId: string; role?: Role }

export function signUser(user: User): string {
  return jwt.sign({ sub: user.id, centerId: user.centerId, role: user.role }, secret(), { expiresIn: '12h' });
}

/** The center a session token belongs to, without loading any records. */
export function centerFromToken(token: string): string | undefined {
  try {
    const payload = jwt.verify(token, secret()) as Claims;
    return typeof payload.centerId === 'string' ? payload.centerId : undefined;
  } catch { return undefined; }
}

/** The signed-in user, from the records of the center in scope. */
export function userFromToken(token: string): User | undefined {
  try {
    const payload = jwt.verify(token, secret()) as Claims;
    return store().users.find(item => item.id === payload.sub && item.centerId === payload.centerId);
  } catch { return undefined; }
}

/** The role a session token was issued for, without loading any records. */
export function roleFromToken(token: string): Role | undefined {
  try { return (jwt.verify(token, secret()) as Claims).role; } catch { return undefined; }
}

export const bearerToken = (req: Request) => req.headers.authorization?.replace(/^Bearer\s+/i, '') || undefined;

/** Puts the token's center in res.locals.centerId for the center store, or answers 401. */
export function centerScope(req: Request, res: Response, next: NextFunction) {
  const token = bearerToken(req);
  if (!token) return res.status(401).json({ error: 'unauthorized', message: 'Please sign in to continue.' });
  const centerId = centerFromToken(token);
  if (!centerId) return res.status(401).json({ error: 'unauthorized', message: 'Your session has expired. Please sign in again.' });
  res.locals.centerId = centerId;
  next();
}

export function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  const token = bearerToken(req);
  if (!token) return res.status(401).json({ error: 'unauthorized', message: 'Please sign in to continue.' });
  const user = userFromToken(token);
  if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Your session has expired. Please sign in again.' });
  req.user = user;
  next();
}

export function allow(...roles: Role[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: 'forbidden', message: 'This action is not available for your role.' });
    next();
  };
}
