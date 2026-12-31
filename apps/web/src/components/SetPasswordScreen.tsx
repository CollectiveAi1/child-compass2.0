import { useState, type FormEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import type { AuthLink } from '../lib/authLink';
import { LegalAgreement, LegalLinks } from './Legal';
import { Button, Logo } from './ui';

/** Where an invite or password-reset email lands: choose a password, then straight in. */
export function SetPasswordScreen({ link, onSubmit, onDone }: { link: AuthLink; onSubmit: (accessToken: string, password: string) => Promise<void>; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (link.kind !== 'set-password') return;
    if (password.length < 8) return setState({ busy: false, error: 'Use at least 8 characters for your password.' });
    if (password !== confirm) return setState({ busy: false, error: 'The two passwords do not match.' });
    setState({ busy: true });
    try { await onSubmit(link.accessToken, password); } catch (error) { setState({ busy: false, error: error instanceof Error ? error.message : 'Something went wrong. Please try again.' }); }
  };
  return <main className="login-page set-password-page">
    <section className="login-panel">
      <div className="login-form-card"><Logo/>
        {link.kind === 'error' ? <>
          <h2>This link didn’t work</h2>
          <div className="form-error" role="alert">{link.message}</div>
          <Button className="button-primary login-button" onClick={onDone}>Go to sign in<ArrowRight size={18}/></Button>
        </> : <>
          <p className="eyebrow">{link.purpose === 'invite' ? 'Welcome to Child Care Compass' : 'Password reset'}</p>
          <h2>{link.purpose === 'invite' ? 'Choose your password' : 'Choose a new password'}</h2>
          <form className="stacked-form login-fields" onSubmit={submit}>
            <label>New password<input type="password" autoComplete="new-password" required minLength={8} value={password} onChange={event => setPassword(event.target.value)}/></label>
            <label>Type it again<input type="password" autoComplete="new-password" required value={confirm} onChange={event => setConfirm(event.target.value)}/></label>
            {state.error ? <div className="form-error" role="alert">{state.error}</div> : null}
            {link.purpose === 'invite' ? <LegalAgreement action="signing in"/> : null}
            <Button type="submit" className="button-primary login-button" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save and sign in'}<ArrowRight size={18}/></Button>
          </form>
          <p className="login-switch"><button type="button" className="text-link" onClick={onDone}>Back to sign in</button></p>
        </>}
      </div>
      <LegalLinks/>
    </section>
  </main>;
}
