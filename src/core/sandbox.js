/**
 * JS 沙箱（QuickJS / WebAssembly）
 * ==================================================================
 * 让「自定义插件」支持上传**任意 JavaScript**，在 Worker 内部执行，
 * 不需要重新部署 —— 这才是真正意义上的「上传插件」。
 *
 * 为什么能跑：
 *   Cloudflare Workers 禁止运行时编译 wasm（from bytes），但允许
 *   **静态导入**的 wasm 模块（CompiledWasm）。所以这里的做法是：
 *     1. wrangler 打包时把 src/vendor/quickjs.wasm 编译成 WebAssembly.Module
 *     2. 启动时通过 setWasmModule() 注入进来
 *     3. quickjs-emscripten 的 newVariant({ wasmModule }) 用这个 Module 实例化
 *   这样既不触发「code generation disallowed」，也不需要额外依赖。
 *
 * 插件拿到的 API（同步）：
 *   ctx.text / command / args / scene / userId / userName / groupId / isAdmin / config
 *   ctx.reply(str)     回复一条消息（最多 5 条）
 *   ctx.log(str)       写调试日志（会进控制台日志）
 *   导出方式二选一：definePlugin({...}) 或 module.exports = {...}
 *
 * 限制（安全考虑）：
 *   - 不提供网络请求、存储、定时器：沙箱里只有纯计算能力
 *   - 800ms 超时、16MB 内存上限、最多 5 条回复
 */

import { newQuickJSWASMModuleFromVariant, newVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import baseVariant from '@jitl/quickjs-wasmfile-release-sync';

const MAX_REPLIES = 5;
const MAX_REPLY_LEN = 1200;
const MAX_LOGS = 8;

let wasmModule = null;
let variant = null;
let modulePromise = null;

/** 由 Worker 入口注入编译好的 wasm 模块 */
export function setWasmModule(mod) {
  wasmModule = mod;
  variant = null;
  modulePromise = null;
}

export function hasSandbox() {
  return Boolean(wasmModule);
}

async function getQuickJS() {
  if (!wasmModule) throw new Error('JS 沙箱未初始化：缺少 quickjs.wasm');
  if (!variant) variant = newVariant(baseVariant, { wasmModule });
  if (!modulePromise) modulePromise = newQuickJSWASMModuleFromVariant(variant);
  return modulePromise;
}

/** 把 ctx 转成能塞进沙箱的纯数据 */
export function contextPayload(ctx) {
  return {
    text: ctx.text || '',
    command: ctx.command || '',
    args: Array.isArray(ctx.args) ? ctx.args : [],
    scene: ctx.scene || 'group',
    userId: ctx.userId || '',
    userName: ctx.userName || '',
    groupId: ctx.groupId || '',
    messageId: ctx.id || '',
    isAdmin: Boolean(ctx.isAdmin),
    prefix: ctx.prefix || '/',
    config: ctx.config || {},
  };
}

function buildWrapper(source) {
  // 注意：这里不能用模板字符串包源码，插件里的反引号会破坏拼接
  const head = [
    '(function () {',
    '  "use strict";',
    '  const ctx = JSON.parse(__ctx);',
    '  ctx.reply = function (s) { __reply(String(s == null ? "" : s)); };',
    '  ctx.log = function (s) { __log(String(s == null ? "" : s)); };',
    '  const module = { exports: {} };',
    '  const exports = module.exports;',
    '  const definePlugin = function (p) { module.exports = p; return p; };',
    '  try {',
    '',
  ].join('\n');

  const tail = [
    '',
    '  } catch (e) {',
    '    return JSON.stringify({ handled: false, error: "加载失败：" + ((e && e.message) || String(e)) });',
    '  }',
    '  const plugin = module.exports;',
    '  if (!plugin || typeof plugin !== "object") {',
    '    return JSON.stringify({ handled: false, error: "插件没有导出对象，请用 definePlugin({...}) 或 module.exports = {...}" });',
    '  }',
    '  try {',
    '    const cmd = ctx.command;',
    '    if (cmd && plugin.commands && typeof plugin.commands[cmd] === "function") {',
    '      plugin.commands[cmd](ctx);',
    '      return JSON.stringify({ handled: true });',
    '    }',
    '    if (typeof plugin.onMessage === "function") {',
    '      const r = plugin.onMessage(ctx);',
    '      return JSON.stringify({ handled: r === true });',
    '    }',
    '    if (typeof plugin.main === "function") {',
    '      const r = plugin.main(ctx);',
    '      return JSON.stringify({ handled: r !== false });',
    '    }',
    '  } catch (e) {',
    '    return JSON.stringify({ handled: false, error: "执行出错：" + ((e && e.message) || String(e)) });',
    '  }',
    '  return JSON.stringify({ handled: false });',
    '})()',
  ].join('\n');

  return head + source + tail;
}

/**
 * 在沙箱里执行一份插件源码
 * @returns {{replies: string[], logs: string[], handled: boolean, error?: string}}
 */
export async function runJsPlugin(source, payload, options = {}) {
  const code = String(source || '');
  if (!code.trim()) return { replies: [], logs: [], handled: false, error: '插件源码为空' };

  const QuickJS = await getQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(options.memoryLimit || 16 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + (options.timeoutMs || 800)));

  const vm = runtime.newContext();
  const replies = [];
  const logs = [];

  try {
    const replyFn = vm.newFunction('__reply', (arg) => {
      const text = String(vm.dump(arg) ?? '');
      if (replies.length < MAX_REPLIES && text.trim()) replies.push(text.slice(0, MAX_REPLY_LEN));
    });
    vm.setProp(vm.global, '__reply', replyFn);
    replyFn.dispose();

    const logFn = vm.newFunction('__log', (arg) => {
      const text = String(vm.dump(arg) ?? '');
      if (logs.length < MAX_LOGS && text.trim()) logs.push(text.slice(0, 400));
    });
    vm.setProp(vm.global, '__log', logFn);
    logFn.dispose();

    const ctxStr = vm.newString(JSON.stringify(payload || {}));
    vm.setProp(vm.global, '__ctx', ctxStr);
    ctxStr.dispose();

    const result = vm.evalCode(buildWrapper(code), `${options.name || 'plugin'}.js`);

    if (result.error) {
      const dumped = vm.dump(result.error);
      result.error.dispose();
      const message = typeof dumped === 'object' && dumped ? dumped.message || JSON.stringify(dumped) : String(dumped);
      return { replies, logs, handled: false, error: `脚本中断：${String(message).slice(0, 300)}` };
    }

    const raw = vm.dump(result.value);
    result.value.dispose();

    let parsed = {};
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      return { replies, logs, handled: false, error: '插件返回值异常（不是合法 JSON）' };
    }

    return {
      replies,
      logs,
      handled: Boolean(parsed.handled) || replies.length > 0,
      error: parsed.error ? String(parsed.error).slice(0, 400) : undefined,
    };
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}
