/** Links to the Terms of Service and Privacy Policy pages (apps/web/public/terms.html and privacy.html). */

/** Opens in a new tab, so a half-filled form isn't lost. */
const legalLink = (href: string, label: string) => <a href={href} target="_blank" rel="noopener">{label}</a>;

export function LegalLinks() {
  return <nav className="login-legal" aria-label="Legal">{legalLink('/terms', 'Terms of Service')}<span aria-hidden="true">·</span>{legalLink('/privacy', 'Privacy Policy')}</nav>;
}

/** The line above a sign-up or first-sign-in button that names both pages. */
export function LegalAgreement({ action }: { action: string }) {
  return <p className="signup-agreement">By {action}, you agree to the {legalLink('/terms', 'Terms of Service')} and {legalLink('/privacy', 'Privacy Policy')}.</p>;
}
