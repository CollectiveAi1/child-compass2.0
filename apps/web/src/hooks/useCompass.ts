import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { create } from 'zustand';
import type { CacfpExpense, CacfpFlagCode, CacfpMenu, CacfpProfile, CacfpService, CacfpSettings, CacfpTask } from '@compass/shared';
import type { ActivityPhotoLink, ActivityType, AttendanceStatus, ChildMedical, ChildSubsidy, ComplaintStatus, ComplianceCheckStatus, CorrectiveActionStatus, DocumentCategory, DrillType, FileAudience, FileStorageInfo, EnrollmentChild, EnrollmentGuardian, InspectionStatus, InspectionType, MealType, Message, StaffCredential, EmploymentType, WorkSchedule, StaffPrivateRecord, TuitionRates, ViolationSeverity, ViolationStatus, PlanId, SubscriptionView, AdvancedReportId, ReportTable, ShopCatalog, TrainingView } from '@compass/shared';
import { API_BASE, ApiFailure, api, getDashboard, getShopCatalog, getStorageKind } from '../lib/api';
import { uploadCenterFile, type FileDetails } from '../lib/files';
import { goToSquare } from '../lib/squareConnect';
import { useSession } from '../lib/session';

const POLL_INTERVAL = 15_000;

const useLiveSyncState = create<{ connected: boolean; setConnected: (connected: boolean) => void }>(set => ({ connected: false, setConnected: connected => set({ connected }) }));

export function useDashboard() {
  const token = useSession(state => state.token)!;
  const clear = useSession(state => state.clear);
  const live = useLiveSyncState(state => state.connected);
  // WebSocket sync pushes invalidations instantly; without it (Vercel serverless,
  // flaky mobile networks) the dashboard falls back to polling.
  const query = useQuery({ queryKey: ['dashboard'], queryFn: () => getDashboard(token), staleTime: 10_000, refetchInterval: live ? false : POLL_INTERVAL });
  // A persisted session can outlive its 12h token; send the user back to sign-in
  // instead of leaving them on a dead dashboard.
  useEffect(() => {
    if (query.error instanceof ApiFailure && query.error.status === 401) clear();
  }, [query.error, clear]);
  return query;
}

// The Thinkific catalog changes rarely and the server caches it, so the app
// asks for it once per visit to the Shop tab. refresh() lets admins pull
// fresh product data right after editing the store in Thinkific.
export function useShopCatalog() {
  const token = useSession(state => state.token)!;
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['shop'], queryFn: () => getShopCatalog(token), staleTime: 5 * 60_000 });
  const refresh = useMutation({
    mutationFn: () => getShopCatalog(token, true),
    onSuccess: catalog => client.setQueryData(['shop'], catalog),
  });
  return { ...query, refresh };
}

/**
 * Whether centers should see the Shop at all. It shows only once a Thinkific
 * store is connected on the server (or a synced catalog is still on hand while
 * Thinkific is briefly unreachable). Until then the tab stays hidden for
 * directors, teachers and families alike, so no one meets setup steps.
 */
export function shopIsOpen(catalog?: Pick<ShopCatalog, 'status' | 'products'>): boolean {
  if (!catalog) return false;
  return catalog.status === 'live' || (catalog.status === 'unavailable' && catalog.products.length > 0);
}

export function useShopOpen() {
  return shopIsOpen(useShopCatalog().data);
}

/** Where center records are kept: the Supabase database, server memory, or (standalone demo) this browser. */
export function useStorageKind() {
  return useQuery({ queryKey: ['storage'], queryFn: getStorageKind, staleTime: Infinity }).data;
}

export function useLiveSync() {
  const client = useQueryClient();
  const token = useSession(state => state.token);
  const setConnected = useLiveSyncState(state => state.setConnected);
  useEffect(() => {
    const socket = io(API_BASE || undefined, { transports: ['websocket', 'polling'], auth: { token }, reconnectionAttempts: 3 });
    const refresh = () => void client.invalidateQueries({ queryKey: ['dashboard'] });
    ['attendance:updated', 'activity:created', 'activity:updated', 'message:created', 'invoice:updated', 'data:updated'].forEach(event => socket.on(event, refresh));
    socket.on('connect', () => { setConnected(true); refresh(); });
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', () => setConnected(false));
    return () => { setConnected(false); socket.disconnect(); };
  }, [client, token, setConnected]);
}

function useCompassMutation<TVariables>(path: (value: TVariables) => string, method: string, body: (value: TVariables) => unknown) {
  const token = useSession(state => state.token)!;
  const client = useQueryClient();
  return useMutation({
    mutationFn: (value: TVariables) => api(path(value), { method, body: JSON.stringify(body(value)) }, token),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['dashboard'] }),
  });
}

export const useAttendance = () => useCompassMutation<{ childId: string; status: AttendanceStatus; signature?: string }>(v => `/attendance/${v.childId}`, 'PATCH', v => ({ status: v.status, signature: v.signature }));
export const useActivity = () => useCompassMutation<{ childIds: string[]; type: ActivityType; title: string; body: string; value?: string; photoTicket?: string; photoDataUrl?: string }>(() => '/activities', 'POST', v => v);
export const useDeleteActivity = () => useCompassMutation<{ activityId: string }>(v => `/activities/${v.activityId}`, 'DELETE', () => ({}));

/** A moment's photo link. Bucket links last five minutes, so it is fetched again after four. */
export function useMomentPhoto(activityId: string, enabled: boolean) {
  const token = useSession(state => state.token)!;
  return useQuery({
    queryKey: ['moment-photo', activityId], enabled,
    queryFn: () => api<ActivityPhotoLink>(`/activities/${activityId}/photo`, {}, token).then(link => link.url),
    staleTime: 4 * 60_000, refetchInterval: 4 * 60_000, retry: 1,
  });
}

export interface LessonPlanInput { classroomId: string; date: string; theme: string; goal: string; materials: string[]; schedule: { time: string; title: string; detail: string }[] }
export const useAddLessonPlan = () => useCompassMutation<LessonPlanInput>(() => '/curriculum', 'POST', v => v);
export const useUpdateLessonPlan = () => useCompassMutation<LessonPlanInput & { planId: string }>(v => `/curriculum/${v.planId}`, 'PATCH', ({ planId: _id, ...rest }) => rest);
export const useDeleteLessonPlan = () => useCompassMutation<{ planId: string }>(v => `/curriculum/${v.planId}`, 'DELETE', () => ({}));
export const useMessage = () => useCompassMutation<{ childId: string; body: string }>(() => '/messages', 'POST', v => v);
export const useLike = () => useCompassMutation<{ activityId: string }>(v => `/activities/${v.activityId}/like`, 'PATCH', () => ({}));
export const usePayment = () => useCompassMutation<{ invoiceId: string; sourceId: string; idempotencyKey: string; verificationToken?: string }>(v => `/invoices/${v.invoiceId}/pay`, 'POST', v => ({ sourceId: v.sourceId, idempotencyKey: v.idempotencyKey, verificationToken: v.verificationToken }));

export interface NewChildInput { firstName: string; lastName: string; birthday: string; classroomId: string; guardianName?: string; guardianPhone?: string; guardianEmail?: string; allergies?: string[]; notes?: string; authorizedPickup?: string[] }
export interface ChildUpdateInput { childId: string; firstName?: string; lastName?: string; classroomId?: string; guardianName?: string; guardianPhone?: string; allergies?: string[]; notes?: string; authorizedPickup?: string[]; medical?: ChildMedical; subsidy?: ChildSubsidy | null }
export interface NewEnrollmentInput { homeAddress: string; guardians: EnrollmentGuardian[]; children: EnrollmentChild[]; requestedStart: string; notes?: string }
export interface StaffDetailsInput { title?: string; phone?: string; classroomIds?: string[]; credentials?: StaffCredential[]; hiredOn?: string; endedOn?: string; employment?: EmploymentType | null; schedule?: WorkSchedule; staffPrivate?: Omit<StaffPrivateRecord, 'payRate'> & { payRate?: number } }
export interface NewStaffInput extends StaffDetailsInput { name: string; email: string }

export const useAddChild = () => useCompassMutation<NewChildInput>(() => '/children', 'POST', v => v);
export const useUpdateChild = () => useCompassMutation<ChildUpdateInput>(v => `/children/${v.childId}`, 'PATCH', ({ childId: _childId, ...rest }) => rest);
export const useAddEnrollment = () => useCompassMutation<NewEnrollmentInput>(() => '/enrollments', 'POST', v => v);
export const useUpdateEnrollment = () => useCompassMutation<{ enrollmentId: string; status?: string; notes?: string; homeAddress?: string; requestedStart?: string; guardians?: EnrollmentGuardian[]; children?: EnrollmentChild[] }>(v => `/enrollments/${v.enrollmentId}`, 'PATCH', ({ enrollmentId: _id, ...rest }) => rest);
export const useAddEnrollmentChild = () => useCompassMutation<{ enrollmentId: string } & EnrollmentChild>(v => `/enrollments/${v.enrollmentId}/children`, 'POST', ({ enrollmentId: _id, ...rest }) => rest);
export const useAddEnrollmentGuardian = () => useCompassMutation<{ enrollmentId: string } & EnrollmentGuardian>(v => `/enrollments/${v.enrollmentId}/guardians`, 'POST', ({ enrollmentId: _id, ...rest }) => rest);
export const useAddStaff = () => useCompassMutation<NewStaffInput>(() => '/staff', 'POST', v => v);
export const useInviteGuardian = () => useCompassMutation<{ childId: string; name: string; email: string }>(v => `/children/${v.childId}/guardians`, 'POST', ({ childId: _id, ...rest }) => rest);
/** Changes the email a parent signs in with, from their family file. The answer is an EmailChangeResult. */
export const useChangeGuardianEmail = () => useCompassMutation<{ enrollmentId: string; index: number; email: string }>(v => `/enrollments/${v.enrollmentId}/guardians/${v.index}/email`, 'POST', v => ({ email: v.email }));
/** Changes the email a team member signs in with. The answer is an EmailChangeResult. */
export const useChangeStaffEmail = () => useCompassMutation<{ staffId: string; email: string }>(v => `/staff/${v.staffId}/email`, 'POST', v => ({ email: v.email }));
export const useResendInvite = () => useCompassMutation<{ userId: string }>(v => `/users/${v.userId}/invite`, 'POST', () => ({}));
export const useUpdateStaff = () => useCompassMutation<StaffDetailsInput & { staffId: string; name?: string }>(v => `/staff/${v.staffId}`, 'PATCH', ({ staffId: _id, ...rest }) => rest);
export const useRecordMeal = () => useCompassMutation<{ date: string; meal: MealType; childCount: number; adultCount: number }>(() => '/meals', 'POST', v => v);
export const useAddEvent = () => useCompassMutation<{ title: string; date: string; time?: string; detail?: string; attendees?: number }>(() => '/events', 'POST', v => v);
export const useDeleteEvent = () => useCompassMutation<{ eventId: string }>(v => `/events/${v.eventId}`, 'DELETE', () => ({}));
/** Uploads a file inline or through file storage, whichever the server runs. */
export function useUploadDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ file, details, storage, token }: { file: File; details: FileDetails; storage?: FileStorageInfo; token: string }) => uploadCenterFile(file, details, storage, token),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['dashboard'] }),
  });
}
export const useUpdateDocument = () => useCompassMutation<{ documentId: string; name?: string; category?: DocumentCategory; audience?: FileAudience; classroomId?: string; childId?: string; note?: string }>(v => `/documents/${v.documentId}`, 'PATCH', ({ documentId: _id, ...rest }) => rest);
export const useDeleteDocument = () => useCompassMutation<{ documentId: string }>(v => `/documents/${v.documentId}`, 'DELETE', () => ({}));
export const useCreateInvoice = () => useCompassMutation<{ childId: string; amount: number; dueDate: string; description: string }>(() => '/invoices', 'POST', v => v);
export const useRecordPayment = () => useCompassMutation<{ invoiceId: string; method: string; reference?: string; amount?: number }>(v => `/invoices/${v.invoiceId}/record-payment`, 'POST', ({ invoiceId: _id, ...rest }) => rest);
// Connect Square: the server hands out a two-minute ticket, and the browser
// takes it to Square's permission page in a form post (see lib/squareConnect.ts).
export function useConnectSquare() {
  const token = useSession(state => state.token)!;
  return useMutation({
    mutationFn: async () => {
      const { ticket, startUrl } = await api<{ ticket: string; startUrl: string }>('/square/connect', { method: 'POST', body: '{}' }, token);
      goToSquare(startUrl, ticket);
    },
  });
}
export const useChooseSquareLocation = () => useCompassMutation<{ locationId: string }>(() => '/square/connection/location', 'POST', v => v);
export const useDisconnectSquare = () => useCompassMutation<void>(() => '/square/connection', 'DELETE', () => ({}));
// Add Stripe: the server answers with a one-time Stripe setup link and the
// browser goes there; Stripe brings the director back to /?stripe=return.
// An account that can already take cards turns straight back on.
export function useAddStripe() {
  const token = useSession(state => state.token)!;
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const answer = await api<{ url?: string; connected?: boolean }>('/stripe/connect', { method: 'POST', body: '{}' }, token);
      if (answer.url) window.location.assign(answer.url);
      else await client.invalidateQueries({ queryKey: ['dashboard'] });
      return answer;
    },
  });
}
export const useRefreshStripe = () => useCompassMutation<void>(() => '/stripe/connection/refresh', 'POST', () => ({}));
export const useTurnOffStripe = () => useCompassMutation<void>(() => '/stripe/connection', 'DELETE', () => ({}));
export const useCardProvider = () => useCompassMutation<{ provider: 'square' | 'stripe' }>(() => '/payments/provider', 'PUT', v => v);
export const useUpdateCenter = () => useCompassMutation<{ name?: string; address?: string; phone?: string; license?: string; capacity?: number; autoWeeklyBilling?: boolean; cacfpRenewalDate?: string }>(() => '/center', 'PATCH', v => v);
export const useAddClassroom = () => useCompassMutation<{ name: string; ageRange: string; capacity: number; ratioLimit: number; rates: TuitionRates }>(() => '/classrooms', 'POST', v => v);
export const useUpdateClassroom = () => useCompassMutation<{ classroomId: string; name?: string; ageRange?: string; capacity?: number; ratioLimit?: number; rates?: TuitionRates }>(v => `/classrooms/${v.classroomId}`, 'PATCH', ({ classroomId: _id, ...rest }) => rest);
export const useRunWeeklyBilling = () => useCompassMutation<Record<string, never>>(() => '/billing/run-weekly', 'POST', () => ({}));
export const useClockIn = () => useCompassMutation<Record<string, never>>(() => '/time-clock/clock-in', 'POST', () => ({}));
export const useClockOut = () => useCompassMutation<Record<string, never>>(() => '/time-clock/clock-out', 'POST', () => ({}));
export const useAddTimeEntry = () => useCompassMutation<{ userId: string; clockIn: string; clockOut: string }>(() => '/time-clock/entries', 'POST', v => v);
export const useDeleteTimeEntry = () => useCompassMutation<{ entryId: string }>(v => `/time-clock/entries/${v.entryId}`, 'DELETE', () => ({}));

export interface NewInspectionInput { date: string; type: InspectionType; inspector: string; status: InspectionStatus; findings: number; notes: string }
export const useAddInspection = () => useCompassMutation<NewInspectionInput>(() => '/inspections', 'POST', v => v);
export const useUpdateInspection = () => useCompassMutation<{ inspectionId: string } & Partial<NewInspectionInput>>(v => `/inspections/${v.inspectionId}`, 'PATCH', ({ inspectionId: _id, ...rest }) => rest);
export const useAddComplaint = () => useCompassMutation<{ receivedOn: string; source: string; summary: string }>(() => '/complaints', 'POST', v => v);
export const useUpdateComplaint = () => useCompassMutation<{ complaintId: string; status?: ComplaintStatus; resolution?: string }>(v => `/complaints/${v.complaintId}`, 'PATCH', ({ complaintId: _id, ...rest }) => rest);
export const useAddViolation = () => useCompassMutation<{ code: string; description: string; severity: ViolationSeverity; citedOn: string; inspectionId?: string }>(() => '/violations', 'POST', v => v);
export const useUpdateViolation = () => useCompassMutation<{ violationId: string; status: ViolationStatus }>(v => `/violations/${v.violationId}`, 'PATCH', v => ({ status: v.status }));
export const useAddCorrectiveAction = () => useCompassMutation<{ violationId?: string; description: string; assignedTo: string; dueDate: string }>(() => '/corrective-actions', 'POST', v => v);
export const useUpdateCorrectiveAction = () => useCompassMutation<{ actionId: string; status: CorrectiveActionStatus }>(v => `/corrective-actions/${v.actionId}`, 'PATCH', v => ({ status: v.status }));
export const useAddDrill = () => useCompassMutation<{ type: DrillType; date: string; timeOfDay: string; durationMinutes: number; participants: number; notes?: string }>(() => '/drills', 'POST', v => v);
export const useAddComplianceCheck = () => useCompassMutation<{ category: 'monitoring' | 'health_safety'; item: string }>(() => '/compliance-checks', 'POST', v => v);
export const useAddStandardChecklist = () => useCompassMutation<{ category: 'monitoring' | 'health_safety' }>(() => '/compliance-checks/standard', 'POST', v => v);
export const useDeleteComplianceCheck = () => useCompassMutation<{ checkId: string }>(v => `/compliance-checks/${v.checkId}`, 'DELETE', () => ({}));
export const useAddCacfpClaim = () => useCompassMutation<{ month: string }>(() => '/cacfp-claims', 'POST', v => v);
export const useUpdateCacfpClaim = () => useCompassMutation<{ claimId: string; notes?: string; adjustments?: string }>(v => `/cacfp-claims/${v.claimId}`, 'PATCH', ({ claimId: _claimId, ...rest }) => rest);
export const useDeleteCacfpClaim = () => useCompassMutation<{ claimId: string }>(v => `/cacfp-claims/${v.claimId}`, 'DELETE', () => ({}));
export const useCertifyClaim = () => useCompassMutation<{ claimId: string; acknowledgeWarnings?: boolean; reason?: string }>(v => `/cacfp-claims/${v.claimId}/certify`, 'POST', ({ claimId: _id, ...rest }) => rest);
export type ClaimStatusInput =
  | { status: 'needs_correction'; reason: string }
  | { status: 'submitted'; amount?: number; date: string; reference: string; notes?: string }
  | { status: 'approved'; amount: number; date: string; reference: string; notes?: string; adjustments?: string }
  | { status: 'denied'; date: string; reference: string; notes?: string }
  | { status: 'paid'; amount: number; date: string; reference: string; notes?: string };
export const useClaimStatus = () => useCompassMutation<{ claimId: string } & ClaimStatusInput>(v => `/cacfp-claims/${v.claimId}/status`, 'POST', ({ claimId: _id, ...rest }) => rest);
export const useReviseClaim = () => useCompassMutation<{ claimId: string; reason: string }>(v => `/cacfp-claims/${v.claimId}/revise`, 'POST', ({ claimId: _id, ...rest }) => rest);
export const useCacfpSettings = () => useCompassMutation<Partial<CacfpSettings> & { timeZone?: string; agreementStart?: string; agreementEnd?: string; effectiveFrom?: string }>(() => '/cacfp/settings', 'PUT', v => v);
export interface ServingsResult { created: unknown[]; removed: string[]; duplicates: { childId: string; message: string }[] }
export function useMarkServed() {
  const token = useSession(state => state.token)!;
  const client = useQueryClient();
  return useMutation({
    mutationFn: (value: { date: string; service: CacfpService; classroomId: string; childIds: string[]; served: boolean; reason?: string }) => api<ServingsResult>('/cacfp/servings', { method: 'POST', body: JSON.stringify(value) }, token),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['dashboard'] }),
  });
}
export const useServiceLog = () => useCompassMutation<{ date: string; service: CacfpService; classroomId: string; adultCount: number; status: 'served' | 'canceled'; cancelReason?: string; reason?: string }>(() => '/cacfp/service-logs', 'PUT', v => v);
export const useApproveException = () => useCompassMutation<{ servingId: string; flag: CacfpFlagCode; explanation: string }>(() => '/cacfp/exceptions', 'POST', v => v);
export const useWithdrawException = () => useCompassMutation<{ id: string; reason: string }>(v => `/cacfp/exceptions/${v.id}`, 'DELETE', v => ({ reason: v.reason }));
export type CacfpProfileInput = Omit<CacfpProfile, 'id' | 'centerId' | 'childId' | 'updatedBy' | 'updatedAt'> & { reason?: string };
export const useSaveCacfpProfile = () => useCompassMutation<{ childId: string } & CacfpProfileInput>(v => `/cacfp/profiles/${v.childId}`, 'PUT', ({ childId: _id, ...rest }) => rest);
export const useSaveMenu = () => useCompassMutation<Omit<CacfpMenu, 'id' | 'centerId' | 'updatedBy' | 'updatedAt'>>(() => '/cacfp/menus', 'PUT', v => v);
export const useDeleteMenu = () => useCompassMutation<{ id: string }>(v => `/cacfp/menus/${v.id}`, 'DELETE', () => ({}));
export type CacfpExpenseInput = Omit<CacfpExpense, 'id' | 'centerId' | 'recordedBy' | 'updatedAt'>;
export const useAddCacfpExpense = () => useCompassMutation<CacfpExpenseInput>(() => '/cacfp/expenses', 'POST', v => v);
export const useUpdateCacfpExpense = () => useCompassMutation<{ id: string; reason?: string } & Partial<CacfpExpenseInput>>(v => `/cacfp/expenses/${v.id}`, 'PATCH', ({ id: _id, ...rest }) => rest);
export const useDeleteCacfpExpense = () => useCompassMutation<{ id: string; reason: string }>(v => `/cacfp/expenses/${v.id}`, 'DELETE', v => ({ reason: v.reason }));
export type CacfpTaskInput = Omit<CacfpTask, 'id' | 'centerId'>;
export const useAddCacfpTask = () => useCompassMutation<CacfpTaskInput>(() => '/cacfp/tasks', 'POST', v => v);
export const useAddStarterTasks = () => useCompassMutation<Record<string, never>>(() => '/cacfp/tasks/starter', 'POST', () => ({}));
export const useUpdateCacfpTask = () => useCompassMutation<{ id: string } & Partial<CacfpTaskInput>>(v => `/cacfp/tasks/${v.id}`, 'PATCH', ({ id: _id, ...rest }) => rest);
export const useDeleteCacfpTask = () => useCompassMutation<{ id: string }>(v => `/cacfp/tasks/${v.id}`, 'DELETE', () => ({}));
export const useUpdateComplianceCheck = () => useCompassMutation<{ checkId: string; status: ComplianceCheckStatus }>(v => `/compliance-checks/${v.checkId}`, 'PATCH', v => ({ status: v.status }));

// Marks the visible thread's incoming messages as read so unread badges clear.
// Pass `undefined` while the messages view is closed to leave counts alone.
export function useMarkThreadRead(thread: Message[] | undefined, userId: string) {
  const markRead = useCompassMutation<{ messageId: string }>(v => `/messages/${v.messageId}/read`, 'PATCH', () => ({}));
  const { mutate } = markRead;
  const seen = useRef(new Set<string>());
  useEffect(() => {
    thread?.filter(message => message.senderId !== userId && !message.readBy.includes(userId) && !seen.current.has(message.id))
      .forEach(message => { seen.current.add(message.id); mutate({ messageId: message.id }); });
  }, [thread, userId, mutate]);
}

// ---- Center subscription (directors) ----

/** The center's plan and billing, straight from the server's copy of Square's record. */
export function useSubscription() {
  const token = useSession(state => state.token)!;
  return useQuery({ queryKey: ['subscription'], queryFn: () => api<SubscriptionView>('/subscription', {}, token), staleTime: 10_000 });
}

function useSubscriptionChange<TVariables>(path: string, body: (value: TVariables) => unknown = () => ({})) {
  const token = useSession(state => state.token)!;
  const client = useQueryClient();
  return useMutation({
    mutationFn: (value: TVariables) => api<SubscriptionView>(`/subscription${path}`, { method: 'POST', body: JSON.stringify(body(value)) }, token),
    onSuccess: view => {
      client.setQueryData(['subscription'], view);
      void client.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

export const useRefreshSubscription = () => useSubscriptionChange<void>('/refresh');
export const useChangePlan = () => useSubscriptionChange<{ plan: PlanId }>('/plan', v => v);
export const useCancelSubscription = () => useSubscriptionChange<void>('/cancel');
export const useResumeSubscription = () => useSubscriptionChange<void>('/resume');
export const useSubscriptionCard = () => useSubscriptionChange<{ sourceId: string; idempotencyKey: string; verificationToken?: string }>('/card', v => v);
export function useSubscriptionCheckout() {
  const token = useSession(state => state.token)!;
  return useMutation({ mutationFn: (plan: PlanId) => api<{ url: string; email: string }>('/subscription/checkout', { method: 'POST', body: JSON.stringify({ plan }) }, token) });
}

// ---- Professional features (the server answers 403 plan_required on other plans) ----

/** Fetches one of Professional's reports; the server builds it. */
export function useAdvancedReportLoader() {
  const token = useSession(state => state.token)!;
  return (reportId: AdvancedReportId) => api<ReportTable>(`/reports/${encodeURIComponent(reportId)}`, {}, token);
}

/** Professional's training files, each with a short-lived download link. */
export function useTraining(enabled: boolean) {
  const token = useSession(state => state.token)!;
  return useQuery({ queryKey: ['training'], queryFn: () => api<TrainingView>('/training', {}, token), enabled, staleTime: 60_000 });
}
