/**
 * QQ 机器人开放平台 API 客户端
 * ------------------------------------------------------------------
 * 文档要点：
 *   - 取 token：POST https://bots.qq.com/app/getAppAccessToken
 *     body { appId, clientSecret } -> { access_token, expires_in }
 *   - 调用 API：Authorization: QQBot <access_token>
 *   - 单聊消息：POST /v2/users/{openid}/messages
 *   - 群聊消息：POST /v2/groups/{group_openid}/messages
 *   - 频道消息：POST /channels/{channel_id}/messages
 *   - 被动回复必须带 msg_id（5 分钟内有效），多次回复用递增的 msg_seq
 */

const API_BASE = 'https://api.sgroup.qq.com';
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';

export class QQBot {
  constructor(env, store, creds = null) {
    this.env = env || {};
    this.store = store;
    this.appId = (creds && creds.appId) || this.env.QQ_APP_ID || '';
    this.secret = (creds && creds.secret) || this.env.QQ_BOT_SECRET || '';
    this.source = (creds && creds.source) || (this.appId && this.secret ? 'env' : 'none');
  }

  get configured() {
    return Boolean(this.appId && this.secret);
  }

  async accessToken(force = false) {
    if (!this.configured) throw new Error('未配置 QQ_APP_ID / QQ_BOT_SECRET');
    const cacheKey = `qq:token:${this.appId}`;
    if (!force) {
      const cached = await this.store.kvGet(cacheKey);
      if (cached) return cached;
    }
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: this.appId, clientSecret: this.secret }),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.access_token) {
      throw new Error(`获取 access_token 失败：${JSON.stringify(data)}`);
    }
    const ttl = Math.max(60, Number(data.expires_in || 7200) - 120);
    await this.store.kvSet(cacheKey, data.access_token, ttl);
    return data.access_token;
  }

  async request(method, path, body, retried = false) {
    const token = await this.accessToken(retried);
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `QQBot ${token}`,
        'Content-Type': 'application/json',
        'X-Union-Appid': this.appId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (res.status === 401 && !retried) {
      await this.store.kvDelete(`qq:token:${this.appId}`);
      return this.request(method, path, body, true);
    }

    const text = await res.text();
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
    }
    if (!res.ok) {
      const msg = data.message || data.msg || data.raw || res.statusText;
      throw new Error(`QQ API ${method} ${path} 失败（${res.status}）：${msg}`);
    }
    return data;
  }

  /** 机器人自身信息，用于 WebUI 的"测试连接" */
  async me() {
    return this.request('GET', '/users/@me');
  }

  /** 统一发送入口 */
  async sendMessage({ scene, target, content, msgId, msgSeq = 1, guildId }) {
    if (!target) throw new Error('缺少发送目标（openid / group_openid / channel_id）');
    const text = String(content ?? '');
    switch (scene) {
      case 'c2c':
        return this.request('POST', `/v2/users/${target}/messages`, {
          content: text,
          msg_type: 0,
          msg_id: msgId,
          msg_seq: msgSeq,
        });
      case 'group':
        return this.request('POST', `/v2/groups/${target}/messages`, {
          content: text,
          msg_type: 0,
          msg_id: msgId,
          msg_seq: msgSeq,
        });
      case 'channel':
        return this.request('POST', `/channels/${target}/messages`, {
          content: text,
          msg_id: msgId,
        });
      case 'dm': {
        const dmGuild = guildId || target;
        return this.request('POST', `/dms/${dmGuild}/messages`, {
          content: text,
          msg_id: msgId,
        });
      }
      default:
        throw new Error(`不支持的消息场景：${scene}`);
    }
  }

  /** 高阶用法：直接透传 payload 到对应场景 */
  async sendRaw({ scene, target, payload, guildId }) {
    const map = {
      c2c: `/v2/users/${target}/messages`,
      group: `/v2/groups/${target}/messages`,
      channel: `/channels/${target}/messages`,
      dm: `/dms/${guildId || target}/messages`,
    };
    const path = map[scene];
    if (!path) throw new Error(`不支持的消息场景：${scene}`);
    return this.request('POST', path, payload);
  }

  /** 主动推送（不依赖 msg_id，受平台主动消息配额限制） */
  async push(scene, target, content, guildId) {
    const map = {
      c2c: `/v2/users/${target}/messages`,
      group: `/v2/groups/${target}/messages`,
      channel: `/channels/${target}/messages`,
      dm: `/dms/${guildId || target}/messages`,
    };
    const path = map[scene];
    if (!path) throw new Error(`不支持的消息场景：${scene}`);
    return this.request('POST', path, { content: String(content), msg_type: 0 });
  }
}
