/**
 * 消息上下文（ctx）
 * ------------------------------------------------------------------
 * 插件拿到的是「一次会话」的视图：文本、参数、发送者、回复能力，
 * 以及该插件专属的配置与存储命名空间。
 */

import { prefixes } from './settings.js';

const MENTION_RE = /<@!?\d+>/g;
const MAX_LEN = 1800;

/** 四种消息事件的统一抽象 */
export function describeMessage(eventName, d = {}) {
  switch (eventName) {
    case 'C2C_MESSAGE_CREATE':
      return {
        scene: 'c2c',
        sceneLabel: '私聊',
        target: d.author?.user_openid || d.author?.id,
        userId: d.author?.user_openid || d.author?.id,
        userName: d.author?.username || '',
        groupId: '',
      };
    case 'GROUP_AT_MESSAGE_CREATE':
      return {
        scene: 'group',
        sceneLabel: '群聊',
        target: d.group_openid,
        userId: d.author?.member_openid || d.author?.id,
        userName: d.author?.username || '',
        groupId: d.group_openid,
      };
    case 'AT_MESSAGE_CREATE':
      return {
        scene: 'channel',
        sceneLabel: '频道',
        target: d.channel_id,
        userId: d.author?.id,
        userName: d.author?.username || '',
        groupId: d.guild_id,
      };
    case 'DIRECT_MESSAGE_CREATE':
      return {
        scene: 'dm',
        sceneLabel: '频道私信',
        target: d.guild_id,
        userId: d.author?.id,
        userName: d.author?.username || '',
        groupId: d.guild_id,
      };
    default:
      return null;
  }
}

export function cleanText(raw) {
  return String(raw ?? '')
    .replace(MENTION_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isMessageEvent(name) {
  return ['C2C_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE', 'AT_MESSAGE_CREATE', 'DIRECT_MESSAGE_CREATE'].includes(name);
}

/**
 * @param {object} opts
 * @param {object} opts.event     原始事件 {op, t, d, id}
 * @param {object} opts.bot       QQBot 客户端
 * @param {object} opts.store     存储
 * @param {object} opts.settings  全局设置
 * @param {object} opts.registry  插件注册表
 * @param {Array}  opts.collector 调试模式下收集回复（不发真实请求）
 */
export function buildContext({ event, bot, store, settings, registry, env = {}, collector = null }) {
  const d = event.d || {};
  const info = describeMessage(event.t, d);
  const text = cleanText(d.content);
  const prefixList = prefixes(settings);

  let command = null;
  let args = [];
  let rest = '';
  for (const p of prefixList) {
    if (text.startsWith(p) && text.length > p.length) {
      const body = text.slice(p.length).trim();
      const parts = body.split(/\s+/);
      command = (parts.shift() || '').toLowerCase();
      rest = parts.join(' ');
      args = parts;
      break;
    }
  }

  let seq = 0;
  const sent = [];
  const meta = {
    id: d.id || event.id || '',
    eventId: event.id || '',
    timestamp: d.timestamp || '',
    raw: d,
    event,
    scene: info ? info.scene : 'unknown',
    sceneLabel: info ? info.sceneLabel : '未知',
    target: info ? info.target : '',
    userId: info ? info.userId : '',
    userName: info ? info.userName : '',
    groupId: info ? info.groupId : '',
    text,
    command,
    args,
    arg: (i, fallback = '') => args[i] ?? fallback,
    rest,
    prefix: command ? prefixList.find((p) => text.startsWith(p)) || prefixList[0] : prefixList[0],
    settings,
    registry,
    bot,
    store,
    env,
    log: (...a) => console.log(`[ctx]`, ...a),
  };

  /** 发送一条消息（多段回复自动递增 msg_seq） */
  async function send(content, pluginId = 'core') {
    const body = String(content ?? '').slice(0, MAX_LEN) || '（空回复）';
    sent.push(body);
    if (collector) {
      collector.push({ content: body, scene: meta.scene, plugin: pluginId });
      return { mocked: true };
    }
    seq += 1;
    return bot.sendMessage({
      scene: meta.scene,
      target: meta.target,
      content: body,
      msgId: meta.id,
      msgSeq: seq,
      guildId: meta.groupId,
    });
  }

  const ctx = {
    ...meta,
    reply: (content) => send(content, 'core'),
    replyText: (content) => send(content, 'core'),
    /** 已发送的消息列表（调试用） */
    sent,
    /** 进阶：直接透传任意消息体 */
    sendRaw: (payload) => bot.sendRaw({ scene: meta.scene, target: meta.target, payload, guildId: meta.groupId }),
    isAdmin: false,
    plugin: 'core',
    config: {},
  };

  /** 为某个插件生成子上下文（共享发送序号，独立 plugin/config） */
  ctx.fork = (plugin) => {
    const child = Object.create(ctx);
    child.plugin = plugin.id;
    child.config = plugin.config || {};
    child.reply = (content) => send(content, plugin.id);
    child.replyText = child.reply;
    child.scopedStore = {
      get: (key, fallback = null) => store.kvGet(`p:${plugin.id}:${key}`).then((v) => (v == null ? fallback : v)),
      set: (key, value, ttl) => store.kvSet(`p:${plugin.id}:${key}`, value, ttl),
      del: (key) => store.kvDelete(`p:${plugin.id}:${key}`),
      incr: async (key, ttl = 0) => {
        const cur = Number((await store.kvGet(`p:${plugin.id}:${key}`)) || 0) + 1;
        await store.kvSet(`p:${plugin.id}:${key}`, cur, ttl);
        return cur;
      },
      json: async (key, fallback = null) => {
        const raw = await store.kvGet(`p:${plugin.id}:${key}`);
        if (!raw) return fallback;
        try { return JSON.parse(raw); } catch { return fallback; }
      },
      setJson: (key, value, ttl) => store.kvSet(`p:${plugin.id}:${key}`, JSON.stringify(value), ttl),
    };
    return child;
  };

  return ctx;
}
