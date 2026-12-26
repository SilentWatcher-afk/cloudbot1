/**
 * 示例插件 · example
 * ==================================================================
 * 这是给「想写插件的人」看的模板，几乎用到了插件系统的全部能力：
 *
 *   - config        声明配置项，WebUI 会自动生成表单（改完即生效）
 *   - commands      命令：/hello /echo /roll /time /id /count
 *   - onMessage     非命令消息的兜底逻辑：关键词自动回复
 *   - onLoad        插件加载钩子
 *   - ctx.scopedStore  插件私有存储（按插件隔离，支持 TTL）
 *   - ctx.reply()   回复当前会话（自动处理 msg_id / msg_seq）
 *
 * 复制这个目录改名，就是一个新插件。
 */

import { definePlugin } from '../../core/plugin.js';

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/** 解析骰子表达式：支持 "6"、"2d6"、"3d20+2" */
function rollDice(expr = '1d6') {
  const m = String(expr).toLowerCase().match(/^(\d{0,2})d(\d{1,3})(?:\s*([+-])\s*(\d{1,3}))?$/);
  if (!m) {
    const sides = Number(expr);
    if (Number.isInteger(sides) && sides > 0 && sides <= 1000) {
      return { total: 1 + Math.floor(Math.random() * sides), detail: `1d${sides}` };
    }
    return null;
  }
  const count = Math.min(Math.max(Number(m[1] || 1), 1), 20);
  const sides = Math.min(Math.max(Number(m[2]), 2), 1000);
  const mod = m[3] ? Number(m[4]) * (m[3] === '-' ? -1 : 1) : 0;
  const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
  const total = rolls.reduce((a, b) => a + b, 0) + mod;
  const modText = mod ? (mod > 0 ? `+${mod}` : String(mod)) : '';
  return { total, detail: `${count}d${sides}${modText} [${rolls.join(', ')}]` };
}

function formatTime(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).format(date);
}

export default definePlugin({
  name: 'example',
  displayName: '示例插件',
  version: '1.0.0',
  description: '插件开发模板：演示命令、配置、关键词回复与私有存储。包含 /hello /echo /roll /time /id /count。',
  author: 'CloudBot',
  priority: 0,

  /** WebUI 会根据这些字段自动生成配置表单 */
  config: {
    greeting: {
      type: 'string',
      label: '打招呼用语',
      default: '你好',
      placeholder: '你好',
      maxLength: 30,
      help: '/hello 和关键词回复都会用到它',
    },
    replyPrefix: {
      type: 'string',
      label: '回复前缀',
      default: '',
      placeholder: '例如「[Bot] 」',
      maxLength: 20,
      help: '会加在这个插件所有回复的最前面',
    },
    maxEchoLength: {
      type: 'number',
      label: '/echo 最大长度',
      default: 300,
      help: '超出会被截断，避免刷屏',
    },
    enableKeyword: {
      type: 'boolean',
      label: '启用关键词自动回复',
      default: true,
      help: '消息（非命令）包含关键词时自动回复',
    },
    keyword: {
      type: 'string',
      label: '触发关键词',
      default: '你好',
      maxLength: 20,
    },
  },

  commands: [
    {
      name: 'hello',
      alias: ['hi', '嗨'],
      description: '打个招呼',
      usage: '/hello [名字]',
      handler: async (ctx) => {
        const name = ctx.args.join(' ').trim() || ctx.userName || '朋友';
        await ctx.reply(`${ctx.config.replyPrefix}${ctx.config.greeting}，${name}！👋`);
      },
    },
    {
      name: 'echo',
      description: '复读你说的话（测试连通性最快的方式）',
      usage: '/echo <内容>',
      handler: async (ctx) => {
        if (!ctx.rest) return ctx.reply(`用法：${ctx.prefix}echo <内容>`);
        const max = Number(ctx.config.maxEchoLength) || 300;
        const text = ctx.rest.length > max ? `${ctx.rest.slice(0, max)}…（已截断）` : ctx.rest;
        await ctx.reply(`${ctx.config.replyPrefix}${text}`);
      },
    },
    {
      name: 'roll',
      description: '掷骰子',
      usage: '/roll [NdM]  例如 /roll 2d6',
      handler: async (ctx) => {
        const expr = ctx.args[0] || '1d6';
        const result = rollDice(expr);
        if (!result) return ctx.reply(`🎲 表达式看不懂：${expr}\n试试 ${ctx.prefix}roll 2d6`);
        await ctx.reply(`🎲 ${result.detail} = ${result.total}`);
      },
    },
    {
      name: 'time',
      description: '看看服务器现在几点',
      handler: async (ctx) => {
        await ctx.reply(`🕐 服务器时间（UTC+8）：${formatTime()}`);
      },
    },
    {
      name: 'id',
      description: '查看自己的 openid / 群 openid（配置管理员和群白名单时会用到）',
      handler: async (ctx) => {
        await ctx.reply(
          [
            '🪪 会话信息',
            `场景：${ctx.sceneLabel}`,
            `你的 openid：${ctx.userId || '（无）'}`,
            ctx.groupId ? `群 openid：${ctx.groupId}` : '',
            `是否管理员：${ctx.isAdmin ? '是' : '否'}`,
          ].filter(Boolean).join('\n'),
        );
      },
    },
    {
      name: 'count',
      description: '演示插件私有存储：每调用一次 +1',
      handler: async (ctx) => {
        const n = await ctx.scopedStore.incr('calls');
        await ctx.reply(`📊 example 插件已被调用 ${n} 次（计数按插件隔离存储在服务端）`);
      },
    },
    {
      name: 'joke',
      description: '讲个冷笑话（示例：随机内容）',
      handler: async (ctx) => {
        const jokes = [
          '为什么程序员总分不清万圣节和圣诞节？因为 Oct 31 == Dec 25。',
          '我写的最好的代码，是注释。',
          '有个 bug 叫「下个版本修」，它今年三岁了。',
          '产品经理：这个需求很简单。程序员：那你来。',
        ];
        await ctx.reply(`🧊 ${pick(jokes)}`);
      },
    },
  ],

  /** 插件首次被加载时执行（每个实例一次） */
  async onLoad({ plugin }) {
    console.log(`[plugin:${plugin}] 已加载`);
  },

  /** 非命令消息的兜底处理；返回 true 表示「这条我处理了」 */
  async onMessage(ctx) {
    if (!ctx.config.enableKeyword) return false;
    const keyword = String(ctx.config.keyword || '').trim();
    if (!keyword || ctx.command) return false;
    if (!ctx.text.includes(keyword)) return false;

    const name = ctx.userName || '朋友';
    await ctx.reply(`${ctx.config.replyPrefix}${ctx.config.greeting}，${name}！有需要可以发 ${ctx.prefix}help 看看我会什么～`);
    return true;
  },
});
