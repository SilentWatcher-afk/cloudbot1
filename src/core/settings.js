/** 全局设置的默认值与读写 */

export const DEFAULT_SETTINGS = {
  /** 命令前缀，可写多个，用空格分隔，例如 "/ ! ／" */
  prefix: '/',
  /** 机器人昵称，用于 WebUI 展示与欢迎语 */
  botName: 'CloudBot',
  /** 管理员 openid 列表（逗号分隔），可在聊天里使用 /enable /disable 等命令 */
  admins: '',
  /** 单用户每分钟最多触发次数，0 = 不限制 */
  rateLimit: 20,
  /** 群聊白名单（group_openid，逗号分隔），留空 = 所有群 */
  allowGroups: '',
  /** 插件异常时是否在会话中回复提示 */
  replyOnError: true,
  /** 是否响应单聊（私聊）消息 */
  enableC2C: true,
  /** 关键词自动回复是否需要在群里 @ 机器人（官方群事件本身就是 @ 触发，此项仅影响单聊） */
  autoReply: true,
};

const NUMERIC = new Set(['rateLimit']);
const BOOLEAN = new Set(['replyOnError', 'enableC2C', 'autoReply']);

export function normalizeSettings(raw = {}) {
  const out = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    if (NUMERIC.has(key)) {
      const n = Number(raw[key]);
      if (Number.isFinite(n)) out[key] = n;
    } else if (BOOLEAN.has(key)) {
      out[key] = raw[key] === true || raw[key] === 'true' || raw[key] === 1 || raw[key] === '1';
    } else {
      out[key] = String(raw[key]);
    }
  }
  return out;
}

export async function loadSettings(store, env = {}) {
  const raw = await store.allSettings();
  const merged = normalizeSettings(raw);
  if (!raw.botName && env.BOT_NAME) merged.botName = env.BOT_NAME;
  if (!raw.replyOnError && env.REPLY_ON_ERROR) merged.replyOnError = env.REPLY_ON_ERROR !== 'false';
  return merged;
}

export function settingKeys() {
  return Object.keys(DEFAULT_SETTINGS);
}

export function parseList(value) {
  return String(value || '')
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function prefixes(settings) {
  const list = parseList(settings.prefix);
  return list.length ? list : ['/'];
}

export function isAdmin(settings, userId) {
  if (!userId) return false;
  return parseList(settings.admins).includes(userId);
}
