// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginScreen } from './LoginScreen';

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
    expect(screen.getByRole('button', { name: /set up your center/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try the demo/i })).not.toBeInTheDocument();
  });

  it('hides center setup when signup is closed', () => {
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" config={{ demo: true, password: true, signup: false }} />);
    expect(screen.queryByRole('button', { name: /set up your center/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try the demo/i })).toBeInTheDocument();
  });

  it('sends new centers to Square’s checkout when plans are for sale', async () => {
    const plans = [{ id: 'essentials' as const, name: 'Essentials', monthlyPrice: 8900, childLimit: 75, features: ['Up to 75 enrolled children', 'Core center tools'], checkoutUrl: 'https://square.link/u/essentials' }];
    render(<LoginScreen onLogin={vi.fn()} loading={false} error="" config={{ demo: false, password: true, signup: false, plans }} />);
    await userEvent.click(screen.getByRole('button', { name: /see plans and subscribe/i }));
    expect(screen.getByRole('link', { name: /Essentials/ })).toHaveAttribute('href', 'https://square.link/u/essentials');
  });
});
