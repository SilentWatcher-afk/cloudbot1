/**
 * 本地开发服务器
 * ------------------------------------------------------------------
 * 用 Node 原生 http 跑同一个 Worker 逻辑，不需要装 wrangler、不需要 Cloudflare 账号。
 *   npm run dev   ->  http://localhost:8787
 * 数据存在内存里（重启即清空），QQ 推送不会真的发出去（调试台只收集回复）。
 *
 * 想连真实 QQ 平台做联调：npm run dev:worker（wrangler dev），
 * 并在 .dev.vars 里配置 QQ_APP_ID / QQ_BOT_SECRET。
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { setWasmModule } from '../src/core/sandbox.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = await readFile(path.join(root, 'src/webui/index.html'), 'utf8');
const app = createApp({ html });

// Node 里没法 import .wasm，手动编译给沙箱用（Worker 里由 wrangler 的 CompiledWasm 规则做）
const wasmBytes = await readFile(path.join(root, 'src/vendor/quickjs.wasm'));
setWasmModule(await WebAssembly.compile(wasmBytes));

const port = Number(process.env.PORT || 8787);
const env = {
  BOT_NAME: process.env.BOT_NAME || 'CloudBot',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'cloudbot',
  QQ_APP_ID: process.env.QQ_APP_ID || '',
  QQ_BOT_SECRET: process.env.QQ_BOT_SECRET || '',
  SESSION_SECRET: process.env.SESSION_SECRET || 'local-dev-secret',
};

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks);

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
  }

  const request = new Request(`http://${req.headers.host || `localhost:${port}`}${req.url}`, {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
  });

  const pending = [];
  try {
    const response = await app.fetch(request, env, { waitUntil: (p) => pending.push(p) });
    const buffer = Buffer.from(await response.arrayBuffer());
    const outHeaders = {};
    response.headers.forEach((value, key) => { outHeaders[key] = value; });
    res.writeHead(response.status, outHeaders);
    res.end(buffer);
    await Promise.allSettled(pending);
  } catch (err) {
    console.error('[dev-server]', err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(err && err.stack ? err.stack : err));
  }
});

server.listen(port, () => {
  console.log('');
  console.log('  CloudBot 本地预览已启动');
  console.log(`  控制台   http://localhost:${port}`);
  console.log(`  管理密码 ${env.ADMIN_PASSWORD}`);
  console.log('  数据存储 内存（重启即清空）');
  console.log('  按 Ctrl+C 停止');
  console.log('');
});
