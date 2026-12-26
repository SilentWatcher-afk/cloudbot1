/**
 * 自定义插件宿主
 * ------------------------------------------------------------------
 * 它本身是一个普通的内置插件，负责执行「网页上创建的插件」，有两种：
 *
 *   1. 规则插件（kind: 'rule'）—— 命令/关键词/正则 → 文本/随机/HTTP/远程
 *   2. 代码插件（kind: 'js'）  —— 你在网页上写的 JS，跑在 QuickJS 沙箱里
 *
 * 两者都存在数据库里，保存后下一条消息立即生效，不需要重新部署。
 * priority 设为 -5：静态插件（example / ai-chat / mc-whitelist）先有机会处理。
 */

import { definePlugin } from '../../core/plugin.js';
import { loadDynamic, matchDefinition, runDefinition } from '../../core/dynamic.js';
import { contextPayload, runJsPlugin } from '../../core/sandbox.js';

export default definePlugin({
  name: 'dynamic',
  displayName: '自定义插件',
  version: '1.1.0',
  description: '执行网页上创建/上传的插件：规则插件与 JS 代码插件，保存即生效',
  author: 'CloudBot',
  priority: -5,

  config: {
    enabled: { type: 'boolean', label: '启用自定义插件', default: true, help: '关闭后网页上创建的插件都不再响应' },
    replyOnError: { type: 'boolean', label: '出错时提示', default: false, help: '接口失败或代码报错时是否在会话里提示' },
  },

  async onMessage(ctx) {
    if (ctx.config.enabled === false) return false;

    const list = await loadDynamic(ctx.store);
    const rules = list.filter((d) => d && d.enabled);
    if (!rules.length) return false;

    for (const def of rules) {
      const options = def.options || {};
      if (!(options.scenes || []).includes(ctx.scene)) continue;
      if (options.adminOnly && !ctx.isAdmin) continue;

      // ---------------------------------------------------------- 代码插件
      if (def.kind === 'js') {
        const cooldown = Number(options.cooldown) || 0;
        const cdKey = `dyn:cd:${def.id}:${ctx.userId || 'anon'}`;
        if (cooldown > 0) {
          if (await ctx.store.kvGet(cdKey)) continue;
          await ctx.store.kvSet(cdKey, '1', cooldown);
        }

        const started = Date.now();
        const result = await runJsPlugin(def.source, contextPayload(ctx), { name: def.id });

        for (const line of result.logs) {
          await ctx.store.log({ level: 'info', source: `dyn:${def.id}`, message: `[log] ${line}` });
        }

        if (result.error) {
          await ctx.store.log({ level: 'error', source: `dyn:${def.id}`, message: result.error });
          if (ctx.config.replyOnError) {
            await ctx.reply(`⚠️ 「${def.name}」出错：${result.error}`.slice(0, 220));
            return true;
          }
          continue;
        }

        if (!result.replies.length) continue;

        for (const text of result.replies) await ctx.reply(text);
        await ctx.store.log({
          level: 'info',
          source: `dyn:${def.id}`,
          message: `执行代码插件「${def.name}」← ${ctx.userName || ctx.userId} ${Date.now() - started}ms`,
        });
        return true;
      }

      // ---------------------------------------------------------- 规则插件
      const hit = matchDefinition(def, ctx);
      if (!hit.matched) continue;

      const cooldown = Number(options.cooldown) || 0;
      const cdKey = `dyn:cd:${def.id}:${ctx.userId || 'anon'}`;
      if (cooldown > 0) {
        if (await ctx.store.kvGet(cdKey)) continue;
        await ctx.store.kvSet(cdKey, '1', cooldown);
      }

      const started = Date.now();
      const result = await runDefinition(def, ctx, { args: hit.args });

      if (result.error) {
        await ctx.store.log({ level: 'error', source: `dyn:${def.id}`, message: result.error });
        if (ctx.config.replyOnError) await ctx.reply(`⚠️ 「${def.name}」执行失败：${result.error}`.slice(0, 200));
        return true;
      }

      if (!result.replies.length) continue;

      for (const text of result.replies) {
        await ctx.reply(text);
      }
      await ctx.store.log({
        level: 'info',
        source: `dyn:${def.id}`,
        message: `命中规则「${def.name}」← ${ctx.userName || ctx.userId} ${Date.now() - started}ms`,
      });
      return true;
    }

    return false;
  },
});
