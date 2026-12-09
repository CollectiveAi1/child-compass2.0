import type { CenterDocumentFile, DashboardData, Role, ShopCatalog, User } from '@compass/shared';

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
export const getDashboard = (token: string) => api<DashboardData>('/dashboard', {}, token);
export const getShopCatalog = (token: string, refresh = false) => api<ShopCatalog>(`/shop${refresh ? '?refresh=1' : ''}`, {}, token);
export type StorageKind = 'supabase' | 'memory' | 'browser';
export const getStorageKind = () => api<{ storage: StorageKind }>('/health').then(health => health.storage);
export const getDocumentFile = (documentId: string, token: string) => api<CenterDocumentFile>(`/documents/${documentId}`, {}, token);

export const roleLabel: Record<Role, string> = { admin: 'Center Director', teacher: 'Classroom Teacher', parent: 'Parent & Guardian' };
