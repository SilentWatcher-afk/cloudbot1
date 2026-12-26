# CloudBot

用 **Cloudflare Workers + QQ 机器人开放平台** 搭的免费插件化 QQ Bot。
自带完整 WebUI（控制台），功能全部以插件形式挂载，后续加功能 = 加一个文件。

- 🆓 跑在 Cloudflare 免费额度内：不需要服务器、不需要域名、不需要备案
- 🧩 插件化：命令 / 关键词回复 / 事件监听，每个插件独立配置与存储
- 🔥 自定义插件：网页上新建、上传规则（JSON），或**直接写 JS 跑在 Worker 内的 QuickJS 沙箱**，保存即生效，不用重新部署
- 🖥 完整控制台：概览、插件管理、在线调试台、日志、设置、内置帮助文档
- ⚡ 零构建：没有 bundler、没有前端框架，`wrangler deploy` 一把梭
- 🔐 回调 Ed25519 验签、消息幂等去重、按用户限流、Cookie 会话鉴权

---

## 它长什么样

```
QQ 用户
   │  @机器人 / 私聊
   ▼
QQ 机器人开放平台 ──HTTPS POST（Ed25519 签名）──►  Worker /webhook
                                                      │ 验签 + op13 校验
                                                      ▼
                                                  分发器 dispatcher
                                          ┌───────────┼───────────┐
                                          ▼           ▼           ▼
                                     example      ai-chat     你的插件
                                          └───────────┼───────────┘
                                                      ▼
                                            QQ 开放平台 API（回复）
       浏览器 ──►  Worker /  (WebUI)  ──►  /api/*  ──►  D1 / 内存
```

---

## 目录结构

```
.
├── wrangler.toml            # Worker 配置（D1 绑定默认注释掉，可直接部署）
├── schema.sql               # D1 建表语句
├── src
│   ├── index.js             # Worker 入口
│   ├── app.js               # 路由装配
│   ├── core
│   │   ├── plugin.js        # 插件 SDK：definePlugin / 配置校验
│   │   ├── registry.js      # 插件注册表（代码清单 × 运行期状态）
│   │   ├── dispatcher.js    # 事件分发：去重、限流、命令、兜底
│   │   ├── dynamic.js       # 自定义插件：校验、匹配、模板、HTTP/远程执行
│   │   ├── sandbox.js       # QuickJS 沙箱：执行网页上传的 JS 代码
│   │   ├── context.js       # ctx：回复、参数、私有存储
│   │   ├── store.js         # D1 / 内存 存储适配
│   │   ├── settings.js      # 全局设置
│   │   └── auth.js          # 控制台会话（HMAC Cookie）
│   ├── qq
│   │   ├── verify.js        # Ed25519 验签 + op13 校验应答
│   │   ├── api.js           # access_token 缓存 + 发消息
│   │   └── webhook.js       # 回调入口
│   ├── plugins              # 👈 你的插件放这里
│   │   ├── index.js         # 插件清单（import 后加进数组）
│   │   ├── example/         # 示例插件（开发模板）
│   │   ├── help/            # 帮助菜单
│   │   ├── ai-chat/         # AI 聊天
│   │   ├── admin/           # 运行时插件管理
│   │   └── dynamic/         # 自定义插件宿主（规则 + JS）
│   ├── webui
│   │   ├── index.html       # 单页控制台（内联 CSS/JS，由 Text 规则打进 Worker）
│   │   └── api.js           # /api/* 控制台接口
│   └── vendor
│       └── quickjs.wasm     # QuickJS 引擎（503KB，CompiledWasm 静态导入）
└── scripts
    ├── dev-server.mjs       # 本地预览（纯 Node，无需 Cloudflare 账号）
    └── smoke-test.mjs       # 冒烟测试（84 个用例，含签名握手、沙箱与插件全链路）
```

---

## 快速开始

### 方式 A：本地预览（不碰云，30 秒）

```bash
npm install
npm run dev
```

打开 http://localhost:8787 ，密码 `cloudbot`。

数据存在内存里，重启即清空；「调试台」可完整跑通消息 → 插件 → 回复链路，不会发到真实 QQ。

```bash
npm test        # 84 项冒烟测试：签名 / 鉴权 / 插件 / 配置 / 权限 / 自定义插件 / JS 沙箱
```

想连真实 QQ 平台联调：复制 `.dev.vars.example` 为 `.dev.vars` 填好凭证，然后 `npm run dev:worker`。
wrangler 会给出一个本地/临时公网地址，拼上 `/webhook` 填到开放平台回调配置即可。

### 方式 B：部署到 Cloudflare

```bash
# 1. 登录（会打开浏览器授权）
npx wrangler login

# 2. 建库（建议，不建也能跑但数据不持久）
npx wrangler d1 create cloudbot
#    → 把输出的 database_id 填进 wrangler.toml，取消 [[d1_databases]] 的注释
npx wrangler d1 execute cloudbot --remote --file=./schema.sql

# 3. 配置密钥
npx wrangler secret put QQ_APP_ID
npx wrangler secret put QQ_BOT_SECRET
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET

# 4. 部署
npx wrangler deploy
```

部署完成后：

- 控制台：`https://<你的子域>.workers.dev`
- 回调地址：`https://<你的子域>.workers.dev/webhook`

---

## QQ 开放平台配置

在 [q.qq.com](https://q.qq.com) 创建机器人后：

1. **开发设置 → 回调配置**：填 `https://<你的域名>/webhook`
2. **订阅事件**（至少这两个）：
   - `C2C_MESSAGE_CREATE` 单聊消息
   - `GROUP_AT_MESSAGE_CREATE` 群 @ 机器人消息
   - 需要频道能力再加 `AT_MESSAGE_CREATE`
3. 平台会立刻发一次 `op=13` 校验请求。控制台日志出现「通过回调地址校验（op 13）」即握手成功。
4. **沙箱配置**：把测试 QQ 号/群加进去，然后在群里 **@机器人 发 `/help`**。

几个平台限制（不是 bug）：

- 群聊消息只有 **@机器人** 才会推送给机器人
- 被动回复必须在 **5 分钟内**、同一个 `msg_id` 最多回 5 条（本项目的 `ctx.reply()` 自动递增 `msg_seq`）
- 主动推送（不带 `msg_id`）受配额限制，`ctx.bot.push()` 才用得上

---

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `QQ_APP_ID` | 是 | 机器人 AppID（也可以部署后在「设置 → QQ 凭证」里填，见下） |
| `QQ_BOT_SECRET` | 是 | AppSecret（32 字节，同时作为 Ed25519 seed 用于验签） |
| `ADMIN_PASSWORD` | 建议 | 控制台密码，默认 `cloudbot` |
| `SESSION_SECRET` | 建议 | 会话签名密钥，随便一串长随机字符 |
| `BOT_NAME` | 否 | 默认机器人昵称 |
| `REPLY_ON_ERROR` | 否 | 插件报错时是否在会话里提示，默认 `true` |
| `SKIP_SIGNATURE_CHECK` | 否 | **仅本地调试**，`true` 时跳过回调验签 |
| `AI`（binding） | 否 | Workers AI 绑定，`[ai] binding = "AI"` 后 ai-chat 插件可直接用 |

> **不想敲命令？** 部署完直接打开控制台「设置 → QQ 凭证」填 AppID 与 BotSecret，保存即生效。
> 环境变量优先于网页配置；网页配置的密钥明文存放在 D1，请确保控制台密码足够强。

---

## 控制台（WebUI）

| 页面 | 能力 |
| --- | --- |
| 概览 | 消息/命令/插件/错误统计、接入状态、上线检查清单、最近事件 |
| 插件 | 一个页面管所有插件：「我的插件」（网页添加的规则 / JS）、「内置插件」（开关 + 配置表单）、「可安装」（按需添加的插件） |
| 调试台 | 模拟群聊/私聊消息，实时看命中插件、命令、耗时与回复内容 |
| 日志 | 最近 200 条事件（D1 中保留 7 天），可清空 |
| 设置 | 昵称、命令前缀、管理员 openid、群白名单、限流、行为开关 |
| 帮助 | 快速上手 / 部署 / 插件开发 / 自定义插件语法 / 常见问题，分标签页 |

> 修改插件配置/开关后 **下一条消息即生效**，不需要重新部署。

---

## 自定义插件（网页创建，保存即生效）

控制台「插件 → 我的插件」可以**不改代码、不重新部署**就上线功能。定义存在数据库里，下一条消息立即生效。

| 类型 | 适用场景 | 你要做的 |
| --- | --- | --- |
| **规则插件** | 关键词回复、菜单、查询接口、随机语句 | 网页填表单或上传 JSON |
| **代码插件** | 想写真正的 JS 逻辑（计算、格式化、多段回复） | 编辑器第三个 tab 直接写 JS |
| **远程插件** | 需要联网/数据库等外部能力 | 填一个你服务的 URL，收消息返回回复 |

> Workers 禁止运行时 `eval`，所以「上传 JS 直接跑」靠的是 **QuickJS 编译成 WebAssembly + 静态导入**
> （workerd 只允许实例化打包时编译好的 wasm）。500KB 的引擎换来的是真正的代码热加载，
> 代价是冷启动多 ~60ms、每条消息多 ~10ms。

### 代码插件（写 JS）

编辑器第三个 tab 里写：

```js
definePlugin({
  // /ping 你好 → pong 你好
  commands: {
    ping(ctx) {
      ctx.reply('pong ' + ctx.args.join(' '));
    },
  },

  // 非命令消息走这里，返回 true 表示已处理
  onMessage(ctx) {
    if (!ctx.text.includes('签到')) return false;
    ctx.reply('今天也来啦，' + ctx.userName);
    return true;
  },
});
```

可用 API（同步、无网络）：

| 名称 | 说明 |
| --- | --- |
| `ctx.text / command / args` | 文本、命令名、参数数组 |
| `ctx.userName / userId / groupId / scene / isAdmin` | 发送者与场景 |
| `ctx.reply(文本)` | 回复，最多 5 条 |
| `ctx.log(文本)` | 写进控制台日志 |
| 导出 | `definePlugin({...})` 或 `module.exports = {...}` |

限制：800ms 超时、16MB 内存、没有网络与存储（要联网请用规则插件的 HTTP 类型或远程插件）。

### 规则定义

```json
{
  "id": "weather",
  "name": "天气查询",
  "enabled": true,
  "match": { "type": "command", "command": "weather", "alias": ["天气"] },
  "action": {
    "type": "http",
    "method": "GET",
    "url": "https://api.example.com/weather?city={arg1}",
    "jsonPath": "data.text",
    "text": "🌤 {result}"
  },
  "options": { "adminOnly": false, "cooldown": 3, "scenes": ["group", "c2c"] }
}
```

| 字段 | 可选值 |
| --- | --- |
| `match.type` | `command` 命令 · `keyword` 文本包含 · `regex` 正则（捕获组变 `{arg1}`）· `any` 任意消息 |
| `action.type` | `text` 模板文本 · `random` 多行随机 · `http` 请求接口 · `remote` 转发到你的服务 |
| `options` | `adminOnly` 仅管理员 · `cooldown` 同用户冷却秒数 · `scenes` 生效场景 |

### 模板变量

`{name}` `{user}` `{id}` `{group}` `{text}` `{args}` `{arg1}` `{time}` `{date}` `{random}` `{result}`
（`{result}` 仅 HTTP 类型，取自接口返回值）

### 远程插件协议

Worker 会向你的地址 `POST`：

```json
{ "plugin": { "id": "x", "name": "y" },
  "event": { "text": "...", "command": "...", "args": [], "scene": "group",
             "userId": "...", "userName": "...", "groupId": "...", "messageId": "..." } }
```

返回 `{"reply":"..."}`、`{"replies":["...","..."]}` 或纯文本都可以；填了 Token 会带上
`Authorization: Bearer <token>`。

编辑器里的「试运行」会本地跑一遍匹配与模板渲染，HTTP / 远程类型只展示**将要发出的请求**，不会真的调用。

---

## 写一个插件

**1. 新建 `src/plugins/my-plugin/index.js`**

```js
import { definePlugin } from '../../core/plugin.js';

export default definePlugin({
  name: 'my-plugin',
  displayName: '我的插件',
  version: '1.0.0',
  description: '一个最小示例',

  // 声明配置项，WebUI 自动生成表单
  config: {
    reply: { type: 'string', label: '回复内容', default: 'pong' },
    times: { type: 'number', label: '重复次数', default: 1 },
    enabledFeature: { type: 'boolean', label: '启用某功能', default: true },
    mode: { type: 'select', label: '模式', default: 'a', options: [{ label: 'A', value: 'a' }] },
  },

  commands: [
    {
      name: 'ping',
      alias: ['延迟'],
      description: '测试延迟',
      usage: '/ping',
      handler: async (ctx) => {
        const n = await ctx.scopedStore.incr('calls'); // 插件私有存储
        await ctx.reply(`${ctx.config.reply} #${n}`);
      },
    },
  ],

  // 非命令消息兜底（返回 true 表示已处理）
  async onMessage(ctx) {
    if (!ctx.text.includes('在吗')) return false;
    await ctx.reply('在的 👋');
    return true;
  },

  // 入群、加好友等事件
  async onEvent(ctx, eventName) {
    if (eventName === 'GROUP_ADD_ROBOT') await ctx.reply('大家好，发 /help 看菜单');
  },
});
```

**2. 注册插件** —— `src/plugins/index.js`

```js
import myPlugin from './my-plugin/index.js';
export const pluginDefs = [help, example, aiChat, admin, myPlugin];
```

**3. `npx wrangler deploy`**

> 为什么不支持在网页里上传插件代码？Cloudflare Workers 出于安全禁止运行时 `eval` / `new Function`，
> 所有代码必须在构建期打包。所以「加插件」= 加文件 + 重新部署，而 **开关、配置、日志** 都可以在 WebUI 里热改，
> 这是 Workers 模型下最合理的分工。

### 插件对象字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 唯一标识（小写字母/数字/-/_），也是源码目录名 |
| `displayName` | string | 控制台显示名 |
| `version` / `author` / `description` | string | 元信息 |
| `priority` | number | `onMessage` 执行顺序，越大越先（默认 0） |
| `config` | object | 配置 schema，见下 |
| `commands` | array | `{ name, alias, description, usage, admin, hidden, cooldown, handler }` |
| `onMessage(ctx)` | function | 非命令消息兜底，返回 `true` 截断后续插件 |
| `onEvent(ctx, eventName)` | function | 非消息事件 |
| `onLoad({ store, settings, env })` | function | 实例首次加载时调用 |

### ctx 能力

| 成员 | 说明 |
| --- | --- |
| `ctx.text` | 去掉 @ 与首尾空白的纯文本 |
| `ctx.command` / `ctx.args` / `ctx.rest` | 命令名、参数数组、参数字符串 |
| `ctx.scene` | `group` / `c2c` / `channel` / `dm` |
| `ctx.userId` / `ctx.userName` / `ctx.groupId` | 发送者与群标识（群为 `group_openid`） |
| `ctx.isAdmin` | 是否在管理员名单里 |
| `ctx.config` | 当前插件配置（已按 schema 转换类型） |
| `ctx.reply(text)` | 回复当前会话，自动处理 `msg_id` / `msg_seq` |
| `ctx.sendRaw(payload)` | 透传任意消息体（图片、markdown 等进阶用法） |
| `ctx.scopedStore` | 插件私有 KV：`get / set / del / incr / json / setJson`，支持 TTL |
| `ctx.store` | 全局存储（设置、日志、统计） |
| `ctx.registry` | 插件注册表（做帮助菜单、插件管理时用） |
| `ctx.bot` | QQ API 客户端（`push` 主动推送、`me()` 等） |
| `ctx.env` | Worker 环境变量（`ctx.env.AI` 等） |

### 配置 schema 类型

`string` / `number` / `boolean` / `select`，字段支持 `label`、`default`、`help`、`placeholder`、
`maxLength`（>120 时渲染成多行文本域）、`options`（select 用）、`required`。

保存时会按 schema 做强类型转换并丢弃未知字段，WebUI 提交的非法值会返回 400。

---

## 内置插件

| 插件 | 命令 | 说明 |
| --- | --- | --- |
| `help` | `/help`、`/help <命令>` | 菜单自动从注册表生成，插件增删后自动更新 |
| `example` | `/hello` `/echo` `/roll` `/time` `/id` `/count` `/joke` | 开发模板：命令、配置、关键词回复、私有存储 |
| `admin` | `/plugins` `/enable` `/disable` `/status` | 聊天里管理插件（需先配置管理员） |
| `dynamic` | — | 自定义插件宿主：执行网页上创建的规则 |
| `ai-chat` | `/ai <问题>`、`/ai reset` | 多轮对话，支持 Workers AI 或任意 OpenAI 兼容接口 |

把 `src/plugins/example/` 整个目录复制改名，就是你的新插件骨架。

---

## 控制台 API

全部需要登录（HttpOnly Cookie），`/api/health` 与 `/api/auth/login` 除外。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/login` | `{ password }` |
| GET | `/api/overview` | 概览数据 + 检查清单 |
| GET | `/api/plugins` | 插件列表（含 schema 与当前配置） |
| POST | `/api/plugins/:name/toggle` | `{ enabled }` |
| POST | `/api/plugins/:name/config` | `{ config }` |
| POST | `/api/plugins/:name/reset` | 恢复默认配置 |
| GET / POST | `/api/settings` | 全局设置 |
| GET / DELETE | `/api/logs` | 日志 |
| POST | `/api/playground` | `{ text, scene }` 模拟消息 |
| POST | `/api/qq/test` | 用 `GET /users/@me` 校验凭证 |
| GET | `/api/health` | 公开健康检查 |

---

## 常见问题

**控制台一直显示「未配置密钥」**
`wrangler secret put` 之后需要重新 `deploy`；已部署的旧实例不会自动拿到新 secret。也可以直接在「设置 → QQ 凭证」里填。

**打不开 `xxx.workers.dev` / 回调校验失败**
`workers.dev` 在中国大陆常被 DNS 污染（会解析到 202.160.x.x 之类的地址），你的浏览器和 QQ 平台都可能访问不了。
解决办法：给 Worker 绑定自定义域名 —— Cloudflare 面板 → Workers & Pages → 你的 Worker → Settings → Domains & Routes → Add custom domain，
用 `https://你的域名/webhook` 作为回调地址（域名需要托管在 Cloudflare）。

**回调校验失败 / 验签不匹配**
`QQ_BOT_SECRET` 必须与平台 AppSecret 完全一致且为 32 字节。不一致时 `op=13` 会 500、普通事件会 401，控制台日志会有明确原因。

**群里发消息没反应**
群消息必须 @机器人；确认订阅了 `GROUP_AT_MESSAGE_CREATE`；确认机器人在群内未被禁言；确认群白名单没把它挡掉。

**发消息 403 / 权限不足**
开放平台「功能配置」里开通消息发送与被动回复权限，测试账号加入沙箱。

**数据丢了**
没绑定 D1 时用的是内存存储，实例重启/换机房就没了。绑上 D1 即可（`wrangler.toml` + `schema.sql`）。

**免费额度够用吗**
Workers 每天 10 万次请求、D1 每天 500 万行读、Workers AI 有每日免费 neuron 额度。个人和小群足够。

---

## 安全说明

- 回调使用 Ed25519 验签，公钥由 BotSecret 本地派生，不额外存储密钥
- 事件按 `msg_id` 做 5 分钟幂等，避免 QQ 重推导致重复回复
- 控制台会话是 HMAC 签名 Cookie（HttpOnly），密码只存在 Worker secret 里，不落库
- 插件配置保存前做类型校验与白名单过滤，避免脏数据进入运行时
- 登录失败按 IP 计数，8 次后锁 10 分钟

---

MIT License. 玩得开心。
