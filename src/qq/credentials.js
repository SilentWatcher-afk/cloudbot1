/**
 * QQ 凭证解析
 * ------------------------------------------------------------------
 * 优先用 Worker 环境变量（wrangler secret，推荐）；
 * 没有时退回数据库里保存的凭证 —— 这样在网页上填一次就能跑，
 * 不用碰命令行（代价是密钥明文存在 D1，仅建议在无法用 secret 时使用）。
 */

export const CRED_APP_ID = 'qq_app_id';
export const CRED_SECRET = 'qq_bot_secret';

export async function resolveCredentials(store, env = {}) {
  const envAppId = env.QQ_APP_ID || '';
  const envSecret = env.QQ_BOT_SECRET || '';
  if (envAppId && envSecret) {
    return { appId: envAppId, secret: envSecret, source: 'env' };
  }
  const dbAppId = (await store.getSetting(CRED_APP_ID, '')) || '';
  const dbSecret = (await store.getSetting(CRED_SECRET, '')) || '';
  if (dbAppId && dbSecret) {
    return { appId: dbAppId, secret: dbSecret, source: 'db' };
  }
  return { appId: envAppId || dbAppId, secret: envSecret || dbSecret, source: 'none' };
}

export async function saveCredentials(store, { appId, secret }) {
  await store.setSetting(CRED_APP_ID, appId);
  await store.setSetting(CRED_SECRET, secret);
  await store.kvDelete(`qq:token:${appId}`);
}

export async function clearCredentials(store) {
  await store.deleteSetting(CRED_APP_ID);
  await store.deleteSetting(CRED_SECRET);
}

export function maskAppId(appId) {
  const value = String(appId || '');
  if (!value) return '';
  if (value.length <= 6) return value.replace(/.(?=.{2})/g, '*');
  return `${value.slice(0, 4)}${'*'.repeat(Math.max(0, value.length - 8))}${value.slice(-4)}`;
}
