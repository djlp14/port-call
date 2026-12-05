/**
 * Email login ("magic code") + sessions.
 *
 * Flow: POST /api/auth/request { email } → 6-digit code (emailed in
 * production; returned in the response in demo mode) → POST /api/auth/verify
 * { email, code } → sets an HttpOnly session cookie.
 *
 * Login codes and sessions are persisted to data/auth.json so a server
 * restart doesn't log everyone out. In production, swap `sendCode` for a
 * real email provider (SendGrid, SES, Postmark…).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SESSION_TTL_MS = 30 * 86400e3;   // 30 days
const CODE_TTL_MS = 15 * 60e3;         // 15 minutes

let db = { codes: {}, sessions: {} };
try {
  db = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
} catch { /* first run */ }

function persist() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(db));
}

/** In production: send the code by email. Demo: logged + shown in UI. */
function sendCode(email, code) {
  console.log(`[auth] login code for ${email}: ${code}`);
}

function requestCode(email) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  db.codes[email.toLowerCase()] = {
    code,
    expiresAt: Date.now() + CODE_TTL_MS,
    attempts: 0,
  };
  persist();
  sendCode(email, code);
  // `code` is included for demo deployments (no mail server configured);
  // the server strips it when running in email mode.
  return { sent: true, expiresAt: db.codes[email.toLowerCase()].expiresAt, code };
}

function verifyCode(email, code) {
  const key = email.toLowerCase();
  const rec = db.codes[key];
  if (!rec) return { ok: false, error: 'No login code was requested for this email. Request a new one.' };
  if (Date.now() > rec.expiresAt) {
    delete db.codes[key];
    persist();
    return { ok: false, error: 'The code expired — request a new one.' };
  }
  if (rec.attempts >= 5) {
    delete db.codes[key];
    persist();
    return { ok: false, error: 'Too many wrong attempts — request a new code.' };
  }
  if (rec.code !== String(code).trim()) {
    rec.attempts += 1;
    persist();
    return { ok: false, error: 'That code is not right. Check the 6 digits and try again.' };
  }
  delete db.codes[key];
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { email: key, role: 'customer', createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS };
  persist();
  return { ok: true, token };
}

/** Admin login — same session store, different role. */
function adminLogin(email, role) {
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { email: String(email).toLowerCase(), role: role || 'admin', createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS };
  persist();
  return token;
}

function sessionFromRequest(req) {
  const cookies = req.headers.cookie || '';
  const m = cookies.match(/(?:^|;\s*)pc_session=([\w]+)/);
  if (!m) return null;
  const s = db.sessions[m[1]];
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    delete db.sessions[m[1]];
    persist();
    return null;
  }
  return s;
}

function sessionCookie(token) {
  return `pc_session=${token}; HttpOnly; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; SameSite=Lax`;
}

function clearCookie() {
  return 'pc_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax';
}

/** session helpers used by admin routes */
function requireAdmin(req) {
  const s = sessionFromRequest(req);
  if (!s || s.role !== 'admin') return null;
  return s;
}

function logout(token) {
  if (token && db.sessions[token]) {
    delete db.sessions[token];
    persist();
  }
}

/** expose whether this deployment emails codes or shows them (demo mode) */
function mode() {
  return process.env.SMTP_URL || process.env.SENDGRID_API_KEY ? 'email' : 'demo';
}

module.exports = { requestCode, verifyCode, adminLogin, sessionFromRequest, sessionCookie, clearCookie, requireAdmin, logout, mode };
