/**
 * 插件注册表
 * ------------------------------------------------------------------
 * 每次请求从存储里读一次插件状态（开启/关闭 + 配置），
 * 与代码里声明的插件清单合并后得到本次请求可用的插件实例。
 * D1 读取很便宜，这样能保证 WebUI 里改完立刻生效，无需重启。
 */

import { pluginDefs } from '../plugins/index.js';
import { coerceConfig } from './plugin.js';

export class Registry {
  constructor(instances) {
    this.plugins = instances;
    this._index = null;
  }

  get all() {
    return this.plugins;
  }

  get(name) {
    return this.plugins.find((p) => p.id === name) || null;
  }

  enabled() {
    return this.plugins.filter((p) => p.enabled);
  }

  /** 命令名 -> { plugin, command } */
  get index() {
    if (!this._index) {
      this._index = new Map();
      for (const plugin of this.plugins) {
        for (const cmd of plugin.commands) {
          for (const n of cmd.names) {
            if (!this._index.has(n)) this._index.set(n, { plugin, command: cmd });
          }
        }
      }
    }
    return this._index;
  }

  findCommand(name) {
    return this.index.get(String(name || '').toLowerCase()) || null;
  }

  /** 所有可展示的命令（帮助菜单用） */
  visibleCommands(includeAdmin = false) {
    return this.plugins
      .filter((p) => p.enabled)
      .flatMap((p) => p.commands.filter((c) => !c.hidden && (includeAdmin || !c.admin)).map((c) => ({ ...c, pluginName: p.displayName })));
  }
}

export async function loadRegistry(store) {
  const states = await store.listPluginStates();
  const instances = [];
  const optional = [];

  for (const def of pluginDefs) {
    const state = states[def.id];
    // 可选插件是否已安装，存在 settings 里（plugin:<id>:installed）
    const installed = def.optional ? (await store.getSetting(`plugin:${def.id}:installed`, '')) === 'true' : true;
    if (!installed) {
      optional.push({ ...def, enabled: false, installed: false, config: coerceConfig(def.configSchema, {}) });
      continue;
    }
    instances.push({
      ...def,
      installed: true,
      enabled: state ? state.enabled !== false : true,
      config: coerceConfig(def.configSchema, state ? state.config : {}),
      loaded: false,
    });
  }

  const registry = new Registry(instances);
  registry.optional = optional;
  return registry;
}
