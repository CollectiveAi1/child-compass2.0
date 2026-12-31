import type { AuthConfig, DashboardData, PlanId, Role, ShopCatalog, User } from '@compass/shared';

// Same-origin by default (web + Vercel). Native mobile/desktop shells bake in the
// deployed API origin at build time via VITE_API_URL.
export const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export class ApiFailure extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function api<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const response = await fetch(`${API_BASE}/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiFailure(data.message || 'Something went wrong.', response.status);
  return data as T;
}

export interface LoginResponse { token: string; user: User }
export const login = (email: string, password: string) => api<LoginResponse>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
/** Which ways in the server offers. Servers from before real sign-in answer 404: treat them as demo only. */
export const getAuthConfig = () => api<AuthConfig>('/auth/config').catch((error: unknown) => {
  if (error instanceof ApiFailure && error.status === 404) return { demo: true, password: false, signup: false } satisfies AuthConfig;
  throw error;
});
export const forgotPassword = (email: string) => api<{ message: string }>('/auth/forgot', { method: 'POST', body: JSON.stringify({ email }) });
/** Sets a password from an invite or reset link's access token, and signs in. */
export const acceptLink = (accessToken: string, password: string) => api<LoginResponse>('/auth/accept', { method: 'POST', body: JSON.stringify({ accessToken, password }) });
/** Starts a new center's sign-up: answers Square's checkout page for the chosen plan. */
export const startSignup = (details: { plan: PlanId; centerName: string; name: string; email: string }) => api<{ url: string }>('/auth/subscribe', { method: 'POST', body: JSON.stringify(details) });
export const openCenter = (centerName: string, name: string, email: string) => api<{ message: string }>('/centers', { method: 'POST', body: JSON.stringify({ centerName, name, email }) });
export const getDashboard = (token: string) => api<DashboardData>('/dashboard', {}, token);
export const getShopCatalog = (token: string, refresh = false) => api<ShopCatalog>(`/shop${refresh ? '?refresh=1' : ''}`, {}, token);
export type StorageKind = 'supabase' | 'memory' | 'browser';
export const getStorageKind = () => api<{ storage: StorageKind }>('/health').then(health => health.storage);

export const roleLabel: Record<Role, string> = { admin: 'Center Director', teacher: 'Classroom Teacher', parent: 'Parent & Guardian' };

/** The server's words when a center's subscription has paused it, else undefined (the usual error screen). */
export const lockedMessage = (error: unknown) => error instanceof ApiFailure && error.status === 402 ? error.message : undefined;
