/**
 * 事件分发器
 * ------------------------------------------------------------------
 * 处理顺序：
 *   1. 去重（QQ 回调失败会重试）
 *   2. 场景过滤（群白名单 / 是否允许私聊）
 *   3. 限流
 *   4. 命令匹配（/cmd args）→ 权限 → 冷却 → handler
 *   5. 非命令消息 → 按 priority 依次询问插件 onMessage
 *   6. 非消息事件（入群、加好友…）→ onEvent
 */

import { buildContext, isMessageEvent } from './context.js';
import { loadRegistry } from './registry.js';
import { isAdmin, loadSettings, parseList } from './settings.js';

const LOADED = '__CLOUDBOT_LOADED_PLUGINS__';

async function ensureLoaded(registry, { store, settings, env }) {
  if (!globalThis[LOADED]) globalThis[LOADED] = new Set();
  for (const plugin of registry.all) {
    if (!plugin.onLoad || globalThis[LOADED].has(plugin.id)) continue;
    try {
      await plugin.onLoad({ store, settings, env, plugin: plugin.id });
      globalThis[LOADED].add(plugin.id);
    } catch (err) {
      await store.log({ level: 'error', source: plugin.id, message: `onLoad 失败：${err.message}` });
    }
  }
}

/** 简易滑动窗口限流：key = rl:{userId}:{分钟} */
async function hitRateLimit(store, userId, limit) {
  if (!limit || limit <= 0 || !userId) return false;
  const minute = Math.floor(Date.now() / 60000);
  const key = `rl:${userId}:${minute}`;
  const cur = Number((await store.kvGet(key)) || 0);
  await store.kvSet(key, cur + 1, 120);
  return cur >= limit;
}

export async function processEvent({ env = {}, store, bot, event, collector = null, source = 'webhook' }) {
  const settings = await loadSettings(store, env);
  const registry = await loadRegistry(store);
  await ensureLoaded(registry, { store, settings, env });

  const eventName = event.t || '';
  const base = { eventName, handled: false, plugin: null, command: null, replies: collector || [] };

  // 1. 去重
  const dedupeKey = `seen:${event.id || (event.d && event.d.id) || ''}`;
  if (source === 'webhook' && (event.id || (event.d && event.d.id))) {
    const seen = await store.kvGet(dedupeKey);
    if (seen) return { ...base, skipped: 'duplicate' };
    await store.kvSet(dedupeKey, '1', 300);
  }

  // 2/3. 非消息事件
  if (!isMessageEvent(eventName)) {
    await store.log({ level: 'info', source: 'event', message: `收到事件 ${eventName}` });
    for (const plugin of registry.enabled()) {
      if (!plugin.onEvent) continue;
      const ctx = buildContext({ event, bot, store, settings, registry, env, collector });
      try {
        await plugin.onEvent(ctx.fork(plugin), eventName);
        base.handled = true;
      } catch (err) {
        await store.log({ level: 'error', source: plugin.id, message: `onEvent(${eventName}) 异常：${err.message}` });
      }
    }
    return base;
  }

  // 场景过滤
  const d = event.d || {};
  const scene = eventName === 'GROUP_AT_MESSAGE_CREATE' ? 'group' : eventName === 'C2C_MESSAGE_CREATE' ? 'c2c' : 'channel';
  if (scene === 'c2c' && settings.enableC2C === false) return { ...base, skipped: 'c2c-disabled' };
  if (scene === 'group') {
    const allow = parseList(settings.allowGroups);
    if (allow.length && !allow.includes(d.group_openid)) return { ...base, skipped: 'group-not-allowed' };
  }

  const ctx = buildContext({ event, bot, store, settings, registry, env, collector });
  ctx.isAdmin = isAdmin(settings, ctx.userId);

  const who = `${ctx.userName || ctx.userId || '未知'}@${ctx.sceneLabel}`;
  const preview = ctx.text.slice(0, 60);

  if (source !== 'playground' && await hitRateLimit(store, ctx.userId, settings.rateLimit)) {
    await store.log({ level: 'warn', source: 'rate-limit', message: `${who} 触发限流，消息：${preview}` });
    return { ...base, skipped: 'rate-limited' };
  }

  if (source !== 'playground') await store.bumpStat('messages');

  // 4. 命令
  const found = ctx.command ? registry.findCommand(ctx.command) : null;
  const hit = found && found.plugin.enabled ? found : null;
  if (hit) {
    const { plugin, command } = hit;
    if (command.admin && !ctx.isAdmin) {
      await ctx.reply('🔒 这个命令仅管理员可用。');
      await store.log({ level: 'warn', source: plugin.id, message: `${who} 尝试执行管理员命令 /${command.name}` });
      return { ...base, handled: true, plugin: plugin.id, command: command.name, denied: true };
    }
    if (command.cooldown > 0) {
      const cdKey = `cd:${plugin.id}:${command.name}:${ctx.userId}`;
      if (await store.kvGet(cdKey)) {
        await store.log({ level: 'info', source: plugin.id, message: `/${command.name} 冷却中（${who}）` });
        return { ...base, skipped: 'cooldown' };
      }
      await store.kvSet(cdKey, '1', command.cooldown);
    }

    const started = Date.now();
    try {
      await command.handler(ctx.fork(plugin));
      const cost = Date.now() - started;
      await store.bumpStat('commands');
      await store.log({ level: 'info', source: plugin.id, message: `/${command.name} ← ${who} ${cost}ms` });
      return { ...base, handled: true, plugin: plugin.id, command: command.name, cost };
    } catch (err) {
      await store.bumpStat('errors');
      await store.log({ level: 'error', source: plugin.id, message: `/${command.name} 异常：${err.message}` });
      if (settings.replyOnError) await ctx.reply(`⚠️ 命令执行出错：${err.message}`.slice(0, 200));
      return { ...base, handled: true, plugin: plugin.id, command: command.name, error: err.message };
    }
  }

  // 5. 兜底 onMessage
  const hooks = registry.enabled().filter((p) => p.onMessage).sort((a, b) => b.priority - a.priority);
  for (const plugin of hooks) {
    try {
      const child = ctx.fork(plugin);
      const claimed = await plugin.onMessage(child);
      if (claimed === true) {
        await store.log({ level: 'info', source: plugin.id, message: `onMessage 命中 ← ${who} ${preview}` });
        return { ...base, handled: true, plugin: plugin.id };
      }
    } catch (err) {
      await store.bumpStat('errors');
      await store.log({ level: 'error', source: plugin.id, message: `onMessage 异常：${err.message}` });
    }
  }

  // 6. 未知命令：任何场景都要回一句，否则用户会觉得机器人"卡住了"
  if (ctx.command && !hit) {
    try {
      await ctx.reply(`❓ 没有这个命令：${ctx.prefix}${ctx.command}\n发送 ${ctx.prefix}help 查看我能做什么。`);
    } catch (err) {
      await store.log({ level: 'error', source: 'dispatcher', message: `未知命令提示发送失败：${err.message}` });
    }
    await store.log({ level: 'info', source: 'dispatcher', message: `未知命令 ${ctx.prefix}${ctx.command} ← ${who}` });
    return { ...base, handled: true, skipped: 'unknown-command' };
  }

  return base;
}
