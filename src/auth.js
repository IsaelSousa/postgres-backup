import crypto from 'node:crypto';
import { config } from './config.js';

const sessions = new Map(); // token -> expiraEm (ms)
export const COOKIE = 'pgb_session';

function sweep() {
  const now = Date.now();
  for (const [token, exp] of sessions) if (exp < now) sessions.delete(token);
}

function equal(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkCredentials(user, password) {
  return equal(user, config.authUser) && equal(password, config.authPassword);
}

export function createSession() {
  sweep();
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, Date.now() + config.sessionTtlHours * 3600000);
  return token;
}

export function destroySession(token) {
  sessions.delete(token);
}

export function isValidSession(token) {
  if (!config.authEnabled) return true;
  const exp = sessions.get(token);
  if (!exp) return false;
  if (exp < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

export function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function setSessionCookie(res, token) {
  const attrs = [
    COOKIE + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + config.sessionTtlHours * 3600,
  ];
  if (config.trustProxy) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

export function requireAuth(req, res, next) {
  if (!config.authEnabled) return next();
  if (isValidSession(readCookie(req, COOKIE))) return next();
  return res.status(401).json({ error: 'Nao autenticado' });
}
