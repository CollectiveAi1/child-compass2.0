import { useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, ArrowRight, Building2, GraduationCap, Heart, LockKeyhole, Sparkles } from 'lucide-react';
import type { AuthConfig, PlanOffer, Role } from '@compass/shared';
import { formatMoney } from '@compass/shared';
import { forgotPassword, openCenter } from '../lib/api';
import { Button, Logo, spring } from './ui';

const roles = [
  { role: 'admin' as const, title: 'Admin', name: 'Sarah Johnson · Director', email: 'admin@compass.demo', note: 'Dashboard, enrollment, billing, CACFP & reports', icon: Building2, tone: 'blue' },
  { role: 'teacher' as const, title: 'Teacher', name: 'Jordan Ellis', email: 'teacher@compass.demo', note: 'Living dashboard, attendance & quick logs', icon: GraduationCap, tone: 'mint' },
  { role: 'parent' as const, title: 'Parent', name: 'Alex Morgan', email: 'parent@compass.demo', note: 'Daily stories, messages & family billing', icon: Heart, tone: 'pink' },
];

const DEMO_ONLY: AuthConfig = { demo: true, password: false, signup: false };
type View = 'demo' | 'signin' | 'forgot' | 'signup' | 'plans';

const failure = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

export function LoginScreen({ onLogin, loading, error, config = DEMO_ONLY }: { onLogin: (email: string, password: string) => Promise<void>; loading: boolean; error: string; config?: AuthConfig }) {
  const [view, setView] = useState<View>(config.password ? 'signin' : 'demo');
  // Real accounts come first whenever they are on; the demo stays one click away.
  return <main className="login-page">
    <div className="login-doodle doodle-one">✦</div><div className="login-doodle doodle-two">⌁</div><div className="login-doodle doodle-three">♡</div>
    <section className="login-story">
      <Logo />
      <div className="login-copy"><p className="eyebrow"><Sparkles size={15} /> A calmer kind of child care software</p><h1>Guiding growth.<br/><em>Every step.</em></h1><p>One nurturing place for center teams to move faster—and families to feel closer.</p></div>
      <div className="login-illustration" aria-label="A playful path connecting school and home"><span className="sun-shape">☀</span><div className="little-school"><i/><i/><b>Bright<br/>Path</b></div><div className="path-line"/><div className="little-home"><span>♡</span></div><div className="tiny-tree">♧</div></div>
      <p className="trust-note"><LockKeyhole size={14} /> Private by design · Built for real child care days</p>
    </section>
    <section className="login-panel">
      {!config.demo && !config.password ? <div className="login-form-card"><p className="eyebrow">Almost ready</p><h2>Sign-in is being set up</h2><p className="muted">Your center’s accounts aren’t switched on yet. Please check back soon.</p></div> : null}
      {view === 'demo' && config.demo ? <DemoPicker onLogin={onLogin} loading={loading} error={error} onSignIn={config.password ? () => setView('signin') : undefined}/> : null}
      {view === 'signin' ? <PasswordSignIn onLogin={onLogin} loading={loading} error={error} onForgot={() => setView('forgot')} onSignup={config.signup ? () => setView('signup') : undefined} onPlans={config.plans?.length ? () => setView('plans') : undefined} onDemo={config.demo ? () => setView('demo') : undefined}/> : null}
      {view === 'plans' && config.plans?.length ? <Plans plans={config.plans} onBack={() => setView('signin')}/> : null}
      {view === 'forgot' ? <ForgotPassword onBack={() => setView('signin')}/> : null}
      {view === 'signup' ? <OpenCenter onBack={() => setView('signin')}/> : null}
    </section>
  </main>;
}

function DemoPicker({ onLogin, loading, error, onSignIn }: { onLogin: (email: string, password: string) => Promise<void>; loading: boolean; error: string; onSignIn?: () => void }) {
  const [selected, setSelected] = useState<Role>('teacher');
  const current = roles.find(item => item.role === selected)!;
  return <div className="login-form-card"><p className="eyebrow">Welcome to the demo</p><h2>Choose your view</h2><p className="muted">Each portal is fully connected to the same center.</p>
    <div className="role-picker">
      {roles.map(({ role, title, name, note, icon: Icon, tone }) => <motion.button key={role} aria-label={`${title} — ${note}`} className={`role-option ${selected === role ? 'selected' : ''} role-${tone}`} onClick={() => setSelected(role)} whileTap={{ scale: .97 }} transition={spring}>
        <span className="role-icon"><Icon size={21}/></span><span><b>{title}</b><small>{name}</small></span><span className="radio-dot"/>
      </motion.button>)}
    </div>
    {error ? <div className="form-error" role="alert">{error}</div> : null}
    <Button className="button-primary login-button" disabled={loading} onClick={() => onLogin(current.email, 'demo123')}>{loading ? 'Opening your portal…' : `Enter ${current.title} Portal`}<ArrowRight size={18}/></Button>
    <div className="demo-key"><span>Demo access</span><code>{current.email}</code><code>demo123</code></div>
    {onSignIn ? <p className="login-switch"><button type="button" className="text-link" onClick={onSignIn}>Sign in to your center instead</button></p> : null}
  </div>;
}

function PasswordSignIn({ onLogin, loading, error, onForgot, onSignup, onPlans, onDemo }: { onLogin: (email: string, password: string) => Promise<void>; loading: boolean; error: string; onForgot: () => void; onSignup?: () => void; onPlans?: () => void; onDemo?: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const submit = (event: FormEvent) => { event.preventDefault(); void onLogin(email.trim(), password); };
  return <div className="login-form-card"><p className="eyebrow">Welcome back</p><h2>Sign in</h2><p className="muted">Use the email your center invited you with.</p>
    <form className="stacked-form login-fields" onSubmit={submit}>
      <label>Email<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)}/></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)}/></label>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <Button type="submit" className="button-primary login-button" disabled={loading}>{loading ? 'Signing in…' : 'Sign in'}<ArrowRight size={18}/></Button>
    </form>
    <p className="login-switch"><button type="button" className="text-link" onClick={onForgot}>Forgot your password?</button></p>
    {onSignup ? <p className="login-switch">New to Child Care Compass? <button type="button" className="text-link" onClick={onSignup}>Set up your center</button></p> : null}
    {onPlans && !onSignup ? <p className="login-switch">New to Child Care Compass? <button type="button" className="text-link" onClick={onPlans}>See plans and subscribe</button></p> : null}
    {onDemo ? <p className="login-switch"><button type="button" className="text-link" onClick={onDemo}>Try the demo</button></p> : null}
  </div>;
}

function ForgotPassword({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setState({ busy: true });
    try { setState({ busy: false, done: (await forgotPassword(email.trim())).message }); } catch (error) { setState({ busy: false, error: failure(error) }); }
  };
  return <div className="login-form-card"><p className="eyebrow">Password help</p><h2>Reset your password</h2><p className="muted">We’ll email you a link to choose a new one.</p>
    {state.done ? <div className="form-success" role="status">{state.done}</div> : <form className="stacked-form login-fields" onSubmit={submit}>
      <label>Email<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)}/></label>
      {state.error ? <div className="form-error" role="alert">{state.error}</div> : null}
      <Button type="submit" className="button-primary login-button" disabled={state.busy}>{state.busy ? 'Sending…' : 'Email me a reset link'}</Button>
    </form>}
    <p className="login-switch"><button type="button" className="text-link" onClick={onBack}><ArrowLeft size={14}/> Back to sign in</button></p>
  </div>;
}

function OpenCenter({ onBack }: { onBack: () => void }) {
  const [form, setForm] = useState({ centerName: '', name: '', email: '' });
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setState({ busy: true });
    try { setState({ busy: false, done: (await openCenter(form.centerName.trim(), form.name.trim(), form.email.trim())).message }); } catch (error) { setState({ busy: false, error: failure(error) }); }
  };
  return <div className="login-form-card"><p className="eyebrow">Get started</p><h2>Set up your center</h2><p className="muted">You’ll be the center director. We’ll email you a link to choose your password.</p>
    {state.done ? <div className="form-success" role="status">{state.done}</div> : <form className="stacked-form login-fields" onSubmit={submit}>
      <label>Center name<input required minLength={2} maxLength={100} value={form.centerName} onChange={event => setForm({ ...form, centerName: event.target.value })}/></label>
      <label>Your name<input required autoComplete="name" maxLength={80} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })}/></label>
      <label>Your email<input type="email" autoComplete="email" required maxLength={120} value={form.email} onChange={event => setForm({ ...form, email: event.target.value })}/></label>
      {state.error ? <div className="form-error" role="alert">{state.error}</div> : null}
      <Button type="submit" className="button-primary login-button" disabled={state.busy}>{state.busy ? 'Setting up…' : 'Create my center'}<ArrowRight size={18}/></Button>
    </form>}
    <p className="login-switch"><button type="button" className="text-link" onClick={onBack}><ArrowLeft size={14}/> Back to sign in</button></p>
  </div>;
}

/** The plans for sale, each opening Square's checkout. Square's payment opens the center and emails its login. */
function Plans({ plans, onBack }: { plans: PlanOffer[]; onBack: () => void }) {
  return <div className="login-form-card"><p className="eyebrow">Plans</p><h2>Start your center</h2><p className="muted">Subscribe on Square’s secure checkout. Once your payment goes through we email you a link to set your password and sign in.</p>
    <div className="login-plans">{plans.map(plan => <a key={plan.id} className="login-plan" href={plan.checkoutUrl} target="_blank" rel="noreferrer">
      <strong>{plan.name}</strong><span>{formatMoney(plan.monthlyPrice)}/month · up to {plan.childLimit} children</span><small>{plan.features.slice(1, 4).join(' · ')}</small>
    </a>)}</div>
    <p className="login-switch"><button type="button" className="text-link" onClick={onBack}><ArrowLeft size={14}/> Back to sign in</button></p>
  </div>;
}
