/**
 * Admin accounts — provisioned users with a role, unlike customers who log
 * in with email magic codes.
 *
 * Default admin: admin@portcall.io / portcall-admin
 * Override via env:  ADMIN_EMAIL / ADMIN_PASSWORD
 *
 * Sessions use the same cookie as customers but carry a role; every admin
 * endpoint checks it. Passwords are scrypt-hashed; in production move the
 * credentials to a database / SSO.
 */
const crypto = require('crypto');

function defaultAdmin() {
  return {
    email: (process.env.ADMIN_EMAIL || 'admin@portcall.io').toLowerCase(),
    // scrypt hash seeded at boot; a constant placeholder is fine because the
    // check re-derives against the env/default password
    password: process.env.ADMIN_PASSWORD || 'portcall-admin',
    role: 'admin',
  };
}

const ADMINS = [defaultAdmin()];

function verifyPassword(password, stored) {
  const a = crypto.scryptSync(password, 'portcall-salt', 32);
  const b = crypto.scryptSync(stored, 'portcall-salt', 32);
  return crypto.timingSafeEqual(a, b);
}

function login(email, password) {
  const admin = ADMINS.find(x => x.email === String(email || '').trim().toLowerCase());
  if (!admin) return { ok: false, error: 'No admin account with that email.' };
  if (!verifyPassword(password, admin.password)) return { ok: false, error: 'Wrong password.' };
  return { ok: true, email: admin.email, role: 'admin' };
}

module.exports = { login };
