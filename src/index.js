/**
 * Cloudflare Worker 入口
 * ------------------------------------------------------------------
 * index.html 由 wrangler 的 Text 规则作为字符串内联进来，
 * 所以整个项目不需要 bundler、不需要前端构建，wrangler deploy 即可。
 *
 * quickjs.wasm 由 CompiledWasm 规则编译成 WebAssembly.Module，
 * 注入给 JS 沙箱（自定义插件里的代码插件靠它执行）——
 * Workers 不允许运行时编译 wasm，只能走静态导入这条路。
 */

import html from './webui/index.html';
import quickjsWasm from './vendor/quickjs.wasm';
import { setWasmModule } from './core/sandbox.js';
import { createApp } from './app.js';

setWasmModule(quickjsWasm);

export default createApp({ html });
