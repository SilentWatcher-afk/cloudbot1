/**
 * 控制台 API（/api/*）
 * ------------------------------------------------------------------
 * 全部走 Cookie 会话鉴权，只有 /api/health 与 /api/auth/login 是公开的。
 */

import {
  adminPassword,
  clearCookie,
  createSession,
  readCookie,
  requireAuth,
  sessionCookie,
  usingDefaultPassword,
} from '../core/auth.js';
import { loadRegistry } from '../core/registry.js';
import { DEFAULT_SETTINGS, isAdmin, loadSettings, normalizeSettings } from '../core/settings.js';
import { coerceConfig, describePlugin, validateConfig } from '../core/plugin.js';
import { processEvent } from '../core/dispatcher.js';
import { buildContext } from '../core/context.js';
import { describeTrigger, loadDynamic, matchDefinition, normalizeDefinition, runDefinition, saveDynamic } from '../core/dynamic.js';
import { contextPayload, runJsPlugin } from '../core/sandbox.js';
import { QQBot } from '../qq/api.js';
import { clearCredentials, CRED_APP_ID, CRED_SECRET, maskAppId, resolveCredentials, saveCredentials } from '../qq/credentials.js';

// Workers 里模块作用域拿到的 Date.now() 可能为 0，所以启动时间在首个请求时惰性确定
let START = 0;
const startedAt = () => {
  if (!START) START = Date.now();
  return START;
};

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

const fail = (message, status = 400) => json({ ok: false, error: message }, status);

async function body(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export async function handleApi(request, env, ctxStore) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const seg = path.split('/').filter(Boolean); // ['api', ...]
  const method = request.method.toUpperCase();
  const store = ctxStore;
  const sub = seg.slice(1);

  // ---------------------------------------------------------------- 公开
  if (sub[0] === 'health') {
    return json({ ok: true, uptime: Math.max(0, Math.floor((Date.now() - startedAt()) / 1000)), store: store.kind });
  }

  if (sub[0] === 'auth' && sub[1] === 'login' && method === 'POST') {
    const { password } = await body(request);
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const key = `login:fail:${ip}`;
    const fails = Number((await store.kvGet(key)) || 0);
    if (fails >= 8) return fail('尝试次数过多，请 10 分钟后再试', 429);

    if (String(password || '') !== adminPassword(env)) {
      await store.kvSet(key, fails + 1, 600);
      await store.log({ level: 'warn', source: 'auth', message: `控制台登录失败（${ip}）` });
      return fail('密码不正确', 401);
    }
    await store.kvDelete(key);
    const token = await createSession(env, 'admin');
    await store.log({ level: 'info', source: 'auth', message: `控制台登录成功（${ip}）` });
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, url) });
  }

  // ---------------------------------------------------------------- 鉴权
  const session = await requireAuth(request, env);
  if (!session) return fail('未登录或会话已过期', 401);

  if (sub[0] === 'auth' && sub[1] === 'logout') {
    return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
  }
  if (sub[0] === 'auth' && sub[1] === 'me') {
    return json({ ok: true, user: session.u, defaultPassword: usingDefaultPassword(env) });
  }

  // ---------------------------------------------------------------- 概览
  if (sub[0] === 'overview' && method === 'GET') {
    const settings = await loadSettings(store, env);
    const registry = await loadRegistry(store);
    const stats = await store.stats();
    const logs = await store.logs(8);
    const creds = await resolveCredentials(store, env);
    const bot = new QQBot(env, store, creds);

    const enabled = registry.enabled().length;
    return json({
      ok: true,
      bot: {
        name: settings.botName,
        appId: maskAppId(creds.appId),
        configured: bot.configured,
        credentialSource: creds.source,
        webhookPath: '/webhook',
        host: url.host,
        store: store.kind,
        defaultPassword: usingDefaultPassword(env),
        hasAI: Boolean(env.AI),
      },
      stats: {
        messages: stats.messages || 0,
        commands: stats.commands || 0,
        errors: stats.errors || 0,
        webhooks: stats.webhooks || 0,
      },
      plugins: { total: registry.all.length, enabled },
      checklist: [
        { id: 'env', label: '配置 QQ 凭证（AppID + Secret）', done: bot.configured },
        { id: 'db', label: '绑定 D1 数据库（数据持久化）', done: store.kind === 'd1' },
        { id: 'password', label: '修改控制台默认密码', done: !usingDefaultPassword(env) },
        { id: 'plugins', label: '至少启用一个插件', done: enabled > 0 },
        { id: 'traffic', label: '收到第一条 QQ 消息', done: (stats.messages || 0) > 0 },
      ],
      recent: logs,
    });
  }

  // ---------------------------------------------------------------- 插件
  if (sub[0] === 'plugins') {
    const registry = await loadRegistry(store);

    if (!sub[1] && method === 'GET') {
      return json({
        ok: true,
        store: store.kind,
        plugins: registry.all.map((p) => describePlugin(p, { enabled: p.enabled, config: p.config })),
        optional: (registry.optional || []).map((p) => ({
          ...describePlugin(p, { enabled: false, config: p.config }),
          installed: false,
        })),
      });
    }

    const name = sub[1];
    const action = sub[2];
    if (!name) return fail('缺少插件名', 400);

    // 可选插件的安装 / 卸载（不改代码，只改数据库标记）
    if (action === 'install' && method === 'POST') {
      const target = (registry.optional || []).find((p) => p.id === name);
      if (!target) return fail('该插件不需要安装或已经安装过', 404);
      await store.setSetting(`plugin:${name}:installed`, 'true');
      await store.log({ level: 'info', source: 'console', message: `安装插件 ${name}` });
      return json({ ok: true, installed: true });
    }

    if (action === 'uninstall' && method === 'POST') {
      const target = registry.get(name);
      if (!target || !target.optional) return fail('该插件不是可选插件', 404);
      await store.setSetting(`plugin:${name}:installed`, '');
      await store.log({ level: 'info', source: 'console', message: `卸载插件 ${name}` });
      return json({ ok: true, installed: false });
    }

    if (action === 'toggle' && method === 'POST') {
      const plugin = registry.get(name);
      if (!plugin) return fail(`插件不存在：${name}`, 404);
      const { enabled } = await body(request);
      const next = await store.setPluginState(name, { enabled: !!enabled, config: plugin.config });
      await store.log({ level: 'info', source: 'console', message: `${enabled ? '启用' : '禁用'}插件 ${name}` });
      return json({ ok: true, enabled: next.enabled });
    }

    if (action === 'config' && method === 'POST') {
      const plugin = registry.get(name);
      if (!plugin) return fail(`插件不存在：${name}`, 404);
      const payload = await body(request);
      const { value, errors } = validateConfig(plugin.configSchema, payload.config || payload || {});
      if (errors.length) return json({ ok: false, error: errors.join('；'), errors }, 400);
      await store.setPluginState(name, { enabled: plugin.enabled, config: value });
      await store.log({ level: 'info', source: 'console', message: `更新插件配置 ${name}` });
      return json({ ok: true, config: value });
    }

    if (action === 'reset' && method === 'POST') {
      const plugin = registry.get(name);
      if (!plugin) return fail(`插件不存在：${name}`, 404);
      await store.setPluginState(name, { enabled: plugin.enabled, config: {} });
      await store.log({ level: 'info', source: 'console', message: `恢复插件默认配置 ${name}` });
      return json({ ok: true, config: coerceConfig(plugin.configSchema, {}) });
    }

    if (action === 'source' && method === 'GET') {
      const plugin = registry.get(name);
      if (!plugin) return fail(`插件不存在：${name}`, 404);
      return json({ ok: true, path: `src/plugins/${name}/index.js`, plugin: describePlugin(plugin, { enabled: plugin.enabled, config: plugin.config }) });
    }

    return fail('未知的插件操作', 404);
  }

  // ---------------------------------------------------------------- 设置
  if (sub[0] === 'settings') {
    if (method === 'GET') {
      const settings = await loadSettings(store, env);
      return json({ ok: true, settings, defaultPassword: usingDefaultPassword(env) });
    }
    if (method === 'POST') {
      const payload = await body(request);
      const incoming = payload.settings || payload || {};
      const normalized = normalizeSettings(incoming);
      // 只写本次提交的字段，避免局部更新把其它设置重置成默认值
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (!(key in incoming)) continue;
        const value = normalized[key];
        await store.setSetting(key, typeof value === 'boolean' ? String(value) : value);
      }
      await store.log({ level: 'info', source: 'console', message: '更新全局设置' });
      const settings = await loadSettings(store, env);
      return json({ ok: true, settings });
    }
  }

  // ---------------------------------------------------------------- 日志
  if (sub[0] === 'logs') {
    if (method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 100);
      return json({ ok: true, logs: await store.logs(limit) });
    }
    if (method === 'DELETE' || (method === 'POST' && sub[1] === 'clear')) {
      await store.clearLogs();
      return json({ ok: true });
    }
  }

  // ---------------------------------------------------------------- 自定义插件
  if (sub[0] === 'dynamic') {
    const list = await loadDynamic(store);

    if (sub.length === 1 && method === 'GET') {
      return json({
        ok: true,
        plugins: list.map((d) => ({ ...d, trigger: describeTrigger(d) })),
      });
    }

    if (sub.length === 1 && method === 'POST') {
      const payload = await body(request);
      const { def, errors } = normalizeDefinition(payload.plugin || payload || {});
      if (errors.length) return json({ ok: false, error: errors.join('；'), errors }, 400);
      const idx = list.findIndex((x) => x && x.id === def.id);
      if (idx >= 0) list[idx] = def;
      else list.push(def);
      await saveDynamic(store, list);
      await store.log({ level: 'info', source: 'console', message: `${idx >= 0 ? '更新' : '新建'}自定义插件 ${def.id}` });
      return json({ ok: true, created: idx < 0, plugin: { ...def, trigger: describeTrigger(def) } });
    }

    if (sub[1] === 'test' && method === 'POST') {
      const payload = await body(request);
      const { def, errors } = normalizeDefinition(payload.plugin || {});
      if (errors.length) return json({ ok: false, error: errors.join('；'), errors }, 400);

      const settings = await loadSettings(store, env);
      const registry = await loadRegistry(store);
      const text = String(payload.text || '').trim() || (def.match.type === 'command' ? `/${def.match.command} 测试` : '这是一条测试消息');
      const scene = payload.scene === 'c2c' ? 'c2c' : 'group';
      const d = scene === 'group'
        ? { id: 'dyn_test', content: ` ${text}`, group_openid: 'SIM_GROUP_90001', author: { member_openid: 'SIM_USER_10001', username: '调试用户' } }
        : { id: 'dyn_test', content: text, author: { user_openid: 'SIM_USER_10001', username: '调试用户' } };
      const event = { op: 0, id: 'evt_dyn_test', t: scene === 'group' ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE', d };
      const ctx = buildContext({ event, bot: new QQBot(env, store, await resolveCredentials(store, env)), store, settings, registry, env });
      ctx.isAdmin = isAdmin(settings, ctx.userId);

      if (def.kind === 'js') {
        const js = await runJsPlugin(def.source, contextPayload(ctx), { name: def.id });
        return json({
          ok: true,
          matched: true,
          js: true,
          preview: { replies: js.replies, logs: js.logs, error: js.error },
          trigger: describeTrigger(def),
        });
      }

      const hit = matchDefinition(def, ctx);
      const result = hit.matched ? await runDefinition(def, ctx, { args: hit.args, dryRun: true }) : { replies: [] };
      return json({ ok: true, matched: hit.matched, args: hit.args || [], preview: result, trigger: describeTrigger(def) });
    }

    const id = sub[1];
    if (id && sub[2] === 'toggle' && method === 'POST') {
      const idx = list.findIndex((x) => x && x.id === id);
      if (idx < 0) return fail(`热加载插件不存在：${id}`, 404);
      const { enabled } = await body(request);
      list[idx].enabled = !!enabled;
      await saveDynamic(store, list);
      await store.log({ level: 'info', source: 'console', message: `${enabled ? '启用' : '禁用'}热加载插件 ${id}` });
      return json({ ok: true, enabled: list[idx].enabled });
    }

    if (id && method === 'DELETE') {
      const next = list.filter((x) => !x || x.id !== id);
      if (next.length === list.length) return fail(`热加载插件不存在：${id}`, 404);
      await saveDynamic(store, next);
      await store.log({ level: 'info', source: 'console', message: `删除热加载插件 ${id}` });
      return json({ ok: true });
    }

    return fail('未知的热加载插件操作', 404);
  }

  // ---------------------------------------------------------------- QQ 凭证
  if (sub[0] === 'qq' && sub[1] === 'credentials') {
    const envLocked = Boolean(env.QQ_APP_ID && env.QQ_BOT_SECRET);

    if (method === 'GET') {
      const creds = await resolveCredentials(store, env);
      return json({
        ok: true,
        appId: maskAppId(creds.appId),
        hasSecret: Boolean(creds.secret),
        source: creds.source,
        envLocked,
      });
    }

    if (method === 'POST') {
      if (envLocked) {
        return fail('已通过环境变量配置凭证，网页配置不会生效；请先移除 QQ_APP_ID / QQ_BOT_SECRET', 409);
      }
      const payload = await body(request);
      const prevAppId = (await store.getSetting(CRED_APP_ID, '')) || '';
      const prevSecret = (await store.getSetting(CRED_SECRET, '')) || '';
      const appId = String(payload.appId || '').trim() || prevAppId;
      const secret = String(payload.secret || '').trim() || prevSecret;
      const errors = [];
      if (!/^\d{5,12}$/.test(appId)) errors.push('AppID 应为 5-12 位数字');
      if (secret.length !== 32) errors.push('BotSecret 必须是 32 个字符，否则回调验签会失败');
      if (errors.length) return json({ ok: false, error: errors.join('；'), errors }, 400);
      await saveCredentials(store, { appId, secret });
      await store.log({ level: 'info', source: 'console', message: '更新 QQ 凭证（保存在数据库）' });
      return json({ ok: true, appId: maskAppId(appId), hasSecret: true, source: 'db', envLocked });
    }

    if (method === 'DELETE') {
      await clearCredentials(store);
      await store.log({ level: 'warn', source: 'console', message: '清除数据库中的 QQ 凭证' });
      return json({ ok: true, source: envLocked ? 'env' : 'none' });
    }

    return fail('未知的凭证操作', 404);
  }

  // ---------------------------------------------------------------- QQ 连通性测试
  if (sub[0] === 'qq' && sub[1] === 'test' && method === 'POST') {
    const creds = await resolveCredentials(store, env);
    const bot = new QQBot(env, store, creds);
    if (!bot.configured) return fail('未配置 QQ_APP_ID / QQ_BOT_SECRET');
    try {
      const me = await bot.me();
      await store.log({ level: 'info', source: 'console', message: 'QQ 凭证测试通过' });
      return json({ ok: true, bot: me });
    } catch (err) {
      await store.log({ level: 'error', source: 'console', message: `QQ 凭证测试失败：${err.message}` });
      return fail(err.message, 502);
    }
  }

  // ---------------------------------------------------------------- 调试台
  if (sub[0] === 'playground' && method === 'POST') {
    const payload = await body(request);
    const text = String(payload.text || '').trim();
    if (!text) return fail('请输入要模拟的消息');
    const scene = payload.scene === 'c2c' ? 'c2c' : 'group';
    const userId = String(payload.user || 'SIM_USER_10001');
    const id = `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const d = scene === 'group'
      ? {
          id,
          content: ` ${text}`,
          group_openid: 'SIM_GROUP_90001',
          author: { member_openid: userId, username: '调试用户' },
          timestamp: new Date().toISOString(),
        }
      : {
          id,
          content: text,
          author: { user_openid: userId, username: '调试用户' },
          timestamp: new Date().toISOString(),
        };
    const event = {
      op: 0,
      id: `evt_${id}`,
      t: scene === 'group' ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE',
      d,
    };

    const collector = [];
    const bot = new QQBot(env, store, await resolveCredentials(store, env));
    const started = Date.now();
    const result = await processEvent({ env, store, bot, event, collector, source: 'playground' });
    return json({
      ok: true,
      replies: collector,
      result: {
        handled: result.handled,
        plugin: result.plugin,
        command: result.command,
        denied: result.denied || false,
        skipped: result.skipped || null,
        error: result.error || null,
        cost: Date.now() - started,
      },
    });
  }

  return fail('接口不存在', 404);
}
