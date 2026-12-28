import { IdentityError, type Identity } from './identity';

// Test helpers shared by the API test files. Not part of the server bundle.

// Supabase Auth stand-in: invites create unconfirmed people with a link token;
// accepting sets the password and confirms them.
export function fakeIdentity() {
  const people = new Map<string, { id: string; email: string; password?: string; token: string }>();
  const sent: { kind: 'invite' | 'reset'; email: string; redirectTo: string }[] = [];
  let next = 1;
  const byEmail = (email: string) => [...people.values()].find(person => person.email === email.toLowerCase());
  const identity: Identity = {
    async signIn(email, password) {
      const person = byEmail(email);
      if (!person) return { ok: false, reason: 'invalid' };
      if (!person.password) return { ok: false, reason: 'unconfirmed' };
      return person.password === password ? { ok: true, user: { id: person.id, email: person.email } } : { ok: false, reason: 'invalid' };
    },
    async userForToken(token) {
      const person = [...people.values()].find(item => item.token === token);
      return person && { id: person.id, email: person.email };
    },
    async setPassword(token, password) {
      const person = [...people.values()].find(item => item.token === token);
      if (!person) throw new IdentityError('This link has expired.', 401, 'link_expired');
      person.password = password;
    },
    async sendPasswordReset(email, redirectTo) { if (byEmail(email)) sent.push({ kind: 'reset', email, redirectTo }); },
    async invite(email, redirectTo, _name) {
      let person = byEmail(email);
      if (person?.password) throw new IdentityError('That email already has an account.', 409, 'email_exists');
      if (!person) {
        person = { id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`, email: email.toLowerCase(), token: `link-token-for-${email}-${next}` };
        next += 1;
        people.set(person.id, person);
      }
      sent.push({ kind: 'invite', email, redirectTo });
      return person.id;
    },
    async findByEmail(email) {
      const person = byEmail(email.trim());
      return person && { id: person.id, email: person.email, confirmed: Boolean(person.password) };
    },
    async changeEmail(authUserId, email, _confirmed) {
      const person = people.get(authUserId);
      if (!person) throw new Error('No such account');
      const taken = byEmail(email.trim());
      if (taken && taken.id !== authUserId) throw new IdentityError('That email already has a Child Care Compass account.', 409, 'email_exists');
      person.email = email.trim().toLowerCase();
    },
  };
  const linkFor = (email: string) => byEmail(email)!.token;
  return { identity, sent, linkFor };
}

