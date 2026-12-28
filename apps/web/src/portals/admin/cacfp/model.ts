import type { CacfpContext, CacfpSettings, DashboardData } from '@compass/shared';
import { cacfpSettingsOf, CLAIM_STATUS_LABEL, formatMoney } from '@compass/shared';
import { todayIso } from '../common';

export const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
export const monthLabel = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' });
export const dollars = (cents: number) => formatMoney(cents);
export const centsFrom = (value: string) => Math.round((Number(value) || 0) * 100);
export { CLAIM_STATUS_LABEL };

export function settingsOf(data: DashboardData): CacfpSettings {
  return cacfpSettingsOf(data.center);
}

/** Everything the rules need, from what this person's dashboard carries. */
export function contextOf(data: DashboardData): CacfpContext {
  return {
    settings: settingsOf(data), today: todayIso(), capacity: data.center.capacity, children: data.children,
    profiles: data.cacfpProfiles ?? [], servings: data.cacfpServings ?? [], serviceLogs: data.cacfpServiceLogs ?? [],
    exceptions: data.cacfpExceptions ?? [], menus: data.cacfpMenus ?? [], attendanceLog: data.attendanceLog,
  };
}

export const childName = (data: DashboardData, id: string) => { const child = data.children.find(item => item.id === id); return child ? `${child.firstName} ${child.lastName}` : 'Former child'; };

/** Status pill classes reuse the app's existing tones. */
export function claimTone(status: keyof typeof CLAIM_STATUS_LABEL): string {
  if (status === 'draft') return 'status-inquiry';
  if (status === 'needs_correction' || status === 'denied') return 'status-declined';
  if (status === 'ready' || status === 'submitted') return 'status-waitlist';
  if (status === 'approved') return 'status-approved';
  return 'status-enrolled';
}
