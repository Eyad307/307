// Minimal email/password auth: scrypt hashes, random session tokens stored as SHA-256 hashes.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 30 * 24 * 3600 * 1000;
const COOKIE = 'x3o7a_session';

export function createAuth(db) {
  const insertUser = db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)');
  const findUserByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const findSession = db.prepare(`
    SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');

  const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

  async function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = await scrypt(password, salt, 64);
    return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
  }

  async function verifyPassword(password, stored) {
    const [, saltHex, keyHex] = stored.split('$');
    const expected = Buffer.from(keyHex, 'hex');
    const key = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
    return crypto.timingSafeEqual(key, expected);
  }

  function issueSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    insertSession.run(sha256(token), userId, Date.now() + SESSION_MS);
    return token;
  }

  async function signup(email, password) {
    const normalized = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw httpError(400, 'البريد الإلكتروني غير صالح');
    if (typeof password !== 'string' || password.length < 8) throw httpError(400, 'كلمة المرور يجب أن تكون 8 أحرف على الأقل');
    if (findUserByEmail.get(normalized)) throw httpError(409, 'هذا البريد مسجل مسبقًا');
    const id = crypto.randomUUID();
    insertUser.run(id, normalized, await hashPassword(password), new Date().toISOString());
    return { user: { id, email: normalized }, token: issueSession(id) };
  }

  async function login(email, password) {
    const normalized = String(email || '').trim().toLowerCase();
    const row = findUserByEmail.get(normalized);
    // Always run a hash comparison so timing does not reveal which emails exist.
    const ok = row
      ? await verifyPassword(String(password || ''), row.password_hash)
      : (await hashPassword('dummy-password-for-timing'), false);
    if (!ok) throw httpError(401, 'البريد أو كلمة المرور غير صحيحة');
    return { user: { id: row.id, email: row.email }, token: issueSession(row.id) };
  }

  function userFromToken(token) {
    if (!token) return null;
    return findSession.get(sha256(token), Date.now()) || null;
  }

  function logout(token) {
    if (token) deleteSession.run(sha256(token));
  }

  // Express middleware: requires a valid session cookie.
  function requireUser(req, res, next) {
    const user = userFromToken(parseCookies(req.headers.cookie)[COOKIE]);
    if (!user) return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً' });
    req.user = user;
    next();
  }

  return { signup, login, logout, requireUser, COOKIE, SESSION_MS };
}

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = safeDecode(part.slice(i + 1).trim());
  }
  return out;
}

// A malformed percent-encoding in a client-supplied cookie must be treated as "no value", not a server error.
export function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return null; }
}
