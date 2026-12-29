import { useState } from 'react';
import { AlertTriangle, BarChart3, BookOpen, CalendarCheck, ClipboardList, Contact, CreditCard, DollarSign, FolderOpen, GraduationCap, LayoutDashboard, MessageCircle, Settings, ShieldCheck, ShoppingBag, UserPlus, Users, UtensilsCrossed } from 'lucide-react';
import { formatMoney, primaryGuardian } from '@compass/shared';
import { AppShell, type ShellNotification } from '../components/AppShell';
import { FileCabinet } from '../components/FileCabinet';
import { ShopTab } from '../components/ShopTab';
import { ErrorScreen, LoadingScreen } from '../components/ui';
import { useDashboard, useShopOpen } from '../hooks/useCompass';
import { useSession } from '../lib/session';
import { DashboardTab, type QuickAction } from './admin/Dashboard';
import { EnrollmentTab } from './admin/Enrollment';
import { ChildrenTab } from './admin/Children';
import { AttendanceTab } from './admin/Attendance';
import { StaffTab } from './admin/Staff';
import { CurriculumTab } from './admin/CurriculumTab';
import { ActivitiesTab } from './admin/Activities';
import { CommunicationsTab } from './admin/Communications';
import { BillingTab } from './admin/Billing';
import { CacfpTab } from './admin/Cacfp';
import { LicensingTab } from './admin/Licensing';
import { ReportsTab } from './admin/Reports';
import { SettingsTab } from './admin/SettingsTab';
import { SubscriptionTab } from './admin/SubscriptionTab';
import { TrainingTab } from './admin/TrainingTab';
import { includes } from './admin/planAccess';
import { daysUntil, setSiteTimeZone } from './admin/common';

const navigation = [
  { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard size={19}/> },
  { id: 'enrollment', label: 'Enrollment Corner', icon: <UserPlus size={19}/> },
  { id: 'children', label: 'Children', icon: <Contact size={19}/> },
  { id: 'attendance', label: 'Attendance', icon: <CalendarCheck size={19}/> },
  { id: 'staff', label: 'Staff', icon: <Users size={19}/> },
  { id: 'curriculum', label: 'Curriculum', icon: <BookOpen size={19}/> },
  { id: 'activities', label: 'Daily Activities', icon: <ClipboardList size={19}/> },
  { id: 'communications', label: 'Communications', icon: <MessageCircle size={19}/> },
  { id: 'files', label: 'Files', icon: <FolderOpen size={19}/> },
  { id: 'billing', label: 'Billing & Payments', icon: <DollarSign size={19}/> },
  { id: 'cacfp', label: 'CACFP', icon: <UtensilsCrossed size={19}/>, tag: 'Food Program' },
  { id: 'licensing', label: 'Licensing Compliance', icon: <ShieldCheck size={19}/> },
  { id: 'reports', label: 'Reports', icon: <BarChart3 size={19}/> },
  { id: 'training', label: 'Training', icon: <GraduationCap size={19}/> },
  { id: 'shop', label: 'Shop', icon: <ShoppingBag size={19}/>, tag: 'Thinkific' },
  { id: 'subscription', label: 'Subscription', icon: <CreditCard size={19}/> },
  { id: 'settings', label: 'Settings', icon: <Settings size={19}/> },
];

const ACTION_TARGETS: Record<QuickAction, { tab: string; intent?: string }> = {
  'add-child': { tab: 'children', intent: 'add-child' },
  'take-attendance': { tab: 'attendance' },
  'send-message': { tab: 'communications' },
  'record-payment': { tab: 'billing', intent: 'record-payment' },
  'add-activity': { tab: 'activities', intent: 'log-activity' },
  'view-reports': { tab: 'reports' },
  'view-activities': { tab: 'activities' },
  'view-curriculum': { tab: 'curriculum' },
  'view-cacfp': { tab: 'cacfp' },
  'view-staff': { tab: 'staff' },
};

export function AdminPortal() {
  const { data, isError, refetch } = useDashboard();
  const clear = useSession(state => state.clear);
  // Back from Square's permission page (?square=…) or Stripe's setup pages (?stripe=…): open Billing, where both live.
  const [active, setActive] = useState(() => { const params = new URLSearchParams(window.location.search); return params.has('square') || params.has('stripe') ? 'billing' : 'dashboard'; });
  const [intent, setIntent] = useState<string | null>(null);
  const shopOpen = useShopOpen();
  if (!data) return isError ? <ErrorScreen onRetry={() => void refetch()} onSignOut={clear}/> : <LoadingScreen/>;
  setSiteTimeZone(data.center.timeZone);

  const handleAction = (action: QuickAction) => {
    const target = ACTION_TARGETS[action];
    setActive(target.tab);
    setIntent(target.intent ?? null);
  };

  const overdue = data.invoices.filter(invoice => invoice.status === 'overdue');
  const expiringCredentials = data.staff.flatMap(member => (member.credentials ?? []).filter(credential => daysUntil(credential.expires) <= 30).map(credential => ({ member, credential })));
  const newInquiries = data.enrollments.filter(application => application.status === 'inquiry');
  const notifications: ShellNotification[] = [
    ...overdue.map(invoice => { const child = data.children.find(item => item.id === invoice.childId); return { id: invoice.id, title: 'Payment overdue', detail: `${child ? `${child.firstName} ${child.lastName}` : 'A family'} · ${formatMoney(invoice.amount)} · ${invoice.description}`, tone: 'warning' as const }; }),
    ...expiringCredentials.map(({ member, credential }) => ({ id: `${member.id}-${credential.name}`, title: 'Credential renewal due', detail: `${member.name} — ${credential.name} ${daysUntil(credential.expires) < 0 ? 'has expired' : `expires in ${daysUntil(credential.expires)} days`}`, tone: 'warning' as const })),
    ...newInquiries.map(application => ({ id: application.id, title: 'New enrollment inquiry', detail: `${application.children.map(child => child.name).join(', ')} · ${primaryGuardian(application).name}`, tone: 'info' as const })),
  ];

  const messageBadge = data.stats.unreadMessages;
  const subscription = data.center.subscription;
  // The Subscription tab appears once the center has a plan or the server sells them.
  const nav = navigation
    .filter(item => item.id !== 'subscription' || subscription || data.plansAvailable)
    // The Shop appears only once a Thinkific store is connected.
    .filter(item => item.id !== 'shop' || shopOpen)
    .map(item => item.id === 'communications' && messageBadge ? { ...item, badge: messageBadge }
      : item.id === 'training' && !includes(data, 'training') ? { ...item, tag: 'Pro' } : item);
  const openPlans = () => { setActive('subscription'); setIntent(null); };
  const billingNotice = data.lock
    ? data.lock === 'past_due' ? 'Your Child Care Compass payment is overdue, so your center is read-only for everyone. Pay it to turn changes back on.'
      : data.lock === 'paused' ? 'Your Child Care Compass subscription is paused, so your center is read-only for everyone.'
      : 'Your Child Care Compass subscription has ended, so your center is read-only for everyone. Choose a plan to restart it.'
    : subscription?.status === 'past_due' ? 'Square couldn’t collect this month’s Child Care Compass payment. Pay it soon to keep your center running.'
    : subscription?.setupIssue ? subscription.setupIssue
    : undefined;
  const consumeIntent = () => setIntent(null);

  return <AppShell navigation={nav} active={active} onNavigate={id => { setActive(id); setIntent(null); }} centerName={data.center.name} centerDetail={`${data.center.address} · ${data.center.phone} · License ${data.center.license}`} notifications={notifications} support={data.support}>
    <main className="portal-page admin-page">
      {billingNotice && active !== 'subscription' ? <div className={`billing-banner ${data.lock ? 'locked' : ''}`} role="alert"><AlertTriangle size={17}/><span>{billingNotice}</span><button type="button" className="text-link" onClick={() => { setActive('subscription'); setIntent(null); }}>Open Subscription</button></div> : null}
      {active === 'dashboard' ? <DashboardTab data={data} onAction={handleAction}/> : null}
      {active === 'enrollment' ? <EnrollmentTab data={data}/> : null}
      {active === 'children' ? <ChildrenTab data={data} openAdd={intent === 'add-child'} onAddHandled={consumeIntent}/> : null}
      {active === 'attendance' ? <AttendanceTab data={data}/> : null}
      {active === 'staff' ? <StaffTab data={data}/> : null}
      {active === 'curriculum' ? <CurriculumTab data={data}/> : null}
      {active === 'activities' ? <ActivitiesTab data={data} openLog={intent === 'log-activity'} onLogHandled={consumeIntent}/> : null}
      {active === 'communications' ? <CommunicationsTab data={data}/> : null}
      {active === 'files' ? <FileCabinet data={data} title="Files" subtitle="Share forms, policies, newsletters and records with staff, one classroom, one family, one staff member or everyone at the center."/> : null}
      {active === 'billing' ? <BillingTab data={data} openRecord={intent === 'record-payment'} onRecordHandled={consumeIntent}/> : null}
      {active === 'cacfp' ? <CacfpTab data={data}/> : null}
      {active === 'licensing' ? <LicensingTab data={data} onUpgrade={openPlans}/> : null}
      {active === 'reports' ? <ReportsTab data={data} onUpgrade={openPlans}/> : null}
      {active === 'training' ? <TrainingTab data={data} onUpgrade={openPlans}/> : null}
      {active === 'shop' && shopOpen ? <ShopTab centerName={data.center.name} isAdmin/> : null}
      {active === 'subscription' ? <SubscriptionTab/> : null}
      {active === 'settings' ? <SettingsTab data={data}/> : null}
    </main>
  </AppShell>;
}
