/**
 * 插件 SDK
 * ------------------------------------------------------------------
 * 一个插件就是一个 JS 模块，默认导出一个用 definePlugin() 包装的对象：
 *
 *   export default definePlugin({
 *     name: 'demo',
 *     commands: [{ name: 'hi', handler: (ctx) => ctx.reply('hi') }],
 *   });
 *
 * 插件能力：
 *   - commands  命令处理（/cmd arg1 arg2）
 *   - onMessage 非命令消息的兜底处理，返回 true 表示"已处理，不再往下传"
 *   - onEvent   非消息事件（入群、加好友、频道事件…）
 *   - config    配置项声明，WebUI 会自动生成表单
 *   - onLoad    插件实例被加载时调用（只调用一次）
 */

export const PLUGIN_API_VERSION = 1;

/** 声明一个插件（做参数校验与规范化） */
export function definePlugin(def = {}) {
  if (!def.name || typeof def.name !== 'string') throw new Error('[plugin] 缺少 name 字段');
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(def.name)) {
    throw new Error(`[plugin] name 只能包含字母、数字、- 和 _：${def.name}`);
  }

  const commands = (def.commands || []).map((cmd) => {
    if (!cmd || !cmd.name) throw new Error(`[plugin:${def.name}] 存在没有 name 的命令`);
    if (typeof cmd.handler !== 'function') throw new Error(`[plugin:${def.name}] 命令 ${cmd.name} 缺少 handler`);
    const names = [cmd.name, ...(cmd.alias || [])].map((n) => String(n).toLowerCase());
    return {
      name: String(cmd.name).toLowerCase(),
      aliases: (cmd.alias || []).map((a) => String(a).toLowerCase()),
      names,
      description: cmd.description || '',
      usage: cmd.usage || '',
      admin: !!cmd.admin,
      hidden: !!cmd.hidden,
      cooldown: Number(cmd.cooldown || 0),
      handler: cmd.handler,
      plugin: def.name,
    };
  });

  return {
    id: def.name,
    name: def.name,
    displayName: def.displayName || def.name,
    version: def.version || '1.0.0',
    description: def.description || '',
    author: def.author || 'anonymous',
    homepage: def.homepage || '',
    /** 越大越先执行 onMessage */
    priority: Number(def.priority || 0),
    /** 可选插件：不在默认安装里，需要在控制台点「安装」 */
    optional: def.optional === true,
    configSchema: def.config || {},
    commands,
    // 生命周期（可选）
    onLoad: typeof def.onLoad === 'function' ? def.onLoad : null,
    onMessage: typeof def.onMessage === 'function' ? def.onMessage : null,
    onEvent: typeof def.onEvent === 'function' ? def.onEvent : null,
    apiVersion: PLUGIN_API_VERSION,
  };
}

/**
 * 按 schema 把用户配置（可能是字符串）转换成正确类型，
 * 同时丢弃 schema 里没有的键，避免脏数据。
 */
export function coerceConfig(schema = {}, raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [key, field] of Object.entries(schema || {})) {
    let value = source[key];
    if (value === undefined || value === null || value === '') value = field.default;
    switch (field.type) {
      case 'number':
      case 'range': {
        const n = Number(value);
        out[key] = Number.isFinite(n) ? n : Number(field.default ?? 0);
        break;
      }
      case 'boolean':
        out[key] = value === true || value === 'true' || value === 1 || value === '1';
        break;
      case 'select': {
        const options = (field.options || []).map((o) => (typeof o === 'object' ? o.value : o));
        out[key] = options.includes(value) ? value : field.default;
        break;
      }
      default:
        out[key] = value === undefined ? '' : String(value);
    }
  }
  return out;
}

/** 校验前端提交的配置，返回 { value, errors } */
export function validateConfig(schema = {}, raw = {}) {
  const errors = [];
  for (const [key, field] of Object.entries(schema || {})) {
    const v = raw[key];
    if (field.required && (v === undefined || v === '')) errors.push(`${field.label || key} 不能为空`);
    if (v !== undefined && v !== '' && field.type === 'number' && !Number.isFinite(Number(v))) {
      errors.push(`${field.label || key} 必须是数字`);
    }
    if (field.maxLength && String(v ?? '').length > field.maxLength) {
      errors.push(`${field.label || key} 长度不能超过 ${field.maxLength}`);
    }
  }
  return { value: coerceConfig(schema, raw), errors };
}

/** 供 WebUI 展示的插件元信息 */
export function describePlugin(plugin, state) {
  return {
    name: plugin.id,
    displayName: plugin.displayName,
    version: plugin.version,
    description: plugin.description,
    author: plugin.author,
    homepage: plugin.homepage,
    enabled: state ? state.enabled : true,
    config: state ? state.config : coerceConfig(plugin.configSchema, {}),
    configSchema: plugin.configSchema,
    commands: plugin.commands.map((c) => ({
      name: c.name,
      aliases: c.aliases,
      description: c.description,
      usage: c.usage,
      admin: c.admin,
    })),
    hasOnMessage: !!plugin.onMessage,
    priority: plugin.priority,
    optional: !!plugin.optional,
  };
}
