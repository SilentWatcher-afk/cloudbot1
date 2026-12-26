/**
 * 统一存储适配层
 * ------------------------------------------------------------------
 * 优先使用 D1（env.DB），未绑定时退化为进程内内存存储，
 * 保证「零配置克隆下来就能跑」。对外暴露同一套异步 API。
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS plugin_state (name TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, config TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, expire_at INTEGER);
CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, level TEXT, source TEXT, message TEXT);
CREATE TABLE IF NOT EXISTS stats (key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs (ts);
`;

const MEM_KEY = '__CLOUDBOT_MEMORY__';

function memory() {
  if (!globalThis[MEM_KEY]) {
    globalThis[MEM_KEY] = {
      settings: new Map(),
      plugins: new Map(),
      kv: new Map(),
      logs: [],
      seq: 1,
      stats: new Map(),
    };
  }
  return globalThis[MEM_KEY];
}

/* ------------------------------------------------------------------ D1 */

function d1Store(db) {
  let ready = null;
  const init = () => {
    if (!ready) ready = db.exec(SCHEMA).catch((err) => { ready = null; throw err; });
    return ready;
  };
  const parse = (s, fallback) => {
    if (s == null || s === '') return fallback;
    try { return JSON.parse(s); } catch { return fallback; }
  };

  return {
    kind: 'd1',

    async getSetting(key, fallback = null) {
      await init();
      const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
      return row ? row.value : fallback;
    },
    async setSetting(key, value) {
      await init();
      await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .bind(key, String(value)).run();
    },
    async allSettings() {
      await init();
      const { results } = await db.prepare('SELECT key, value FROM settings').all();
      const out = {};
      for (const row of results || []) out[row.key] = row.value;
      return out;
    },
    async deleteSetting(key) {
      await init();
      await db.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
    },

    async listPluginStates() {
      await init();
      const { results } = await db.prepare('SELECT name, enabled, config FROM plugin_state').all();
      const out = {};
      for (const row of results || []) {
        out[row.name] = { enabled: row.enabled !== 0, config: parse(row.config, {}) };
      }
      return out;
    },
    async getPluginState(name) {
      const states = await this.listPluginStates();
      return states[name] || null;
    },
    async setPluginState(name, { enabled, config }) {
      await init();
      const cur = await this.getPluginState(name);
      const nextEnabled = enabled === undefined ? (cur ? cur.enabled : true) : !!enabled;
      const nextConfig = config === undefined ? (cur ? cur.config : {}) : config;
      await db.prepare(
        `INSERT INTO plugin_state (name, enabled, config, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, config = excluded.config, updated_at = excluded.updated_at`,
      ).bind(name, nextEnabled ? 1 : 0, JSON.stringify(nextConfig || {}), Date.now()).run();
      return { enabled: nextEnabled, config: nextConfig || {} };
    },
    async deletePluginState(name) {
      await init();
      await db.prepare('DELETE FROM plugin_state WHERE name = ?').bind(name).run();
    },

    async kvGet(key) {
      await init();
      const row = await db.prepare('SELECT v, expire_at FROM kv WHERE k = ?').bind(key).first();
      if (!row) return null;
      if (row.expire_at && row.expire_at < Date.now()) {
        await db.prepare('DELETE FROM kv WHERE k = ?').bind(key).run();
        return null;
      }
      return row.v;
    },
    async kvSet(key, value, ttlSeconds = 0) {
      await init();
      const expireAt = ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0;
      await db.prepare('INSERT INTO kv (k, v, expire_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, expire_at = excluded.expire_at')
        .bind(key, String(value), expireAt).run();
    },
    async kvDelete(key) {
      await init();
      await db.prepare('DELETE FROM kv WHERE k = ?').bind(key).run();
    },

    async log(entry) {
      await init();
      await db.prepare('INSERT INTO logs (ts, level, source, message) VALUES (?, ?, ?, ?)')
        .bind(Date.now(), entry.level || 'info', entry.source || 'bot', String(entry.message || '').slice(0, 1000)).run();
      // 极低成本的概率性清理，避免日志表无限增长
      if (Math.random() < 0.02) {
        await db.prepare('DELETE FROM logs WHERE ts < ?').bind(Date.now() - 7 * 864e5).run();
      }
    },
    async logs(limit = 100) {
      await init();
      const { results } = await db.prepare('SELECT id, ts, level, source, message FROM logs ORDER BY id DESC LIMIT ?')
        .bind(Math.min(Number(limit) || 100, 500)).all();
      return results || [];
    },
    async clearLogs() {
      await init();
      await db.prepare('DELETE FROM logs').run();
    },

    async bumpStat(key, delta = 1) {
      await init();
      await db.prepare('INSERT INTO stats (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = value + excluded.value')
        .bind(key, delta).run();
    },
    async stats() {
      await init();
      const { results } = await db.prepare('SELECT key, value FROM stats').all();
      const out = {};
      for (const row of results || []) out[row.key] = row.value;
      return out;
    },
  };
}

/* --------------------------------------------------------------- memory */

function memoryStore() {
  const m = memory();
  const parse = (s, fallback) => {
    if (s == null) return fallback;
    try { return JSON.parse(s); } catch { return fallback; }
  };

  return {
    kind: 'memory',

    async getSetting(key, fallback = null) {
      return m.settings.has(key) ? m.settings.get(key) : fallback;
    },
    async setSetting(key, value) { m.settings.set(key, String(value)); },
    async allSettings() { return Object.fromEntries(m.settings); },
    async deleteSetting(key) { m.settings.delete(key); },

    async listPluginStates() {
      return Object.fromEntries(
        [...m.plugins].map(([name, v]) => [name, { enabled: v.enabled, config: parse(v.config, {}) }]),
      );
    },
    async getPluginState(name) {
      const v = m.plugins.get(name);
      return v ? { enabled: v.enabled, config: parse(v.config, {}) } : null;
    },
    async setPluginState(name, { enabled, config }) {
      const cur = m.plugins.get(name);
      const next = {
        enabled: enabled === undefined ? (cur ? cur.enabled : true) : !!enabled,
        config: JSON.stringify(config === undefined ? (cur ? parse(cur.config, {}) : {}) : config || {}),
      };
      m.plugins.set(name, next);
      return { enabled: next.enabled, config: parse(next.config, {}) };
    },
    async deletePluginState(name) { m.plugins.delete(name); },

    async kvGet(key) {
      const hit = m.kv.get(key);
      if (!hit) return null;
      if (hit.expireAt && hit.expireAt < Date.now()) { m.kv.delete(key); return null; }
      return hit.v;
    },
    async kvSet(key, value, ttlSeconds = 0) {
      m.kv.set(key, { v: String(value), expireAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0 });
    },
    async kvDelete(key) { m.kv.delete(key); },

    async log(entry) {
      m.logs.push({
        id: m.seq++,
        ts: Date.now(),
        level: entry.level || 'info',
        source: entry.source || 'bot',
        message: String(entry.message || '').slice(0, 1000),
      });
      if (m.logs.length > 500) m.logs.splice(0, m.logs.length - 500);
    },
    async logs(limit = 100) {
      return m.logs.slice(-Math.min(Number(limit) || 100, 500)).reverse();
    },
    async clearLogs() { m.logs.length = 0; },

    async bumpStat(key, delta = 1) { m.stats.set(key, (m.stats.get(key) || 0) + delta); },
    async stats() { return Object.fromEntries(m.stats); },
  };
}

export function createStore(env) {
  return env && env.DB ? d1Store(env.DB) : memoryStore();
}
