// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginScreen } from './LoginScreen';
import { startSignup } from '../lib/api';

vi.mock('../lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('../lib/api')>()), startSignup: vi.fn() }));

afterEach(cleanup);

describe('LoginScreen', () => {
  it('offers three distinguishable demo roles and submits the selected identity', async () => {
    const onLogin = vi.fn().mockResolvedValue(undefined);
    render(<LoginScreen onLogin={onLogin} loading={false} error="" />);
    expect(screen.getByRole('button', { name: /^admin —/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^teacher —/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^parent —/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^teacher —/i }));
    await userEvent.click(screen.getByRole('button', { name: /enter teacher portal/i }));
    expect(onLogin).toHaveBeenCalledWith('teacher@compass.demo', 'demo123');
  });
});

describe('LoginScreen with real accounts', () => {
  it('signs in with an email and password, and offers reset and center setup', async () => {
    const onLogin = vi.fn().mockResolvedValue(undefined);
    render(<LoginScreen onLogin={onLogin} loading={false} error="" config={{ demo: false, password: true, signup: true }} />);
    expect(screen.queryByRole('button', { name: /^teacher —/i })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/email/i), 'rae@oak.test');
    await userEvent.type(screen.getByLabelText(/password/i), 'correct horse');
    await userEvent.click(screen.getByRole('button', { name: /^sign in/i }));
    expect(onLogin).toHaveBeenCalledWith('rae@oak.test', 'correct horse');
    expect(screen.getByRole('button', { name: /forgot your password/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^sign up$/i }));
    expect(screen.getByRole('heading', { name: /set up your center/i })).toBeInTheDocument();
  });

  it('hides Sign up when no way to sign up is open', () => {
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" config={{ demo: true, password: true, signup: false }} />);
    expect(screen.queryByRole('button', { name: /^sign up$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try the demo/i })).toBeInTheDocument();
  });

  it('sends new centers to Square’s checkout when plans are for sale', async () => {
    const plans = [{ id: 'essentials' as const, name: 'Essentials', monthlyPrice: 8900, childLimit: 75, features: ['Up to 75 enrolled children', 'Core center tools'], checkoutUrl: 'https://square.link/u/essentials' }];
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" config={{ demo: false, password: true, signup: false, plans }} />);
    await userEvent.click(screen.getByRole('button', { name: /^sign up$/i }));
    expect(screen.getByRole('link', { name: /Essentials/ })).toHaveAttribute('href', 'https://square.link/u/essentials');
  });

  const subscribe = [
    { id: 'essentials' as const, name: 'Essentials', monthlyPrice: 9900, childLimit: 75, features: ['Up to 75 enrolled children', 'Core tools', 'Parent communication'] },
    { id: 'professional' as const, name: 'Professional', monthlyPrice: 17900, childLimit: 200, features: ['Up to 200 enrolled children', 'All Essentials features', 'Advanced reporting'] },
  ];

  it('signs a new center up on the spot and sends it to Square’s checkout for the plan it picked', async () => {
    vi.mocked(startSignup).mockResolvedValue({ url: 'https://square.link/u/pro-checkout' });
    const navigate = vi.fn();
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" navigate={navigate} config={{ demo: false, password: true, signup: false, subscribe }} />);
    await userEvent.click(screen.getByRole('button', { name: /^sign up$/i }));
    expect(screen.getByRole('radio', { name: /^Essentials/ })).toBeChecked();
    expect(screen.getByRole('button', { name: /continue to payment · \$99\.00\/month/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /^Professional/ }));
    await userEvent.type(screen.getByLabelText(/center name/i), 'Sunny Days Learning');
    await userEvent.type(screen.getByLabelText(/your name/i), 'Ada Lane');
    await userEvent.type(screen.getByLabelText(/your email/i), 'ada@sunny.test');
    await userEvent.click(screen.getByRole('button', { name: /continue to payment · \$179\.00\/month/i }));
    expect(startSignup).toHaveBeenCalledWith({ plan: 'professional', centerName: 'Sunny Days Learning', name: 'Ada Lane', email: 'ada@sunny.test' });
    expect(navigate).toHaveBeenCalledWith('https://square.link/u/pro-checkout');
  });

  it('links the Terms and Privacy pages from sign-in, and names them on the sign-up form', async () => {
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" config={{ demo: false, password: true, signup: false, subscribe }} />);
    const legal = screen.getByRole('navigation', { name: /legal/i });
    expect(within(legal).getByRole('link', { name: /terms of service/i })).toHaveAttribute('href', '/terms');
    expect(within(legal).getByRole('link', { name: /privacy policy/i })).toHaveAttribute('href', '/privacy');
    await userEvent.click(screen.getByRole('button', { name: /^sign up$/i }));
    expect(screen.getByText(/by signing up, you agree to the/i)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /terms of service/i })).toHaveLength(2);
  });

  it('shows why a sign-up was turned away and stays on the form', async () => {
    vi.mocked(startSignup).mockRejectedValue(new Error('That email already has a Child Care Compass account. Sign in instead, or sign up with another email.'));
    const navigate = vi.fn();
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" navigate={navigate} config={{ demo: false, password: true, signup: false, subscribe }} />);
    await userEvent.click(screen.getByRole('button', { name: /^sign up$/i }));
    await userEvent.type(screen.getByLabelText(/center name/i), 'Oak Tree');
    await userEvent.type(screen.getByLabelText(/your name/i), 'Rae');
    await userEvent.type(screen.getByLabelText(/your email/i), 'rae@oak.test');
    await userEvent.click(screen.getByRole('button', { name: /continue to payment/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already has a Child Care Compass account/);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('tells a director back from Square’s checkout that their login is on its way', () => {
    window.history.pushState({}, '', '/?subscribed=1');
    try {
      render(<LoginScreen onLogin={vi.fn()} loading={false} error="" config={{ demo: false, password: true, signup: false, subscribe }} />);
      expect(screen.getByRole('status')).toHaveTextContent(/email you a link to set your password/i);
    } finally { window.history.pushState({}, '', '/'); }
  });
});
