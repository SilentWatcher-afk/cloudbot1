/**
 * 内置插件清单
 * ------------------------------------------------------------------
 * 👉 添加自己的插件只需要三步：
 *   1. 在 src/plugins/ 下新建目录，例如 my-plugin/index.js
 *   2. 用 definePlugin({...}) 写好逻辑并 export default
 *   3. 在下面 import 并加进 plugins数组，然后 wrangler deploy
 */
import example from './example/index.js';
import help from './help/index.js';
import admin from './admin/index.js';
import aiChat from './ai-chat/index.js';
import dynamic from './dynamic/index.js';

/**
 * 内置插件清单。
 * 想加自己的插件：在 src/plugins/ 下建目录，import 进来并加到这个数组里。
 * 只需要命令 + 配置的话，也可以直接在控制台「插件 → 我的插件」里建，不用改代码。
 */
export const pluginDefs = [
  help,      // 帮助菜单
  example,   // 示例插件（开发模板）
  aiChat,    // AI 聊天
  admin,     // 运行时插件管理
  dynamic,   // 自定义插件宿主（网页上创建的规则 / JS 都走这里）
];
