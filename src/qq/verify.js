/**
 * 回调签名（Ed25519）
 * ------------------------------------------------------------------
 * QQ 机器人开放平台的回调是加密签名的：
 *   X-Signature-Ed25519   = sign( timestamp + body ) 的 hex
 *   X-Signature-Timestamp = 时间戳字符串
 * 密钥对由「机器人密钥 BotSecret（32 字节）」作为 Ed25519 seed 派生，
 * 所以服务端可以本地推导出公钥做验签，无需额外配置。
 *
 * op=13 是平台对回调地址的校验请求，需要用同一把私钥对
 *   event_ts + plain_token
 * 签名后原样返回。
 */

import * as ed from '@noble/ed25519';

const enc = new TextEncoder();

// 某些运行环境需要显式提供 sha512 的异步实现
if (!ed.etc.sha512Async) {
  ed.etc.sha512Async = async (msg) => new Uint8Array(await crypto.subtle.digest('SHA-512', msg));
}

export function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex) {
  const clean = String(hex || '').replace(/^0x/, '');
  if (clean.length % 2) throw new Error('非法的 hex 字符串');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function seedOf(secret) {
  const seed = enc.encode(String(secret || ''));
  if (seed.length !== 32) return null;
  return seed;
}

/** 校验一次回调请求的签名 */
export async function verifySignature({ secret, timestamp, body, signature }) {
  const seed = seedOf(secret);
  if (!seed) return { ok: false, reason: 'BotSecret（QQ_BOT_SECRET）未配置或长度不是 32 字节' };
  if (!signature || !timestamp) return { ok: false, reason: '缺少签名请求头' };
  try {
    const publicKey = await ed.getPublicKeyAsync(seed);
    const message = enc.encode(`${timestamp}${body}`);
    const ok = await ed.verifyAsync(hexToBytes(signature), message, publicKey);
    return ok ? { ok: true } : { ok: false, reason: '签名不匹配' };
  } catch (err) {
    return { ok: false, reason: `验签异常：${err.message}` };
  }
}

/** 生成 op=13 校验应答 */
export async function buildValidationResponse({ secret, plainToken, eventTs }) {
  const seed = seedOf(secret);
  if (!seed) throw new Error('BotSecret 必须是 32 字节');
  const message = enc.encode(`${eventTs}${plainToken}`);
  const signature = await ed.signAsync(message, seed);
  return { plain_token: plainToken, signature: bytesToHex(signature) };
}
