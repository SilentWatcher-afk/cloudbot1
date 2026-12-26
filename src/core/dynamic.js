/**
 * 自定义插件 · 规则型
 * ==================================================================
 * Cloudflare Workers 禁止运行时 eval / new Function，所以"上传 JS 直接跑"不可行。
 * 这里走的是另一条路：把插件描述成一份 JSON 定义，由这个模块解释执行。
 * 定义保存在 D1，WebUI 里保存后下一条消息就生效，完全不用重新部署。
 *
 * 一个定义长这样：
 * {
 *   id: 'weather', name: '天气查询', enabled: true,
 *   match: { type: 'command', command: 'weather', alias: ['天气'] },
 *   action: { type: 'http', url: 'https://api.example.com/w?city={arg1}',
 *             jsonPath: 'data.text', template: '🌤 {result}' },
 *   options: { adminOnly: false, cooldown: 3, scenes: ['group', 'c2c'] }
 * }
 *
 * match.type:
 *   command  命令触发（/weather 北京）
 *   keyword  文本包含关键词
 *   regex    正则匹配（捕获组会成为 {arg1} {arg2}…）
 *   any      任何消息（慎用，配合 cooldown）
 *
 * action.type:
 *   text     文本模板回复
 *   random   从多行里随机挑一条
 *   http     请求外部接口，用 jsonPath 取值后套模板
 *   remote   把整条消息转发到你自己的服务，由那边返回回复（= 任意逻辑）
 */

export const DYNAMIC_KEY = 'dynamic:plugins';
const MAX_TEXT = 1500;
const SCENES = ['group', 'c2c', 'channel', 'dm'];

/* ------------------------------------------------------------------ 读写 */

export async function loadDynamic(store) {
  const raw = await store.kvGet(DYNAMIC_KEY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveDynamic(store, list) {
  await store.kvSet(DYNAMIC_KEY, JSON.stringify(list));
  return list;
}

/* -------------------------------------------------------------- 规范化 */

const ID_RE = /^[a-z0-9][a-z0-9-_]{0,31}$/;

function asArray(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v || '')
    .split(/[,，|\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** 校验并补全一份定义，返回 { def, errors } */
export function normalizeDefinition(raw = {}) {
  const errors = [];
  const def = {
    id: String(raw.id || '').trim().toLowerCase(),
    name: String(raw.name || '').trim().slice(0, 40),
    enabled: raw.enabled !== false,
    kind: 'rule',
    source: '',
    match: { type: 'command', command: '', alias: [], keywords: [], pattern: '', flags: 'i' },
    action: { type: 'text', text: '', lines: [], url: '', method: 'GET', headers: {}, body: '', jsonPath: '', template: '', token: '' },
    options: { adminOnly: false, cooldown: 0, scenes: [...SCENES] },
  };

  if (!ID_RE.test(def.id)) errors.push('插件 ID 只能是 1-32 位小写字母/数字/-/_');
  if (!def.name) def.name = def.id || '未命名';

  // ---- 代码插件（JS 沙箱）----
  const kind = raw.kind === 'js' ? 'js' : 'rule';
  def.kind = kind;
  if (kind === 'js') {
    def.source = String(raw.source || '').slice(0, 32000);
    if (!def.source.trim()) errors.push('请填写插件代码');
  } else {

  // ---- 触发条件 ----
  const m = raw.match && typeof raw.match === 'object' ? raw.match : {};
  const mType = ['command', 'keyword', 'regex', 'any'].includes(m.type) ? m.type : 'command';
  def.match.type = mType;
  def.match.alias = asArray(m.alias).map((x) => x.toLowerCase());

  if (mType === 'command') {
    const cmd = String(m.command || '').trim().replace(/^[/!！]+/, '').toLowerCase();
    if (!cmd) errors.push('请填写命令名');
    if (!/^[\w\u4e00-\u9fa5-]{1,20}$/.test(cmd) && cmd) errors.push('命令名只能是字母/数字/下划线/中文，最长 20 字');
    def.match.command = cmd;
  } else if (mType === 'keyword') {
    def.match.keywords = asArray(m.keywords).slice(0, 10);
    if (!def.match.keywords.length) errors.push('请填写至少一个关键词');
  } else if (mType === 'regex') {
    def.match.pattern = String(m.pattern || '').trim().slice(0, 300);
    def.match.flags = String(m.flags || 'i').replace(/[^gimsuy]/g, '');
    if (!def.match.pattern) errors.push('请填写正则表达式');
    try {
      new RegExp(def.match.pattern, def.match.flags.replace('g', ''));
    } catch (err) {
      errors.push(`正则语法错误：${err.message}`);
    }
  }

  // ---- 动作 ----
  const a = raw.action && typeof raw.action === 'object' ? raw.action : { type: 'text', text: String(raw.action || '') };
  const aType = ['text', 'random', 'http', 'remote'].includes(a.type) ? a.type : 'text';
  def.action.type = aType;

  if (aType === 'text' || aType === 'http') {
    def.action.text = String(a.template || a.text || '').slice(0, MAX_TEXT);
    if (aType === 'text' && !def.action.text) errors.push('请填写回复内容');
  }
  if (aType === 'random') {
    def.action.lines = asArray(a.lines || a.text).slice(0, 30).map((x) => x.slice(0, 400));
    if (!def.action.lines.length) errors.push('请填写至少一条候选回复');
  }
  if (aType === 'http' || aType === 'remote') {
    def.action.url = String(a.url || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(def.action.url)) errors.push('请填写合法的 http(s) 地址');
  }
  if (aType === 'http') {
    def.action.method = String(a.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
    def.action.body = String(a.body || '').slice(0, 1000);
    def.action.jsonPath = String(a.jsonPath || '').trim().slice(0, 120);
    def.action.template = String(a.text || a.template || '').slice(0, MAX_TEXT);
    if (a.headers && typeof a.headers === 'object') {
      const entries = Object.entries(a.headers).slice(0, 10).map(([k, v]) => [String(k).slice(0, 40), String(v).slice(0, 300)]);
      def.action.headers = Object.fromEntries(entries);
    }
  }
  if (aType === 'remote') {
    def.action.token = String(a.token || '').slice(0, 200);
  }

  }

  // ---- 选项 ----
  const o = raw.options && typeof raw.options === 'object' ? raw.options : {};
  def.options.adminOnly = o.adminOnly === true || o.adminOnly === 'true';
  def.options.cooldown = Math.min(Math.max(Number(o.cooldown) || 0, 0), 3600);
  def.options.scenes = Array.isArray(o.scenes) && o.scenes.length ? o.scenes.filter((s) => SCENES.includes(s)) : [...SCENES];
  if (!def.options.scenes.length) def.options.scenes = [...SCENES];

  return { def, errors };
}

/* ---------------------------------------------------------------- 匹配 */

export function matchDefinition(def, ctx) {
  const m = def.match || {};
  if (m.type === 'any') return { matched: true, args: ctx.args || [] };

  if (m.type === 'command') {
    const names = [m.command, ...(m.alias || [])].filter(Boolean);
    if (!ctx.command || !names.includes(ctx.command)) return { matched: false };
    return { matched: true, args: ctx.args || [] };
  }

  if (m.type === 'keyword') {
    const text = String(ctx.text || '').toLowerCase();
    const hit = (m.keywords || []).find((k) => k && text.includes(String(k).toLowerCase()));
    return hit ? { matched: true, args: ctx.args || [] } : { matched: false };
  }

  if (m.type === 'regex') {
    try {
      const re = new RegExp(m.pattern, (m.flags || 'i').replace('g', ''));
      const r = re.exec(String(ctx.text || ''));
      if (!r) return { matched: false };
      return { matched: true, args: r.slice(1).map((x) => x ?? '') };
    } catch {
      return { matched: false };
    }
  }

  return { matched: false };
}

/* ---------------------------------------------------------------- 模板 */

function pad(n) {
  return String(n).padStart(2, '0');
}

export function renderTemplate(tpl, ctx, extra = {}) {
  return String(tpl ?? '').replace(/\{([a-zA-Z0-9_:.]+)\}/g, (whole, key) => {
    // {json:data.text} —— 从 HTTP 接口返回的 JSON 里直接取值
    if (key.startsWith('json:')) {
      const value = pickPath(extra.__data, key.slice(5));
      return value == null ? '' : stringify(value);
    }
    if (Object.prototype.hasOwnProperty.call(extra, key)) return String(extra[key]);
    const now = new Date();
    switch (key) {
      case 'user': return ctx.userName || ctx.userId || '';
      case 'name': return ctx.userName || '朋友';
      case 'id': return ctx.userId || '';
      case 'group': return ctx.groupId || '';
      case 'text': return ctx.text || '';
      case 'args': return (ctx.args || []).join(' ');
      case 'time': return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      case 'date': return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      case 'random': return String(Math.floor(Math.random() * 100) + 1);
      default: {
        const argMatch = /^arg(\d+)$/.exec(key);
        if (argMatch) return (ctx.args || [])[Number(argMatch[1]) - 1] ?? '';
        return whole;
      }
    }
  });
}

/** 从 JSON 里按 a.b.c 取值 */
function pickPath(data, path) {
  if (!path) return data;
  return path.split('.').reduce((acc, key) => {
    if (acc == null) return undefined;
    const idx = /^\d+$/.test(key) ? Number(key) : key;
    return acc[idx];
  }, data);
}

function stringify(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/* ---------------------------------------------------------------- 执行 */

/**
 * 执行一条定义
 * @returns {{replies: string[], request?: object, error?: string}}
 */
export async function runDefinition(def, ctx, { args, dryRun = false } = {}) {
  const runCtx = args ? Object.create(ctx) : ctx;
  if (args) runCtx.args = args;

  const action = def.action || {};
  const replies = [];

  if (action.type === 'text') {
    replies.push(renderTemplate(action.text, runCtx));
  } else if (action.type === 'random') {
    const lines = action.lines || [];
    if (lines.length) replies.push(renderTemplate(lines[Math.floor(Math.random() * lines.length)], runCtx));
  } else if (action.type === 'http') {
    const method = action.method || 'GET';
    const url = renderTemplate(action.url, runCtx);
    const body = action.body ? renderTemplate(action.body, runCtx) : '';
    const request = {
      method,
      url,
      headers: { ...(action.headers || {}) },
      body: method === 'POST' ? body : undefined,
    };
    if (dryRun) return { replies: [], request };

    try {
      const res = await fetch(url, {
        method,
        headers: { 'User-Agent': 'CloudBot/1.0', ...(action.headers || {}), ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
        body: method === 'POST' ? body : undefined,
        signal: AbortSignal.timeout(8000),
      });
      const raw = await res.text();
      let data = raw;
      try { data = JSON.parse(raw); } catch { /* 保持纯文本 */ }
      const value = pickPath(data, action.jsonPath);
      replies.push(renderTemplate(action.template || '{result}', runCtx, { result: stringify(value), __data: data }).slice(0, 1200));
    } catch (err) {
      return { replies, error: `接口请求失败：${err.message}` };
    }
  } else if (action.type === 'remote') {
    const payload = {
      plugin: { id: def.id, name: def.name },
      event: {
        text: runCtx.text || '',
        command: runCtx.command || '',
        args: runCtx.args || [],
        scene: runCtx.scene,
        userId: runCtx.userId,
        userName: runCtx.userName,
        groupId: runCtx.groupId,
        messageId: runCtx.id,
      },
    };
    const request = {
      method: 'POST',
      url: action.url,
      headers: { 'Content-Type': 'application/json', ...(action.token ? { Authorization: `Bearer ${action.token}` } : {}) },
      body: JSON.stringify(payload),
    };
    if (dryRun) return { replies: [], request };

    try {
      const res = await fetch(action.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(8000),
      });
      const raw = await res.text();
      if (!res.ok) return { replies, error: `远程插件返回 ${res.status}` };
      let data;
      try { data = JSON.parse(raw); } catch { data = null; }
      if (data && Array.isArray(data.replies)) {
        replies.push(...data.replies.map((x) => stringify(x).slice(0, 1200)));
      } else if (data && typeof data === 'object') {
        const one = data.reply ?? data.text ?? data.message;
        if (one != null) replies.push(stringify(one).slice(0, 1200));
      } else if (raw.trim()) {
        replies.push(raw.trim().slice(0, 1200));
      }
    } catch (err) {
      return { replies, error: `远程插件调用失败：${err.message}` };
    }
  }

  return { replies: replies.filter((r) => String(r).trim().length > 0) };
}

/** 一句话描述触发方式，供 WebUI 列表展示 */
export function describeTrigger(def) {
  if (def.kind === 'js') {
    const lines = String(def.source || '').split('\n').length;
    return `JS 代码 · ${lines} 行`;
  }
  const m = def.match || {};
  if (m.type === 'command') {
    const alias = (m.alias || []).length ? ` (别名 ${m.alias.join('/')})` : '';
    return `命令 /${m.command}${alias}`;
  }
  if (m.type === 'keyword') return `关键词 ${(m.keywords || []).join(' / ')}`;
  if (m.type === 'regex') return `正则 /${m.pattern}/`;
  return '任意消息';
}
