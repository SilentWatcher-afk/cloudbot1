/**
 * 控制台登录会话
 * ------------------------------------------------------------------
 * 极简无状态会话：Cookie 里放 payload + HMAC-SHA256 签名，
 * Worker 侧不需要任何会话存储，天然多实例一致。
 */

const enc = new TextEncoder();
const COOKIE = 'cb_session';
const TTL = 7 * 24 * 3600; // 7 天

function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function secretOf(env) {
  return env.SESSION_SECRET || env.ADMIN_PASSWORD || 'cloudbot-local-dev-secret';
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return b64url(new Uint8Array(sig));
}

export async function createSession(env, user = 'admin') {
  const payload = b64url(enc.encode(JSON.stringify({ u: user, exp: Math.floor(Date.now() / 1000) + TTL })));
  const sig = await hmac(secretOf(env), payload);
  return `${payload}.${sig}`;
}

export async function verifySession(env, token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expect = await hmac(secretOf(env), payload);
  if (sig !== expect) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(unb64url(payload)));
    if (!data.exp || data.exp * 1000 < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function readCookie(request, name = COOKIE) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function sessionCookie(token, url) {
  const secure = url && url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL}${secure}`;
}

export function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function requireAuth(request, env) {
  const token = readCookie(request);
  return verifySession(env, token);
}

/** 登录密码：优先 ADMIN_PASSWORD，未配置时使用默认口令并给出提示 */
export function adminPassword(env) {
  return env.ADMIN_PASSWORD || 'cloudbot';
}

export function usingDefaultPassword(env) {
  return !env.ADMIN_PASSWORD;
}
