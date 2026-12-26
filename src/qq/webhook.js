/**
 * Webhook 入口
 * ------------------------------------------------------------------
 * 返回 { response, pending }：response 立刻回给 QQ，
 * pending 交给 waitUntil 在后台跑插件逻辑，避免 3 秒超时重推。
 */

import { buildValidationResponse, verifySignature } from './verify.js';
import { createStore } from '../core/store.js';
import { QQBot } from './api.js';
import { resolveCredentials } from './credentials.js';
import { processEvent } from '../core/dispatcher.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

export async function handleWebhook(request, env = {}) {
  if (request.method !== 'POST') {
    return { response: json({ error: 'method not allowed' }, 405), pending: null };
  }

  const raw = await request.text();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { response: json({ error: 'invalid json' }, 400), pending: null };
  }

  const store = createStore(env);
  const creds = await resolveCredentials(store, env);
  const secret = creds.secret;
  const signature = request.headers.get('x-signature-ed25519') || '';
  const timestamp = request.headers.get('x-signature-timestamp') || '';

  // ---- 回调地址校验（op 13）----
  if (payload.op === 13) {
    const d = payload.d || {};
    try {
      const data = await buildValidationResponse({ secret, plainToken: d.plain_token, eventTs: d.event_ts });
      await store.log({ level: 'info', source: 'webhook', message: '通过回调地址校验（op 13）' });
      return { response: json(data), pending: null };
    } catch (err) {
      await store.log({ level: 'error', source: 'webhook', message: `回调校验失败：${err.message}` });
      return { response: json({ error: err.message }, 500), pending: null };
    }
  }

  // ---- 普通事件：验签 ----
  const verified = await verifySignature({ secret, timestamp, body: raw, signature });
  const skip = env.SKIP_SIGNATURE_CHECK === 'true';
  if (!verified.ok) {
    await store.log({ level: 'warn', source: 'webhook', message: `验签失败：${verified.reason}${skip ? '（已按 SKIP_SIGNATURE_CHECK 放行）' : ''}` });
    if (!skip) return { response: json({ error: 'invalid signature', reason: verified.reason }, 401), pending: null };
  }

  if (payload.op !== 0 || !payload.t) {
    return { response: json({ op: 12 }), pending: null };
  }

  const bot = new QQBot(env, store, creds);
  const pending = (async () => {
    try {
      await store.bumpStat('webhooks');
      const result = await processEvent({ env, store, bot, event: payload, source: 'webhook' });
      if (result.error) {
        await store.log({ level: 'warn', source: 'dispatcher', message: `事件 ${payload.t} 处理出错：${result.error}` });
      }
    } catch (err) {
      await store.bumpStat('errors');
      await store.log({ level: 'error', source: 'dispatcher', message: `事件 ${payload.t} 处理异常：${err.message}` });
    }
  })();

  return { response: json({ op: 12 }), pending };
}
