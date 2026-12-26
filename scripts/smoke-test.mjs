/**
 * 冒烟测试（纯 Node，不需要 wrangler / Cloudflare 账号）
 * ------------------------------------------------------------------
 * 覆盖：
 *   1. Ed25519 回调验签 + op=13 校验应答（用 Node 的 Ed25519 模拟 QQ 平台）
 *   2. 控制台鉴权、概览、插件开关、插件配置、全局设置
 *   3. 调试台全链路：命令分发 / 关键词回复 / 权限 / 未知命令
 *
 *   node scripts/smoke-test.mjs
 */

import crypto from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setWasmModule } from '../src/core/sandbox.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = await readFile(path.join(root, 'src/webui/index.html'), 'utf8');
const app = createApp({ html });

// 32 字节的假 BotSecret（Ed25519 seed 必须正好 32 字节）
const SECRET = 'x'.repeat(24) + '12345678';
// Node 里手动编译 QuickJS wasm（Worker 里由 wrangler 的 CompiledWasm 规则完成）
setWasmModule(await WebAssembly.compile(await readFile(new URL('../src/vendor/quickjs.wasm', import.meta.url))));

const env = {
  BOT_NAME: 'CloudBot',
  ADMIN_PASSWORD: 'test-pass',
  QQ_APP_ID: '102000001',
  QQ_BOT_SECRET: SECRET,
  SESSION_SECRET: 'smoke-secret',
};

/* ------------------------------------------------------------ 测试工具 */
let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(name);
    console.log(`  ✗ ${name}${extra !== undefined ? `  →  ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

let cookie = '';

async function call(pathname, { method = 'GET', body, headers = {}, env: envOverride = env } = {}) {
  const pending = [];
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  const request = new Request(`http://localhost${pathname}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const res = await app.fetch(request, envOverride, { waitUntil: (p) => pending.push(p) });
  await Promise.allSettled(pending);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return { status: res.status, data, text };
}

const play = (text, scene = 'group') => call('/api/playground', { method: 'POST', body: { text, scene } });
const playAs = (text, user, scene = 'group') => call('/api/playground', { method: 'POST', body: { text, scene, user } });

/** 用 Node 的 Ed25519 模拟 QQ 平台签名 */
const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
const privateKey = crypto.createPrivateKey({
  key: Buffer.concat([pkcs8Prefix, Buffer.from(SECRET, 'utf8')]),
  format: 'der',
  type: 'pkcs8',
});
const publicKey = crypto.createPublicKey(privateKey);
const signPayload = (body, ts) => crypto.sign(null, Buffer.from(ts + body), privateKey).toString('hex');

async function postWebhook(payload, { badSignature = false } = {}) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = badSignature ? 'ab'.repeat(32) : signPayload(body, ts);
  return call('/webhook', {
    method: 'POST',
    body,
    headers: { 'x-signature-ed25519': signature, 'x-signature-timestamp': ts },
  });
}

/* ============================================================ 开始测试 */
console.log('\nCloudBot 冒烟测试\n=================');

section('1. 回调地址校验（op=13）');
{
  const plainToken = 'Arq0D5A61Eg';
  const eventTs = '1725442341';
  const res = await postWebhook({ op: 13, d: { plain_token: plainToken, event_ts: eventTs } });
  check('返回 200', res.status === 200, res.status);
  check('回传 plain_token', res.data && res.data.plain_token === plainToken, res.data);
  const valid = crypto.verify(
    null,
    Buffer.from(eventTs + plainToken),
    publicKey,
    Buffer.from(String(res.data && res.data.signature), 'hex'),
  );
  check('signature 可被平台公钥验证通过', valid === true);
}

section('2. 事件签名安全');
{
  const event = { op: 0, id: 'evt_sig_1', t: 'FRIEND_ADD', d: { openid: 'u1', timestamp: 1 } };
  const bad = await postWebhook(event, { badSignature: true });
  check('错误签名被拒绝（401）', bad.status === 401, bad.status);
  const good = await postWebhook(event);
  check('正确签名被接受（200 + op=12）', good.status === 200 && good.data.op === 12, good.data);
}

section('3. 控制台鉴权');
{
  const anon = await call('/api/overview');
  check('未登录访问 API 返回 401', anon.status === 401, anon.status);

  const wrong = await call('/api/auth/login', { method: 'POST', body: { password: 'nope' } });
  check('错误密码被拒绝', wrong.status === 401, wrong.status);

  const okLogin = await call('/api/auth/login', { method: 'POST', body: { password: 'test-pass' } });
  check('正确密码登录成功', okLogin.status === 200 && okLogin.data.ok === true, okLogin.data);

  const me = await call('/api/auth/me');
  check('会话 Cookie 有效', me.status === 200 && me.data.ok === true, me.data);
}

section('4. 概览与插件列表');
{
  const ov = await call('/api/overview');
  check('概览接口正常', ov.status === 200 && ov.data.ok === true, ov.status);
  check('识别为已配置 QQ 凭证', ov.data.bot && ov.data.bot.configured === true, ov.data.bot);
  check('内存存储被标记（未绑定 D1）', ov.data.bot.store === 'memory', ov.data.bot.store);
  check('上线检查清单有 5 项', Array.isArray(ov.data.checklist) && ov.data.checklist.length === 5, ov.data.checklist && ov.data.checklist.length);

  const list = await call('/api/plugins');
  const names = (list.data.plugins || []).map((p) => p.name);
  check('内置 5 个插件', list.data.plugins.length === 5, names);
  check('包含 dynamic 自定义插件宿主', names.includes('dynamic'), names);
  check('包含 example 示例插件', names.includes('example'), names);
  const example = list.data.plugins.find((p) => p.name === 'example');
  check('示例插件声明了 7 个命令', example.commands.length === 7, example.commands.length);
  check('示例插件默认启用', example.enabled === true);
}

section('5. 示例插件（调试台全链路）');
{
  const hello = await play('/hello 小明');
  check('/hello 命中 example 插件', hello.data.result.plugin === 'example' && hello.data.result.command === 'hello', hello.data.result);
  check('/hello 有回复且带参数', hello.data.replies.length === 1 && hello.data.replies[0].content.includes('小明'), hello.data.replies);

  const echo = await play('/echo 这是一条测试');
  check('/echo 原样返回', echo.data.replies[0].content.includes('这是一条测试'), echo.data.replies);

  const roll = await play('/roll 2d6');
  check('/roll 掷骰子', /2d6/.test(roll.data.replies[0].content), roll.data.replies);

  const time = await play('/time');
  check('/time 返回时间', time.data.replies[0].content.includes('服务器时间'), time.data.replies);

  const id = await play('/id');
  check('/id 返回 openid', id.data.replies[0].content.includes('SIM_USER_10001'), id.data.replies);

  const count1 = await play('/count');
  const count2 = await play('/count');
  const n1 = Number((count1.data.replies[0].content.match(/调用 (\d+) 次/) || [])[1]);
  const n2 = Number((count2.data.replies[0].content.match(/调用 (\d+) 次/) || [])[1]);
  check('插件私有存储可自增', Number.isFinite(n1) && n2 === n1 + 1, `${n1} -> ${n2}`);

  const help = await play('/help');
  check('/help 输出命令菜单', help.data.replies[0].content.includes('命令菜单'), help.data.replies[0].content.slice(0, 60));
  check('菜单里包含 example 的命令', help.data.replies[0].content.includes('/hello'));

  const helpOne = await play('/help roll');
  check('/help <命令> 显示详情', helpOne.data.replies[0].content.includes('掷骰子'), helpOne.data.replies);

  const keyword = await play('你好呀');
  check('关键词自动回复（onMessage）', keyword.data.result.plugin === 'example' && keyword.data.replies.length > 0, keyword.data.result);

  const c2c = await play('/hello', 'c2c');
  check('私聊场景可用', c2c.data.result.handled === true && c2c.data.replies.length === 1, c2c.data.result);
}

section('6. 插件配置（WebUI 表单 → 立即生效）');
{
  const save = await call('/api/plugins/example/config', { method: 'POST', body: { config: { greeting: '早啊', replyPrefix: '[Bot] ', maxEchoLength: 10, enableKeyword: true, keyword: '在吗' } } });
  check('保存配置成功', save.status === 200 && save.data.config.greeting === '早啊', save.data);

  const hello = await play('/hello 云宝');
  check('新配置立即生效（前缀 + 招呼语）', hello.data.replies[0].content.startsWith('[Bot] 早啊'), hello.data.replies[0].content);

  const truncate = await play('/echo 一二三四五六七八九十十一');
  check('maxEchoLength 生效', truncate.data.replies[0].content.includes('已截断'), truncate.data.replies[0].content);

  const badCfg = await call('/api/plugins/example/config', { method: 'POST', body: { config: { maxEchoLength: 'abc' } } });
  check('非法数字配置被拒绝', badCfg.status === 400, badCfg.data);

  const reset = await call('/api/plugins/example/reset', { method: 'POST' });
  check('恢复默认配置', reset.status === 200 && reset.data.config.greeting === '你好', reset.data);
}

section('7. 插件开关');
{
  const off = await call('/api/plugins/example/toggle', { method: 'POST', body: { enabled: false } });
  check('禁用示例插件', off.data.enabled === false, off.data);

  const disabled = await play('/hello');
  check('禁用后命令不再响应', disabled.data.result.handled !== true || disabled.data.result.plugin !== 'example', disabled.data.result);
  check('给出来自分发器的未知命令提示', disabled.data.replies[0] && disabled.data.replies[0].content.includes('没有这个命令'), disabled.data.replies);
  const unknownC2C = await play('/nope', 'c2c');
  check('私聊里未知命令也会回复（不会静默）', unknownC2C.data.replies.length === 1 && unknownC2C.data.replies[0].content.includes('没有这个命令'), unknownC2C.data.replies);

  await call('/api/plugins/example/toggle', { method: 'POST', body: { enabled: true } });
  const back = await play('/hello 回来了');
  check('重新启用后恢复响应', back.data.result.plugin === 'example', back.data.result);
}

section('8. 管理员与权限');
{
  const denied = await play('/plugins');
  check('非管理员无法执行管理命令', denied.data.result.denied === true, denied.data.result);
  check('提示仅管理员可用', denied.data.replies[0].content.includes('仅管理员'), denied.data.replies);

  await call('/api/settings', { method: 'POST', body: { settings: { admins: 'SIM_USER_10001' } } });
  const allowed = await play('/plugins');
  check('配置管理员后可以执行', allowed.data.result.command === 'plugins' && allowed.data.replies[0].content.includes('插件列表'), allowed.data.replies);
}

section('9. 全局设置');
{
  await call('/api/settings', { method: 'POST', body: { settings: { prefix: '!' } } });
  const bang = await play('!help');
  check('自定义命令前缀生效', bang.data.result.command === 'help', bang.data.result);

  const old = await play('/help');
  check('旧前缀不再作为命令', old.data.result.command !== 'help', old.data.result);

  await call('/api/settings', { method: 'POST', body: { settings: { prefix: '/', rateLimit: 0 } } });
  const settings = await call('/api/settings');
  check('设置已持久化', settings.data.settings.prefix === '/' && settings.data.settings.admins === 'SIM_USER_10001', settings.data.settings);
  check('机器人昵称未被局部更新重置', settings.data.settings.botName === 'CloudBot', settings.data.settings.botName);
}

section('10. 日志、统计与健康检查');
{
  const logs = await call('/api/logs?limit=20');
  check('日志接口有记录', logs.status === 200 && logs.data.logs.length > 0, logs.data.logs && logs.data.logs.length);

  const ov = await call('/api/overview');
  check('命令计数已累加', ov.data.stats.commands > 0, ov.data.stats);

  const health = await call('/api/health');
  check('健康检查公开可访问', health.status === 200 && health.data.ok === true, health.data);

  const home = await call('/');
  check('WebUI 首页可访问', home.status === 200 && home.text.includes('CloudBot 控制台'), home.status);
}

section('11. 热加载插件（网页创建，保存即生效）');
{
  const keywordRule = {
    id: 'dyn-keyword',
    name: '关键词测试',
    enabled: true,
    match: { type: 'keyword', keywords: ['查天气'] },
    action: { type: 'text', text: '好的 {name}，正在查 {text}' },
    options: { adminOnly: false, cooldown: 0, scenes: ['group', 'c2c'] }
  };

  const created = await call('/api/dynamic', { method: 'POST', body: { plugin: keywordRule } });
  check('创建热加载规则', created.status === 200 && created.data.created === true && created.data.plugin.trigger.includes('查天气'), created.data);
  check('返回触发方式描述', created.data.plugin.trigger === '关键词 查天气', created.data.plugin.trigger);

  const hit = await play('帮我查天气');
  check('关键词规则立即生效（无需重启）', hit.data.result.plugin === 'dynamic' && hit.data.replies[0].content.includes('调试用户'), hit.data.replies);

  const list = await call('/api/dynamic');
  check('规则出现在列表中', list.data.plugins.length === 1 && list.data.plugins[0].id === 'dyn-keyword', list.data.plugins);

  // 改成命令触发 + 正则捕获组
  const cmdRule = {
    id: 'dyn-cmd',
    name: '命令测试',
    enabled: true,
    match: { type: 'command', command: 'greet', alias: ['打招呼'] },
    action: { type: 'text', text: '你好，{arg1}' },
    options: { cooldown: 0, scenes: ['group', 'c2c'] }
  };
  await call('/api/dynamic', { method: 'POST', body: { plugin: cmdRule } });
  const aliasHit = await play('/打招呼 小明');
  check('命令别名 + 参数变量 {arg1}', aliasHit.data.result.plugin === 'dynamic' && aliasHit.data.replies[0].content === '你好，小明', aliasHit.data.replies);

  const regexRule = {
    id: 'dyn-regex',
    name: '正则测试',
    enabled: true,
    match: { type: 'regex', pattern: '^查\\s*(\\S+)$' },
    action: { type: 'text', text: '查询目标：{arg1}' },
    options: { cooldown: 0, scenes: ['group', 'c2c'] }
  };
  await call('/api/dynamic', { method: 'POST', body: { plugin: regexRule } });
  const reHit = await play('查 上海');
  check('正则触发 + 捕获组', reHit.data.result.plugin === 'dynamic' && reHit.data.replies[0].content === '查询目标：上海', reHit.data.replies);

  const httpRule = {
    id: 'dyn-http',
    name: '接口测试',
    enabled: true,
    match: { type: 'command', command: 'api' },
    action: { type: 'http', method: 'GET', url: 'https://example.com/api?q={arg1}', jsonPath: 'data.text', text: '结果：{result}' },
    options: { cooldown: 0, scenes: ['group'] }
  };
  const dry = await call('/api/dynamic/test', { method: 'POST', body: { plugin: httpRule, text: '/api 北京' } });
  check('试运行：命中并返回将发出的请求', dry.data.matched === true && dry.data.preview.request.url.includes('q=北京'), dry.data.preview);

  const remoteRule = {
    id: 'dyn-remote',
    name: '远程测试',
    enabled: true,
    match: { type: 'command', command: 'remote' },
    action: { type: 'remote', url: 'https://example.com/plugin', token: 'tkn' },
    options: { cooldown: 0 }
  };
  const remoteDry = await call('/api/dynamic/test', { method: 'POST', body: { plugin: remoteRule, text: '/remote hi' } });
  check('试运行：远程插件请求带 Token 与事件体', remoteDry.data.preview.request.headers.Authorization === 'Bearer tkn' && remoteDry.data.preview.request.body.includes('/remote hi'), remoteDry.data.preview.request.headers);

  const badRule = await call('/api/dynamic', { method: 'POST', body: { plugin: { id: 'BAD ID', name: '', match: { type: 'command' }, action: { type: 'text' } } } });
  check('非法定义被拒绝', badRule.status === 400 && badRule.data.errors.length >= 2, badRule.data);

  // 管理员限制
  const adminRule = { id: 'dyn-admin', name: '管理员规则', enabled: true, match: { type: 'command', command: 'secret' }, action: { type: 'text', text: 'secret-ok' }, options: { adminOnly: true, cooldown: 0, scenes: ['group'] } };
  await call('/api/dynamic', { method: 'POST', body: { plugin: adminRule } });
  const denied = await playAs('/secret', 'SIM_USER_20002');
  check('adminOnly 规则对普通用户不响应', !denied.data.replies.some((r) => r.content.includes('secret-ok')), denied.data.replies);
  const allowed = await play('/secret'); // 上一节已把 SIM_USER_10001 设为管理员
  check('adminOnly 规则对管理员生效', allowed.data.replies.some((r) => r.content.includes('secret-ok')), allowed.data.replies);

  const toggleOff = await call('/api/dynamic/dyn-keyword/toggle', { method: 'POST', body: { enabled: false } });
  check('禁用规则', toggleOff.data.enabled === false, toggleOff.data);
  const noHit = await play('帮我查天气');
  check('禁用后不再响应', !noHit.data.replies.some((r) => r.content.includes('正在查')), noHit.data.replies);

  const del = await call('/api/dynamic/dyn-regex', { method: 'DELETE' });
  check('删除规则', del.status === 200, del.data);
  const afterDel = await play('查 上海');
  check('删除后不再响应', !afterDel.data.replies.some((r) => r.content.includes('查询目标')), afterDel.data.replies);

  const helpMenu = await play('/help');
  check('帮助菜单包含自定义插件的命令', helpMenu.data.replies[0].content.includes('greet') && helpMenu.data.replies[0].content.includes('自定义插件'), helpMenu.data.replies[0].content.slice(0, 300));
}

section('12. 网页配置 QQ 凭证（没有 wrangler secret 时也能跑）');
{
  const envNoCred = { ...env, QQ_APP_ID: '', QQ_BOT_SECRET: '' };

  const before = await call('/api/qq/credentials', { env: envNoCred });
  check('未配置时 source=none', before.data.source === 'none' && before.data.hasSecret === false, before.data);
  check('环境变量未设置时可编辑', before.data.envLocked === false, before.data);

  const locked = await call('/api/qq/credentials');
  check('环境变量存在时锁定网页配置', locked.data.envLocked === true && locked.data.source === 'env', locked.data);

  const bad = await call('/api/qq/credentials', { env: envNoCred, method: 'POST', body: { appId: 'abc', secret: 'short' } });
  check('非法凭证被拒绝', bad.status === 400 && bad.data.errors.length === 2, bad.data);

  const saved = await call('/api/qq/credentials', { env: envNoCred, method: 'POST', body: { appId: '102000009', secret: 'z'.repeat(32) } });
  check('凭证保存到数据库', saved.status === 200 && saved.data.source === 'db', saved.data);

  const after = await call('/api/qq/credentials', { env: envNoCred });
  check('AppID 打码展示', after.data.appId === '1020*0009' && after.data.hasSecret === true, after.data);

  const ov = await call('/api/overview', { env: envNoCred });
  check('概览显示凭证来自数据库', ov.data.bot.configured === true && ov.data.bot.credentialSource === 'db', ov.data.bot);

  const pub2 = crypto.createPublicKey(crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, Buffer.from('z'.repeat(32))]),
    format: 'der',
    type: 'pkcs8',
  }));
  const validation = await call('/webhook', {
    env: envNoCred,
    method: 'POST',
    body: JSON.stringify({ op: 13, d: { plain_token: 'q1', event_ts: '1725442341' } }),
  });
  const okSig = crypto.verify(null, Buffer.from('1725442341q1'), pub2, Buffer.from(String(validation.data.signature), 'hex'));
  check('op13 用数据库里的密钥签名', okSig === true, validation.data);

  const cleared = await call('/api/qq/credentials', { env: envNoCred, method: 'DELETE' });
  check('清除数据库凭证', cleared.status === 200 && cleared.data.source === 'none', cleared.data);
}


section('13. 代码插件（QuickJS 沙箱，上传 JS 直接跑）');
{
  const src = [
    'definePlugin({',
    '  commands: {',
    '    ping(ctx) {',
    '      ctx.log("called by " + ctx.userName);',
    '      ctx.reply("pong " + ctx.args.join(","));',
    '    },',
    '  },',
    '  onMessage(ctx) {',
    '    if (!ctx.text.includes("打招呼")) return false;',
    '    const arr = [1, 2, 3].map((x) => x * 2).join("-");',
    '    ctx.reply("你好 " + ctx.userName + " " + arr);',
    '    return true;',
    '  },',
    '});',
  ].join('\n');

  const created = await call('/api/dynamic', {
    method: 'POST',
    body: { plugin: { id: 'js-demo', name: 'JS 示例', kind: 'js', enabled: true, source: src, options: { cooldown: 0, scenes: ['group', 'c2c'] } } },
  });
  check('创建代码插件', created.status === 200 && created.data.plugin.kind === 'js', created.data);

  const ping = await play('/ping a b');
  check('代码插件响应命令', ping.data.result.plugin === 'dynamic' && ping.data.replies[0].content === 'pong a,b', ping.data);

  const hello = await playAs('跟我打招呼吧', 'SIM_USER_40004');
  check('代码插件 onMessage 生效', hello.data.replies.some((r) => r.content.includes('你好 调试用户 2-4-6')), hello.data.replies);

  const dry = await call('/api/dynamic/test', { method: 'POST', body: { plugin: { id: 'js-demo', name: 'JS 示例', kind: 'js', source: src }, text: '/ping x' } });
  check('试运行走沙箱并返回结果', dry.data.js === true && dry.data.preview.replies[0] === 'pong x', dry.data.preview);

  const bad = await call('/api/dynamic', { method: 'POST', body: { plugin: { id: 'js-empty', name: '空', kind: 'js', source: '' } } });
  check('空代码被拒绝', bad.status === 400, bad.data);

  const errSrc = 'definePlugin({ onMessage(ctx) { throw new Error("boom"); } });';
  await call('/api/dynamic', { method: 'POST', body: { plugin: { id: 'js-err', name: '会报错', kind: 'js', enabled: true, source: errSrc, options: { scenes: ['group'] } } } });
  const errRes = await play('随便说点什么');
  check('代码抛错不会崩', Array.isArray(errRes.data.replies) && errRes.data.replies.length === 0, errRes.data.replies);

  const loopSrc = 'definePlugin({ onMessage(ctx) { while (true) {} } });';
  await call('/api/dynamic', { method: 'POST', body: { plugin: { id: 'js-loop', name: '死循环', kind: 'js', enabled: true, source: loopSrc, options: { scenes: ['group'] } } } });
  const t0 = Date.now();
  const loopRes = await play('再来一条');
  const cost = Date.now() - t0;
  check('死循环被超时掐断', cost < 4000 && Array.isArray(loopRes.data.replies), { cost });

  for (const id of ['js-demo', 'js-err', 'js-loop']) await call('/api/dynamic/' + id, { method: 'DELETE' });
  const after = await play('/ping');
  check('删除后代码插件不再响应', !after.data.replies.some((r) => String(r.content).startsWith('pong')), after.data.replies);
}

/* ============================================================ 汇总 */
console.log(`\n=================`);
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
if (fail) {
  console.log('失败用例：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('全部通过 ✅\n');
