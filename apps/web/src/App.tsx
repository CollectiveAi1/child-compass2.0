import { useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { portalForRole } from '@compass/shared';
import { LoginScreen } from './components/LoginScreen';
import { SetPasswordScreen } from './components/SetPasswordScreen';
import { LoadingScreen } from './components/ui';
import { AdminPortal } from './portals/AdminPortal';
import { TeacherPortal } from './portals/TeacherPortal';
import { ParentPortal } from './portals/ParentPortal';
import { acceptLink, getAuthConfig, login, type LoginResponse } from './lib/api';
import { takeAuthLink, type AuthLink } from './lib/authLink';
import { useSession } from './lib/session';
import { useLiveSync } from './hooks/useCompass';

// Read before the router starts, which would otherwise treat it as a route.
const startupLink = takeAuthLink();

function AuthenticatedApp() {
  const user = useSession(state => state.user)!;
  useLiveSync();
  return <Routes>
    <Route path="/admin" element={user.role === 'admin' ? <AdminPortal/> : <Navigate to={portalForRole(user.role)} replace/>}/>
    <Route path="/teacher" element={user.role === 'teacher' ? <TeacherPortal/> : <Navigate to={portalForRole(user.role)} replace/>}/>
    <Route path="/parent" element={user.role === 'parent' ? <ParentPortal/> : <Navigate to={portalForRole(user.role)} replace/>}/>
    <Route path="*" element={<Navigate to={portalForRole(user.role)} replace/>}/>
  </Routes>;
}

function SignedOut({ onLogin, loading, error }: { onLogin: (email: string, password: string) => Promise<void>; loading: boolean; error: string }) {
  const config = useQuery({ queryKey: ['auth-config'], queryFn: getAuthConfig, staleTime: Infinity });
  if (config.isPending) return <LoadingScreen/>;
  return <LoginScreen onLogin={onLogin} loading={loading} error={error} config={config.data}/>;
}

export function App() {
  const user = useSession(state => state.user); const setSession = useSession(state => state.setSession); const clear = useSession(state => state.clear);
  const client = useQueryClient(); const [loading, setLoading] = useState(false); const [error, setError] = useState('');
  const [link, setLink] = useState<AuthLink | undefined>(startupLink);
  const begin = async (result: LoginResponse) => { setSession(result.token, result.user); await client.invalidateQueries(); };
  const handleLogin = async (email: string, password: string) => { setLoading(true); setError(''); try { await begin(await login(email, password)); } catch (err) { setError(err instanceof Error ? err.message : 'Could not sign in.'); } finally { setLoading(false); } };
  // A link always wins over a saved session: it may be for someone else on this device.
  const handleSetPassword = async (accessToken: string, password: string) => { clear(); client.clear(); await begin(await acceptLink(accessToken, password)); setLink(undefined); };
  if (link) return <SetPasswordScreen link={link} onSubmit={handleSetPassword} onDone={() => setLink(undefined)}/>;
  return <HashRouter>{user ? <AuthenticatedApp/> : <SignedOut onLogin={handleLogin} loading={loading} error={error}/>}</HashRouter>;
}

export default App;
