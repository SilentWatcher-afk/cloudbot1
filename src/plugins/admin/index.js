/**
 * 管理插件 · admin
 * 在聊天里直接管理插件开关与查看运行状态（仅管理员可用）。
 * 管理员名单在 WebUI「设置 → 管理员」里配置，或用 /id 拿到自己的 openid 填进去。
 */

import { definePlugin } from '../../core/plugin.js';

export default definePlugin({
  name: 'admin',
  displayName: '管理工具',
  version: '1.0.0',
  description: '管理员命令：查看/启用/禁用插件、查看运行状态',
  author: 'CloudBot',
  priority: 5,

  commands: [
    {
      name: 'plugins',
      alias: ['插件'],
      description: '查看所有插件及开关状态',
      admin: true,
      handler: async (ctx) => {
        const lines = ['🧩 插件列表'];
        for (const p of ctx.registry.all) {
          lines.push(`${p.enabled ? '🟢' : '⚪️'} ${p.id} v${p.version} — ${p.displayName}`);
        }
        lines.push('', `开关：${ctx.prefix}enable <插件名> / ${ctx.prefix}disable <插件名>`);
        await ctx.reply(lines.join('\n'));
      },
    },
    {
      name: 'enable',
      alias: ['开启'],
      description: '启用插件',
      usage: '/enable <插件名>',
      admin: true,
      handler: async (ctx) => {
        const name = ctx.args[0];
        const plugin = name && ctx.registry.get(name);
        if (!plugin) return ctx.reply(`插件不存在：${name || '（未填写）'}`);
        await ctx.store.setPluginState(plugin.id, { enabled: true });
        await ctx.store.log({ level: 'info', source: 'admin', message: `${ctx.userId} 启用插件 ${plugin.id}` });
        await ctx.reply(`✅ 已启用插件 ${plugin.displayName}（下一条消息生效）`);
      },
    },
    {
      name: 'disable',
      alias: ['关闭'],
      description: '禁用插件',
      usage: '/disable <插件名>',
      admin: true,
      handler: async (ctx) => {
        const name = ctx.args[0];
        const plugin = name && ctx.registry.get(name);
        if (!plugin) return ctx.reply(`插件不存在：${name || '（未填写）'}`);
        await ctx.store.setPluginState(plugin.id, { enabled: false });
        await ctx.store.log({ level: 'info', source: 'admin', message: `${ctx.userId} 禁用插件 ${plugin.id}` });
        await ctx.reply(`🚫 已禁用插件 ${plugin.displayName}（别名同理失效）`);
      },
    },
    {
      name: 'status',
      alias: ['状态'],
      description: '查看机器人运行状态',
      admin: true,
      handler: async (ctx) => {
        const stats = await ctx.store.stats();
        const enabled = ctx.registry.enabled().length;
        const mem = ctx.store.kind === 'd1' ? 'D1 数据库' : '内存（重启丢失）';
        await ctx.reply(
          [
            '📈 CloudBot 运行状态',
            `存储：${mem}`,
            `插件：${enabled}/${ctx.registry.all.length} 启用`,
            `累计消息：${stats.messages || 0}`,
            `累计命令：${stats.commands || 0}`,
            `错误次数：${stats.errors || 0}`,
          ].join('\n'),
        );
      },
    },
  ],
});
