/**
 * Worker 应用装配
 * ------------------------------------------------------------------
 * 把 WebUI、控制台 API、QQ 回调三块路由拼在一起。
 * 不依赖任何构建步骤：index.html 通过 wrangler 的 Text 规则内联。
 */

import { createStore } from './core/store.js';
import { handleApi } from './webui/api.js';
import { handleWebhook } from './qq/webhook.js';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
};

export function createApp({ html }) {
  return {
    async fetch(request, env = {}, ctx = {}) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: SECURITY_HEADERS });
      }

      // ---- QQ 回调 ----
      if (path === '/webhook' || path === '/qq/webhook') {
        const { response, pending } = await handleWebhook(request, env);
        if (pending) {
          if (typeof ctx.waitUntil === 'function') ctx.waitUntil(pending);
          else await pending;
        }
        return response;
      }

      // ---- 控制台 API ----
      if (path.startsWith('/api/')) {
        const response = await handleApi(request, env, createStore(env));
        for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
        return response;
      }

      // ---- WebUI ----
      if (path === '/' || path === '/ui' || path === '/index.html') {
        return new Response(html, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
          },
        });
      }

      if (path === '/favicon.ico') return new Response(null, { status: 204 });

      if (path === '/health') {
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ ok: false, error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS },
      });
    },

    /**
     * 定时任务钩子（默认不启用）。
     * 想用就在 wrangler.toml 里加：
     *   [triggers]
     *   crons = ["0 9 * * *"]
     * 然后在下面按需扩展，比如每天早报、定时清理。
     */
    async scheduled(event, env = {}, ctx = {}) {
      const store = createStore(env);
      await store.log({ level: 'info', source: 'cron', message: `定时任务触发：${event.cron || 'manual'}` });
      await store.bumpStat('cron');
    },
  };
}
