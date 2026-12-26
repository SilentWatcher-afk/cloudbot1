/**
 * AI 聊天插件 · ai-chat
 * ------------------------------------------------------------------
 * 两种后端，插件配置里切换（默认 auto）：
 *   - workers-ai：用 Cloudflare Workers AI（在 wrangler.toml 里加 [ai] binding = "AI"）
 *   - openai    ：任何 OpenAI 兼容接口（自建代理 / 硅基流动 / DeepSeek …）
 * auto 会优先用 Workers AI，没有 binding 时退回 openai 配置。
 *
 * 这个插件同时演示了：多轮对话记忆（scopedStore + TTL）、外部 HTTP 调用、
 * 以及「没有配置好时给出可操作的提示」这种良好降级。
 */

import { definePlugin } from '../../core/plugin.js';

const HISTORY_TTL = 30 * 60; // 30 分钟
const MAX_TURNS = 6;

export default definePlugin({
  name: 'ai-chat',
  displayName: 'AI 聊天',
  version: '1.0.0',
  description: '接入大模型聊天，支持多轮上下文、Workers AI / OpenAI 兼容接口',
  author: 'CloudBot',
  priority: 1,

  config: {
    provider: {
      type: 'select',
      label: '后端',
      default: 'auto',
      options: [
        { label: '自动（优先 Workers AI）', value: 'auto' },
        { label: 'Workers AI', value: 'workers-ai' },
        { label: 'OpenAI 兼容接口', value: 'openai' },
      ],
    },
    model: {
      type: 'string',
      label: '模型',
      default: '@cf/meta/llama-3.1-8b-instruct',
      help: 'Workers AI 例：@cf/meta/llama-3.1-8b-instruct；OpenAI 例：gpt-4o-mini',
    },
    apiBase: {
      type: 'string',
      label: 'OpenAI 兼容接口地址',
      default: 'https://api.openai.com/v1',
      help: '以 /v1 结尾，会自动拼接 /chat/completions',
    },
    apiKey: {
      type: 'string',
      label: 'API Key',
      default: '',
      help: '仅存于服务端数据库；建议改用 Worker secret',
    },
    systemPrompt: {
      type: 'string',
      label: '人设 / 系统提示词',
      default: '你是一个 QQ 群里的助手，回答简短、口语化，不要使用 Markdown 语法。',
      maxLength: 500,
    },
    maxTokens: { type: 'number', label: '最大回复 tokens', default: 400 },
    autoReply: {
      type: 'boolean',
      label: '自动回复 @ 消息',
      default: false,
      help: '开启后，群里 @机器人 且不是命令的消息会直接交给 AI',
    },
    historyTurns: { type: 'number', label: '记忆轮数', default: 3, help: '0 = 不记忆上下文' },
  },

  commands: [
    {
      name: 'ai',
      alias: ['问', 'chat', 'ask'],
      description: '向 AI 提问',
      usage: '/ai <问题>',
      cooldown: 2,
      handler: async (ctx) => {
        const prompt = ctx.rest.trim();
        if (!prompt) return ctx.reply(`用法：${ctx.prefix}ai <你的问题>`);
        if (prompt === 'reset' || prompt === '重置') {
          await ctx.scopedStore.del(historyKey(ctx));
          return ctx.reply('🧠 上下文已清空');
        }
        try {
          const answer = await askAI(ctx, prompt);
          await ctx.reply(answer);
        } catch (err) {
          await ctx.reply(`⚠️ AI 调用失败：${err.message}`);
        }
      },
    },
    {
      name: 'ai-reset',
      alias: ['重置对话'],
      description: '清空 AI 对话记忆',
      hidden: true,
      handler: async (ctx) => {
        await ctx.scopedStore.del(historyKey(ctx));
        await ctx.reply('🧠 上下文已清空');
      },
    },
  ],

  async onMessage(ctx) {
    if (!ctx.config.autoReply || ctx.command) return false;
    if (!ctx.text || ctx.text.length < 1) return false;
    // 群里只有 @ 机器人才会收到事件，这里直接交给 AI
    try {
      const answer = await askAI(ctx, ctx.text);
      await ctx.reply(answer);
      return true;
    } catch {
      return false; // 失败就交给别的插件，不打断
    }
  },
});

function historyKey(ctx) {
  return `history:${ctx.groupId || ctx.userId}`;
}

async function askAI(ctx, prompt) {
  const cfg = ctx.config;
  const provider = resolveProvider(ctx, cfg);
  const turns = Math.max(0, Math.min(Number(cfg.historyTurns) || 0, 10));
  const key = historyKey(ctx);
  const history = turns ? await ctx.scopedStore.json(key, []) : [];

  const messages = [
    ...(cfg.systemPrompt ? [{ role: 'system', content: cfg.systemPrompt }] : []),
    ...history.slice(-turns * 2),
    { role: 'user', content: prompt },
  ];

  let answer;
  if (provider === 'workers-ai') {
    const ai = ctx.env && ctx.env.AI;
    if (!ai) throw new Error('未绑定 Workers AI，请在 wrangler.toml 添加 [ai] binding = "AI"');
    const res = await ai.run(cfg.model || '@cf/meta/llama-3.1-8b-instruct', {
      messages,
      max_tokens: Number(cfg.maxTokens) || 400,
    });
    answer = res.response || res.result?.response || '';
  } else {
    const apiKey = cfg.apiKey || (ctx.env && ctx.env.OPENAI_API_KEY) || '';
    if (!apiKey) throw new Error('未配置 API Key（插件配置或 Worker secret OPENAI_API_KEY）');
    const base = String(cfg.apiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: cfg.model || 'gpt-4o-mini',
        messages,
        max_tokens: Number(cfg.maxTokens) || 400,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
    answer = data.choices?.[0]?.message?.content || '';
  }

  answer = String(answer).trim();
  if (!answer) throw new Error('模型返回了空内容');
  answer = answer.replace(/\*\*/g, '').replace(/^#+\s*/gm, '').slice(0, 1500);

  if (turns) {
    const next = [...history, { role: 'user', content: prompt }, { role: 'assistant', content: answer }];
    await ctx.scopedStore.setJson(key, next.slice(-(turns * 2 + 2)), HISTORY_TTL);
  }
  return answer;
}

function resolveProvider(ctx, cfg) {
  if (cfg.provider === 'workers-ai') return 'workers-ai';
  if (cfg.provider === 'openai') return 'openai';
  return ctx.env && ctx.env.AI ? 'workers-ai' : 'openai';
}
