/**
 * 帮助插件 · help
 * 自动读取注册表里的命令，插件增删后菜单自动更新，无需改代码。
 */

import { definePlugin } from '../../core/plugin.js';
import { loadDynamic } from '../../core/dynamic.js';

export default definePlugin({
  name: 'help',
  displayName: '帮助菜单',
  version: '1.0.0',
  description: '列出所有可用命令，支持 /帮助 /menu 等别名',
  author: 'CloudBot',
  priority: 10,

  config: {
    showAdminCommands: { type: 'boolean', label: '对管理员展示管理命令', default: false },
    footer: { type: 'string', label: '菜单底部文案', default: '', maxLength: 60 },
  },

  commands: [
    {
      name: 'help',
      alias: ['帮助', 'menu', '菜单', '?'],
      description: '查看命令列表',
      usage: '/help [命令名]',
      handler: async (ctx) => {
        const prefix = ctx.prefix;

        // /help roll —— 查看单条命令详情
        const target = ctx.args[0];
        if (target) {
          const hit = ctx.registry.findCommand(target.replace(/^[/!]/g, ''));
          if (!hit) return ctx.reply(`没有找到命令 ${target}，发送 ${prefix}help 查看全部命令。`);
          const { command, plugin } = hit;
          return ctx.reply(
            [
              `📖 ${prefix}${command.name} — ${command.description || '暂无说明'}`,
              command.usage ? `用法：${command.usage}` : '',
              command.aliases.length ? `别名：${command.aliases.map((a) => prefix + a).join('、')}` : '',
              `所属插件：${plugin.displayName} v${plugin.version}`,
            ].filter(Boolean).join('\n'),
          );
        }

        // 全量菜单，按插件分组
        const groups = new Map();
        for (const plugin of ctx.registry.enabled()) {
          const cmds = plugin.commands.filter((c) => !c.hidden && (!c.admin || (ctx.isAdmin && ctx.config.showAdminCommands)));
          if (!cmds.length) continue;
          groups.set(plugin.displayName, cmds);
        }

        // 网页上创建的热加载插件（命令型）也并入菜单
        const dyn = (await loadDynamic(ctx.store)).filter((d) => d && d.enabled && d.match && d.match.type === 'command');
        if (dyn.length) {
          groups.set('自定义插件', dyn.map((d) => ({ name: d.match.command, description: d.name })));
        }

        const lines = [`📚 ${ctx.settings.botName || 'CloudBot'} 命令菜单`, ''];
        for (const [pluginName, cmds] of groups) {
          lines.push(`【${pluginName}】`);
          for (const c of cmds) {
            lines.push(`${prefix}${c.name}${c.description ? ` — ${c.description}` : ''}`);
          }
          lines.push('');
        }
        lines.push(`${prefix}help <命令> 查看详情${ctx.config.footer ? ` · ${ctx.config.footer}` : ''}`);
        await ctx.reply(lines.join('\n').trim());
      },
    },
  ],
});
