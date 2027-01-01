import type { CacfpAuditEntry, CacfpClaimRecord, CacfpException, CacfpExpense, CacfpMenu, CacfpProfile, CacfpServiceLog, CacfpServing, CacfpSettings, CacfpTask, ClaimStatus } from './cacfp';
export type Role = 'admin' | 'teacher' | 'parent';
export type AttendanceStatus = 'expected' | 'present' | 'went_home';
export type ActivityType = 'moment' | 'meal' | 'nap' | 'learning' | 'note' | 'incident';

/**
 * education: a diploma or degree, which never expires.
 * credential: a license or certification (CDA, CPR & First Aid), which may expire.
 * training: a course or training hours, which may expire.
 * Credentials saved before kinds existed have none and read as credential.
 */
export type CredentialKind = 'education' | 'credential' | 'training';

export const CREDENTIAL_KINDS: CredentialKind[] = ['credential', 'training', 'education'];

export const CREDENTIAL_KIND_LABELS: Record<CredentialKind, string> = { credential: 'Credential', training: 'Training', education: 'Diploma or degree' };

export interface StaffCredential {
  name: string;
  issued: string;
  /** Blank when it never expires (always blank for education). */
  expires: string;
  kind?: CredentialKind;
}

export type EmploymentType = 'full_time' | 'part_time';

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export const WEEKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export const WEEKDAY_LABELS: Record<Weekday, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

/** One working day's shift, as 24-hour times like "07:30". */
export interface ShiftTimes { start: string; end: string }

/** A staff member's regular weekly schedule. Days left out are days off. */
export type WorkSchedule = Partial<Record<Weekday, ShiftTimes>>;

/** A staff member's own immunization or health screening record. */
export interface StaffImmunization { name: string; date: string }

/**
 * A staff member's private employment and health record. Only directors ever
 * receive it: the API leaves it out of every answer to teachers and parents,
 * the staff member included, and out of sign-in answers.
 */
export interface StaffPrivateRecord {
  homeAddress?: string;
  /** Pay in cents, per payBasis. */
  payRate?: number;
  payBasis?: 'hour' | 'year';
  medicalNotes?: string;
  immunizations?: StaffImmunization[];
  /** Date of the most recent TB test. */
  tbTestDate?: string;
}

export interface User {
  id: string;
  centerId: string;
  name: string;
  email: string;
  role: Role;
  avatar: string;
  classroomIds: string[];
  childIds: string[];
  title?: string;
  phone?: string;
  hiredOn?: string;
  /** The last day of work, once someone leaves. */
  endedOn?: string;
  employment?: EmploymentType;
  schedule?: WorkSchedule;
  credentials?: StaffCredential[];
  /** Directors only: see StaffPrivateRecord. */
  staffPrivate?: StaffPrivateRecord;
}

/** The user without anything only directors may see. */
export function withoutPrivate<T extends Pick<User, 'staffPrivate'>>(user: T): Omit<T, 'staffPrivate'> {
  const { staffPrivate: _private, ...rest } = user;
  return rest;
}

/** Which ways in the sign-in page offers, from GET /api/auth/config. */
export interface AuthConfig {
  /** Demo accounts with the shared demo password. */
  demo: boolean;
  /** Real accounts: email and password, invites and password reset. */
  password: boolean;
  /** Anyone may open a new center from the sign-in page. */
  signup: boolean;
  /** Plans a new center can subscribe to, each with its Square checkout link. */
  plans?: PlanOffer[];
  /**
   * Plans a new center can sign up for right on the sign-in page: the director
   * enters the center's details, picks one, and pays on Square's checkout.
   */
  subscribe?: PlanOffer[];
}

/** One invite email sent (or not) as part of adding staff or a parent. */
export interface InviteResult {
  email: string;
  status: 'sent' | 'skipped' | 'failed';
  message?: string;
}

/**
 * A director changed someone's sign-in email, from POST /api/staff/:id/email
 * or POST /api/enrollments/:id/guardians/:index/email. The person keeps the
 * same account: 'moved' means they already set a password and now sign in with
 * the new address and that same password; 'invited' means they had not set one
 * yet, so the new address gets the invite; 'none' means no sign-in is set up
 * on this server (demo), so only the records changed.
 */
export interface EmailChangeResult {
  email: string;
  previousEmail: string;
  account: 'moved' | 'invited' | 'none';
  invites: InviteResult[];
}

export interface Center {
  id: string;
  name: string;
  address: string;
  phone: string;
  license: string;
  capacity: number;
  // When on, the current week's tuition invoices generate automatically from
  // each classroom's saved weekly rate.
  autoWeeklyBilling: boolean;
  /**
   * The center's Child Care Compass subscription, kept in step with Square.
   * Centers opened before subscriptions (and the demo) have none: no plan
   * limits apply to them.
   */
  subscription?: CenterSubscription;
  /** The center's next CACFP (food program) renewal date, as the director sets it. */
  cacfpRenewalDate?: string;
  /** The site's IANA time zone. "Today" and every service date follow it (America/New_York when unset). */
  timeZone?: string;
  /** CACFP site settings (see cacfp.ts). Teachers and families get only the service schedule. */
  cacfp?: Partial<CacfpSettings>;
  /**
   * The center's own Square account, linked by its director through Square
   * OAuth, that family card payments go into. Directors only; the tokens
   * themselves never leave the server.
   */
  squareConnection?: CenterSquareConnection;
  /**
   * The center's own Stripe account, set up by its director from Billing
   * ("Add Stripe"), that family card payments can go into. Directors only.
   */
  stripeConnection?: CenterStripeConnection;
  /**
   * Which of the center's own accounts families pay into when both Square and
   * Stripe are connected. Unset: the one that was connected first.
   */
  cardProvider?: CardProvider;
}

export type CardProvider = 'square' | 'stripe';

// ---- Each center's own Stripe account (family card payments) ----

export interface CenterStripeConnection {
  /**
   * onboarding: the account exists, but the director hasn't finished Stripe's setup pages.
   * pending: setup is sent, but Stripe isn't letting the account take cards yet (it's reviewing, or needs more details).
   * connected: families can pay by card into this account.
   * needs_reconnect: Stripe stopped letting Child Care Compass use the account (disconnected in Stripe); card payments through Stripe are off.
   * off: the director turned Stripe off here. Adding Stripe again reuses the same account.
   */
  status: 'onboarding' | 'pending' | 'connected' | 'needs_reconnect' | 'off';
  /** Stripe's account ID (acct_…). Not a secret: it's useless without the platform's key. */
  accountId: string;
  /** test accounts take Stripe's test cards only; live accounts charge real cards. */
  mode: 'test' | 'live';
  businessName?: string;
  /** The account's default currency; charges are made in it. */
  currency?: string;
  /** Payouts to the center's bank are on in Stripe. */
  payoutsEnabled?: boolean;
  /** Stripe's own reason the account can't take cards yet, for support. */
  disabledReason?: string;
  createdAt: string;
  createdBy: string;
  /** When the account first started taking cards here. */
  connectedAt?: string;
}

/** Directors only: the server lets each center add its own Stripe account. */
export interface StripeConnectInfo {
  mode: 'test' | 'live';
}

// ---- Each center's own Square account (family card payments) ----

export interface SquareLocationChoice { id: string; name: string; currency: string }

export interface CenterSquareConnection {
  /**
   * connected: families can pay by card into locationId.
   * choose_location: Square linked, but the account has several locations and the director picks one.
   * needs_reconnect: Square stopped accepting the link (revoked in Square, or expired); card payments are off until the director reconnects.
   */
  status: 'connected' | 'choose_location' | 'needs_reconnect';
  merchantId: string;
  businessName?: string;
  locationId?: string;
  locationName?: string;
  /** The location's currency; charges are made in it. */
  currency?: string;
  /** The account's locations that take card payments, so the director can choose or change one. */
  locations: SquareLocationChoice[];
  connectedAt: string;
  connectedBy: string;
}

/** Directors only: the server lets each center link its own Square account. */
export interface SquareConnectInfo {
  environment: 'sandbox' | 'production';
}

// ---- Center subscriptions (Square) ----

export type PlanId = 'essentials' | 'professional';

export interface PlanDefinition {
  id: PlanId;
  name: string;
  /** Monthly price in cents. */
  monthlyPrice: number;
  /** Most children a center on this plan can have enrolled. */
  childLimit: number;
  features: string[];
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  essentials: {
    id: 'essentials', name: 'Essentials', monthlyPrice: 9900, childLimit: 75,
    features: ['Up to 75 enrolled children', 'Core childcare management tools', 'Parent communication', 'Standard reporting', 'Email support'],
  },
  professional: {
    id: 'professional', name: 'Professional', monthlyPrice: 17900, childLimit: 200,
    features: ['Up to 200 enrolled children', 'All Essentials features', 'Advanced reporting', 'Priority customer support', 'Training resources'],
  },
};

export const PLAN_ORDER: PlanId[] = ['essentials', 'professional'];


/**
 * What a plan adds beyond the core center tools every plan has, following
 * the Subscription Package Guide. Essentials is the core: enrollment and child
 * records, attendance and check-in, classrooms, staff records, tuition and
 * billing, parent accounts and messaging, CACFP meal tracking, licensing
 * documentation, curriculum, files, the standard reports and email support.
 * Professional adds the advanced reports, training resources and priority support.
 */
export type PlanFeature = 'advanced_reports' | 'training' | 'priority_support';

export const PLAN_FEATURES: Record<PlanId, PlanFeature[]> = {
  essentials: [],
  professional: ['advanced_reports', 'training', 'priority_support'],
};

export const PLAN_FEATURE_LABELS: Record<PlanFeature, string> = {
  advanced_reports: 'Advanced reporting',
  training: 'Training resources',
  priority_support: 'Priority customer support',
};

/**
 * How a center with no subscription is treated. full: every feature and no
 * child limit (centers opened before subscriptions, and the demo).
 * essentials: Essentials' features and 75-child limit until it subscribes.
 */
export type UnsubscribedAccess = 'full' | 'essentials';

/** The plan limits that apply to a center right now, as the server decides them. */
export interface PlanAccess {
  /** The plan whose limits apply; absent for a center with no subscription. */
  plan?: PlanId;
  /** Most children the center may enroll; absent when there is no limit. */
  childLimit?: number;
  features: PlanFeature[];
}

/**
 * active: paid up · past_due: the latest monthly charge failed or is unpaid
 * past its due date · paused / canceled: no service · pending: starts later.
 */
export type SubscriptionStatus = 'active' | 'past_due' | 'paused' | 'canceled' | 'pending';

export interface CenterSubscription {
  plan: PlanId;
  status: SubscriptionStatus;
  squareSubscriptionId: string;
  squareCustomerId: string;
  /** Square's own status word, for support. */
  squareStatus: string;
  /** The date paid through (the next charge happens after it). */
  paidThrough?: string;
  /** Set when the director canceled: service stops after this date. */
  cancelsOn?: string;
  /** A plan change waiting for the next billing date. */
  pendingPlan?: PlanId;
  pendingPlanOn?: string;
  /** Due date of the unpaid monthly invoice, while past due. */
  pastDueSince?: string;
  /** Square's page where the open invoice can be paid. */
  openInvoiceUrl?: string;
  /** The card Square charges each month, e.g. "Visa •••• 1111". */
  card?: string;
  /** The center was opened by its Square checkout (not an existing center that subscribed). */
  openedBySquare?: boolean;
  /** When the director's login email went out, for a center Square opened. */
  welcomeSentAt?: string;
  /** Set when the center could not be finished on its own, with what to do. */
  setupIssue?: string;
  updatedAt: string;
}

/** Days a past-due center keeps working before it locks. */
export const PAST_DUE_GRACE_DAYS = 14;

/** The plan whose limits apply now: an upgrade counts as soon as it is ordered. */
export function effectivePlan(subscription: CenterSubscription): PlanId {
  if (subscription.pendingPlan && PLAN_ORDER.indexOf(subscription.pendingPlan) > PLAN_ORDER.indexOf(subscription.plan)) return subscription.pendingPlan;
  return subscription.plan;
}

/** The plan limits for a center. A center with no subscription follows `unsubscribed`. */
export function planAccess(center: Pick<Center, 'subscription'>, unsubscribed: UnsubscribedAccess = 'full'): PlanAccess {
  if (center.subscription) {
    const plan = effectivePlan(center.subscription);
    return { plan, childLimit: PLANS[plan].childLimit, features: [...PLAN_FEATURES[plan]] };
  }
  if (unsubscribed === 'essentials') return { childLimit: PLANS.essentials.childLimit, features: [...PLAN_FEATURES.essentials] };
  return { features: [...PLAN_FEATURES.professional] };
}

/** Most children the center may enroll, or undefined when no limit applies. */
export function childLimitFor(center: Pick<Center, 'subscription'>, unsubscribed: UnsubscribedAccess = 'full'): number | undefined {
  return planAccess(center, unsubscribed).childLimit;
}

export function hasFeature(access: PlanAccess | undefined, feature: PlanFeature): boolean {
  return Boolean(access?.features.includes(feature));
}

/** Whether the center has a plan that includes advanced reporting (no plan: everything). */
export function hasAdvancedReporting(center: Pick<Center, 'subscription'>, unsubscribed: UnsubscribedAccess = 'full'): boolean {
  return hasFeature(planAccess(center, unsubscribed), 'advanced_reports');
}

/** Where a center asks for help: email for every plan, flagged as priority on Professional. */
export interface SupportContact {
  email: string;
  priority: boolean;
}

/** A training file for Professional centers, from GET /api/training. */
export interface TrainingResource {
  name: string;
  /** The file name shown to the director, without folders. */
  fileName: string;
  size: number;
  /** A five-minute signed link that downloads the file. */
  url: string;
}

export interface TrainingView {
  /** False when this server has no file storage, so no training files can be served. */
  storage: boolean;
  resources: TrainingResource[];
}

/** Why a center is locked, or undefined while it may be used. */
export function subscriptionLock(subscription: CenterSubscription | undefined, now = new Date()): 'canceled' | 'paused' | 'past_due' | undefined {
  if (!subscription) return undefined;
  if (subscription.status === 'canceled') return 'canceled';
  if (subscription.status === 'paused') return 'paused';
  if (subscription.status === 'past_due' && subscription.pastDueSince) {
    const lockAt = new Date(`${subscription.pastDueSince}T12:00:00Z`).getTime() + PAST_DUE_GRACE_DAYS * 86_400_000;
    if (now.getTime() >= lockAt) return 'past_due';
  }
  return undefined;
}

/** A plan as the sign-in page offers it. */
export interface PlanOffer extends PlanDefinition {
  checkoutUrl?: string;
}

/** What the director's Subscription page shows, from GET /api/subscription. */
export interface SubscriptionView {
  /** Whether this server can talk to Square subscriptions at all. */
  available: boolean;
  subscription?: CenterSubscription;
  plans: PlanOffer[];
  enrolled: number;
  limit?: number;
  lock?: 'canceled' | 'paused' | 'past_due';
  /** Square's card form settings for saving a new subscription card, when SQUARE_APPLICATION_ID is set. */
  cardForm?: PaymentsInfo;
}

// Fee schedule attached to a classroom, in cents. Weekly tuition drives
// recurring billing; the others auto-fill one-off invoices.
export interface TuitionRates {
  registrationFee: number;
  weeklyTuition: number;
  lateFee: number;
  miscFee: number;
}

export interface Classroom {
  id: string;
  centerId: string;
  name: string;
  ageRange: string;
  color: string;
  capacity: number;
  ratioLimit: number;
  teacherIds: string[];
  rates: TuitionRates;
}

export interface ImmunizationRecord {
  name: string;
  date: string;
  status: 'complete' | 'due' | 'overdue';
}

export interface EmergencyContact {
  name: string;
  relation: string;
  phone: string;
}

export interface ChildMedical {
  physician: string;
  physicianPhone: string;
  conditions: string;
  medications: string;
  lastPhysical: string;
  immunizations: ImmunizationRecord[];
  emergencyContacts: EmergencyContact[];
}

// State-subsidized funding (child care assistance) for one child, in cents. The state
// pays weeklyRate each week and the family owes weeklyCopay; caseNumber ties
// payments back to the county case file.
export interface ChildSubsidy {
  program: string;
  caseNumber: string;
  weeklyRate: number;
  weeklyCopay: number;
}

export interface Child {
  id: string;
  centerId: string;
  classroomId: string;
  guardianIds: string[];
  firstName: string;
  lastName: string;
  birthday: string;
  avatar: string;
  allergies: string[];
  notes: string;
  attendanceStatus: AttendanceStatus;
  checkedInAt?: string;
  checkedOutAt?: string;
  authorizedPickup: string[];
  enrolledOn?: string;
  guardianName?: string;
  guardianPhone?: string;
  subsidy?: ChildSubsidy;
  medical?: ChildMedical;
}

export interface Activity {
  id: string;
  centerId: string;
  classroomId: string;
  childIds: string[];
  authorId: string;
  authorName: string;
  type: ActivityType;
  title: string;
  body: string;
  /** Older moments only: the bundled sample photo token. New moments carry photo instead. */
  mediaUrl?: string;
  /** A real photo a director or teacher attached to a moment. GET /api/activities/:id/photo serves it to those who can see the moment. */
  photo?: ActivityPhoto;
  value?: string;
  createdAt: string;
  likedBy: string[];
}

export interface ActivityPhoto {
  contentType: string;
  size: number;
  /** inline: bytes kept with the record (small photos, before file storage). bucket: kept in private file storage. */
  storage: 'inline' | 'bucket';
}

/** A moment as the API keeps it. Neither photo field ever reaches the dashboard or a live update. */
export interface ActivityRecord extends Activity {
  photoDataUrl?: string;
  photoPath?: string;
}

/** GET /api/activities/:id/photo: the photo as a data URL (inline) or a five-minute link (bucket). */
export interface ActivityPhotoLink {
  url: string;
}

/** Photo types a moment can carry. Browsers can show all three in an <img>; SVG is left out on purpose. */
export const MOMENT_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export interface Message {
  id: string;
  centerId: string;
  childId: string;
  senderId: string;
  recipientIds: string[];
  body: string;
  createdAt: string;
  readBy: string[];
}

export interface Invoice {
  id: string;
  centerId: string;
  guardianId: string;
  childId: string;
  amount: number;
  dueDate: string;
  status: 'paid' | 'due' | 'overdue';
  description: string;
  paidAt?: string;
  method?: string;
  // Payment # / ID entered when the payment is applied — how state subsidy
  // checks are reconciled against the county's remittance.
  reference?: string;
  /** The card processor's receipt for a card payment made in the parent portal. */
  receiptUrl?: string;
  /** The Stripe payment started for this invoice, so a second try reuses it and can't charge twice. */
  stripePayment?: { intentId: string; accountId: string };
}

/**
 * Online card payments, as the browser needs them. Only public values: the
 * Square access token stays on the server.
 */
export interface PaymentsInfo {
  provider: 'square';
  /** sandbox takes Square's test cards only; production charges real cards. */
  environment: 'sandbox' | 'production';
  applicationId: string;
  locationId: string;
  currency: string;
}

/** Family card payments into a center's own Stripe account. Only public values. */
export interface StripePaymentsInfo {
  provider: 'stripe';
  /** test takes Stripe's test cards only; live charges real cards. */
  mode: 'test' | 'live';
  publishableKey: string;
  /** The center's own account: payments are made directly on it. */
  accountId: string;
  currency: string;
}

/** How families pay invoices by card: through Square or through Stripe. */
export type FamilyPaymentsInfo = PaymentsInfo | StripePaymentsInfo;

export type EnrollmentStatus = 'inquiry' | 'toured' | 'waitlist' | 'approved' | 'enrolled' | 'declined';

export interface EnrollmentChild {
  name: string;
  birthday: string;
  classroomId: string;
}

// A guardian on a family's enrollment file. The first guardian listed is the
// primary contact for the application.
export interface EnrollmentGuardian {
  name: string;
  relationship: string;
  phone: string;
  email?: string;
  /** Where the guardian works, and the employer's phone number. */
  employer?: string;
  employerPhone?: string;
  workAddress?: string;
}

// One application is a family file: siblings live on the same application, so
// adding another child never restarts the enrollment process. Guardians work
// the same way — mom, dad, or another caregiver join the same file.
export interface EnrollmentApplication {
  id: string;
  centerId: string;
  homeAddress: string;
  guardians: EnrollmentGuardian[];
  children: EnrollmentChild[];
  requestedStart: string;
  status: EnrollmentStatus;
  notes: string;
  submittedAt: string;
  /** The child records made when the family was enrolled (families enrolled from Dec 2026 on). */
  childIds?: string[];
}

export function primaryGuardian(application: Pick<EnrollmentApplication, 'guardians'>): EnrollmentGuardian {
  return application.guardians[0] ?? { name: 'Guardian', relationship: 'Parent', phone: '' };
}

export type MealType = 'breakfast' | 'lunch' | 'snack';

export interface MealRecord {
  id: string;
  centerId: string;
  date: string;
  meal: MealType;
  childCount: number;
  adultCount: number;
  recordedBy: string;
}

export interface CacfpClaim extends CacfpClaimRecord {
  id: string;
  centerId: string;
  month: string;
  status: ClaimStatus;
  /** The latest official figure: the amount paid, approved, submitted or certified, in that order. Cents. */
  amount: number;
  daysSubmitted: number;
  daysInMonth: number;
}

export type DocumentCategory = 'forms' | 'policies' | 'newsletters' | 'attendance' | 'financial' | 'medical' | 'enrollment' | 'licensing' | 'curriculum' | 'personnel' | 'other';

export const DOCUMENT_CATEGORIES: DocumentCategory[] = ['forms', 'policies', 'newsletters', 'attendance', 'financial', 'medical', 'enrollment', 'licensing', 'curriculum', 'personnel', 'other'];

/**
 * Who can open a center file, besides directors (who see every file) and the
 * person who uploaded it.
 * - admins: directors only (with staffId, kept on that staff member's record but hidden from them)
 * - staff: directors and every teacher
 * - everyone: all staff and every family at the center
 * - classroom: that classroom's teachers and families (classroomId)
 * - family: one child's parents and that child's teachers (childId)
 * - person: one staff member's own file (staffId), seen by that person and directors
 */
export type FileAudience = 'admins' | 'staff' | 'everyone' | 'classroom' | 'family' | 'person';

export const FILE_AUDIENCES: FileAudience[] = ['admins', 'staff', 'everyone', 'classroom', 'family', 'person'];

export interface CenterDocument {
  id: string;
  centerId: string;
  name: string;
  category: DocumentCategory;
  contentType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  /** Files from before sharing existed have no audience; they are staff files. */
  audience?: FileAudience;
  classroomId?: string;
  childId?: string;
  /** For a staff member's own file (audience person, or admins when directors keep it from them): whose file it is. */
  staffId?: string;
  /** For a staff member's file: the credential it proves, by name (e.g. "CPR & First Aid"). */
  credential?: string;
  uploadedById?: string;
  note?: string;
  /** inline: bytes kept with the record (small files). bucket: kept in file storage. */
  storage?: 'inline' | 'bucket';
}

/** A file as the API keeps it. Neither field below ever reaches the dashboard. */
export interface CenterDocumentFile extends CenterDocument {
  dataUrl?: string;
  objectPath?: string;
}

/** GET /api/documents/:id: the file's bytes (inline) or a short-lived download link (bucket). */
export interface CenterDocumentDownload extends CenterDocument {
  dataUrl?: string;
  url?: string;
}

/** How this center's server keeps files, sent with the dashboard to anyone who can upload. */
export interface FileStorageInfo {
  mode: 'inline' | 'bucket';
  maxBytes: number;
}

export interface FileUploadTicket {
  uploadUrl: string;
  ticket: string;
}

export const fileAudienceOf = (document: Pick<CenterDocument, 'audience'>): FileAudience => document.audience ?? 'staff';

export interface CenterEvent {
  id: string;
  centerId: string;
  title: string;
  date: string;
  time?: string;
  detail?: string;
  attendees?: number;
}

export interface AttendanceEntry {
  id: string;
  centerId: string;
  childId: string;
  date: string;
  status: 'present' | 'absent';
  checkedInAt?: string;
  checkedOutAt?: string;
}

export type InspectionType = 'annual' | 'renewal' | 'monitoring' | 'follow_up' | 'complaint';
export type InspectionStatus = 'scheduled' | 'passed' | 'findings' | 'failed';

export interface Inspection {
  id: string;
  centerId: string;
  date: string;
  type: InspectionType;
  inspector: string;
  status: InspectionStatus;
  findings: number;
  notes: string;
}

export type ComplaintStatus = 'open' | 'investigating' | 'resolved' | 'unfounded';

export interface Complaint {
  id: string;
  centerId: string;
  receivedOn: string;
  source: 'parent' | 'staff' | 'anonymous' | 'state';
  summary: string;
  status: ComplaintStatus;
  resolution: string;
}

export type ViolationSeverity = 'low' | 'moderate' | 'serious';
export type ViolationStatus = 'open' | 'corrected' | 'verified';

export interface Violation {
  id: string;
  centerId: string;
  code: string;
  description: string;
  severity: ViolationSeverity;
  citedOn: string;
  status: ViolationStatus;
  inspectionId?: string;
}

export type CorrectiveActionStatus = 'open' | 'in_progress' | 'completed' | 'verified';

export interface CorrectiveAction {
  id: string;
  centerId: string;
  violationId?: string;
  description: string;
  assignedTo: string;
  dueDate: string;
  status: CorrectiveActionStatus;
  completedOn?: string;
}

export type DrillType = 'fire' | 'tornado' | 'lockdown' | 'evacuation';

export interface EmergencyDrill {
  id: string;
  centerId: string;
  type: DrillType;
  date: string;
  timeOfDay: string;
  durationMinutes: number;
  participants: number;
  conductedBy: string;
  notes?: string;
}

// One shift on the staff time clock. clockOut is absent while the person is
// still on the clock.
export interface TimeEntry {
  id: string;
  centerId: string;
  userId: string;
  date: string;
  clockIn: string;
  clockOut?: string;
}

export function timeEntryMinutes(entry: { clockIn: string; clockOut?: string }, now = new Date()): number {
  const end = entry.clockOut ? new Date(entry.clockOut) : now;
  return Math.max(0, Math.round((end.getTime() - new Date(entry.clockIn).getTime()) / 60_000));
}

export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h ${String(rest).padStart(2, '0')}m` : `${rest}m`;
}

export type ComplianceCheckStatus = 'compliant' | 'action_needed' | 'pending';

export interface ComplianceCheck {
  id: string;
  centerId: string;
  category: 'monitoring' | 'health_safety';
  item: string;
  status: ComplianceCheckStatus;
  /** Empty until someone first checks the item. */
  lastChecked: string;
}

/**
 * Starting checklists a new center can load in one tap: common items that
 * licensing specialists look at on site and on monitoring visits. They are a
 * starting point, not a copy of any state's rules; centers add their own
 * items and remove any of these.
 */
export const STANDARD_CHECKLISTS: Record<ComplianceCheck['category'], string[]> = {
  monitoring: [
    'Daily attendance records complete and signed',
    'Staff/child ratio logs current for all classrooms',
    'Medication administration logs double-signed',
    'Child files audited (immunizations, contacts, physicals)',
    'Staff files audited (credentials, background checks)',
    'Incident reports filed and parent-signed within 24 hours',
    'Emergency drill log current (fire monthly, tornado and lockdown quarterly)',
    'Written policies posted and parent handbook acknowledged',
  ],
  health_safety: [
    'Smoke detectors and fire extinguishers inspected',
    'First aid kits stocked in every classroom and vehicle',
    'Cleaning chemicals locked and out of reach',
    'Playground surfacing depth measured and raked',
    'Emergency numbers and evacuation maps posted in each room',
    'Daily sanitization schedule completed and initialed',
    'Outlets covered and cords out of children’s reach',
    'Safe-sleep practices followed in the infant room (cribs bare, babies on backs)',
    'Food stored, labeled and refrigerated at safe temperatures',
    'Handwashing sinks stocked with soap and paper towels',
  ],
};

export interface Curriculum {
  id: string;
  centerId: string;
  classroomId: string;
  date: string;
  theme: string;
  goal: string;
  materials: string[];
  schedule: { time: string; title: string; detail: string }[];
  /** Who last saved the plan, and when (plans a director writes in the app). */
  updatedBy?: string;
  updatedAt?: string;
}

/**
 * The lesson plan a classroom is on: the latest plan dated on or before the
 * given day, or, with none yet, the soonest upcoming one.
 */
export function currentLessonPlan<T extends Pick<Curriculum, 'classroomId' | 'date' | 'updatedAt'>>(plans: T[], classroomId: string, day = new Date().toISOString().slice(0, 10)): T | undefined {
  const mine = plans.filter(plan => plan.classroomId === classroomId);
  // Two plans on the same day: the one saved last wins.
  const past = mine.filter(plan => plan.date <= day).sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  if (past[0]) return past[0];
  return mine.filter(plan => plan.date > day).sort((a, b) => a.date.localeCompare(b.date))[0];
}

export interface DashboardData {
  center: Center;
  classrooms: Classroom[];
  children: Child[];
  activities: Activity[];
  messages: Message[];
  invoices: Invoice[];
  curriculum: Curriculum[];
  staff: User[];
  /** Parent logins (directors only), to show and re-invite them on each child. */
  guardians?: User[];
  enrollments: EnrollmentApplication[];
  events: CenterEvent[];
  /** Older center-wide meal totals, kept as they were entered before the per-child roster. */
  meals: MealRecord[];
  cacfpClaims: CacfpClaim[];
  /** Per-child meal roster (directors and the classroom's teachers). Absent from servers before the CACFP module. */
  cacfpServings?: CacfpServing[];
  cacfpServiceLogs?: CacfpServiceLog[];
  cacfpMenus?: CacfpMenu[];
  /** Directors only from here on. */
  cacfpProfiles?: CacfpProfile[];
  cacfpExceptions?: CacfpException[];
  cacfpExpenses?: CacfpExpense[];
  cacfpTasks?: CacfpTask[];
  cacfpAudit?: CacfpAuditEntry[];
  documents: CenterDocument[];
  fileStorage?: FileStorageInfo;
  /** Present for directors and families once card payments (Square or Stripe) are set up. */
  payments?: FamilyPaymentsInfo;
  /** Directors only: present when the server lets this center link its own Square account. */
  squareConnect?: SquareConnectInfo;
  /** Directors only: present when the server lets this center add its own Stripe account. */
  stripeConnect?: StripeConnectInfo;
  /** Set while the center's subscription is locked (directors see the dashboard read-only). */
  lock?: 'canceled' | 'paused' | 'past_due';
  /** Directors only: the server sells Child Care Compass plans through Square. */
  plansAvailable?: boolean;
  /** The plan limits the server enforces for this center (absent from servers before plan gating). */
  access?: PlanAccess;
  /** Where to ask for help. */
  support?: SupportContact;
  attendanceLog: AttendanceEntry[];
  inspections: Inspection[];
  complaints: Complaint[];
  violations: Violation[];
  correctiveActions: CorrectiveAction[];
  drills: EmergencyDrill[];
  complianceChecks: ComplianceCheck[];
  timeEntries: TimeEntry[];
  stats: {
    present: number;
    expected: number;
    wentHome: number;
    capacity: number;
    staffOnSite: number;
    unreadMessages: number;
    revenueCollected: number;
    revenueOutstanding: number;
  };
}

// The center's Thinkific storefront, as served by GET /api/shop. The API key
// stays on the server; clients only ever see public catalog data and links
// that open Thinkific's own secure checkout.
export type ShopProductKind = 'course' | 'bundle' | 'community' | 'other';

export interface ShopProduct {
  id: string;
  name: string;
  kind: ShopProductKind;
  description: string;
  imageUrl?: string;
  priceLabel: string;
  productUrl: string;
  checkoutUrl: string;
}

export interface ShopCatalog {
  // live: catalog loaded from Thinkific · not_configured: no API key/subdomain
  // on the server yet · unavailable: Thinkific could not be reached (products
  // holds the last good copy, if any).
  status: 'live' | 'not_configured' | 'unavailable';
  storeUrl?: string;
  products: ShopProduct[];
  updatedAt?: string;
}

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}

export const ROLE_PORTALS: Record<Role, string> = {
  admin: '/admin',
  teacher: '/teacher',
  parent: '/parent',
};

export function portalForRole(role: Role): string {
  return ROLE_PORTALS[role];
}

export function nextAttendanceStatus(status: AttendanceStatus): AttendanceStatus {
  if (status === 'expected') return 'present';
  if (status === 'present') return 'went_home';
  return 'expected';
}

export function childAge(birthday: string, now = new Date()): string {
  const born = new Date(`${birthday}T12:00:00`);
  let months = (now.getFullYear() - born.getFullYear()) * 12 + now.getMonth() - born.getMonth();
  if (now.getDate() < born.getDate()) months -= 1;
  if (months < 24) return `${months} mo`;
  const years = Math.floor(months / 12);
  const remainder = months % 12;
  return remainder ? `${years}y ${remainder}m` : `${years}y`;
}

export function formatMoney(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

// Monday of the week containing `date` (YYYY-MM-DD) — the key that makes
// weekly tuition billing idempotent.
export function weekMondayOf(date = new Date()): string {
  const monday = new Date(date);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}


export * from './reports';
export * from './cacfp';
