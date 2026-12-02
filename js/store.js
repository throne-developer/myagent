/**
 * store.js —— 本地存储层
 *
 * 设计原则：所有读写都经过这里，UI 不直接碰 localStorage。
 * 以后要接云端同步，只需实现 remote 适配器并在 patch() 里挂钩，
 * 其余代码不用动。
 */

const KEY = 'dingpa.state.v1';

const DEFAULTS = {
  version: 1,
  settings: {
    provider: 'openai',            // 'openai' 直连 | 'proxy' 自建后端
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
    proxyUrl: '/api/chat',
    allowWebTools: false,
  },
  runs: [],     // 任务执行记录
  todos: [],    // 待办
  notes: [],    // 笔记
  reminders: [], // 提醒（时间戳 + 文本）
};

let cache = null;

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export function load() {
  if (cache) return cache;
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  const base = clone(DEFAULTS);
  if (!raw) {
    cache = base;
    return cache;
  }
  try {
    const parsed = JSON.parse(raw);
    cache = {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      todos: Array.isArray(parsed.todos) ? parsed.todos : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
    };
  } catch {
    cache = base;
  }
  return cache;
}

export function save(state) {
  cache = state;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('本地存储写入失败', err);
  }
  remote.push(state).catch(() => {});
}

/** 读取 → 修改 → 写回 */
export function patch(mutator) {
  const state = load();
  const result = mutator(state);
  save(state);
  return result;
}

export function settings() {
  return load().settings;
}

export function updateSettings(patchObj) {
  return patch((s) => {
    s.settings = { ...s.settings, ...patchObj };
    return s.settings;
  });
}

export function reset() {
  cache = clone(DEFAULTS);
  try {
    localStorage.removeItem(KEY);
  } catch {}
  return cache;
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 云端同步适配器（预留）
 * ------------------------------------------------------------
 * 要接后端时，把 enabled 改成 true，并实现 pull/push。
 * 约定：
 *   POST {endpoint}/sync/pull  -> { state }
 *   POST {endpoint}/sync/push  <- { state } -> { ok: true, updatedAt }
 * 冲突策略建议：以 updatedAt 较新的一方为准，runs 取并集。
 */
export const remote = {
  enabled: false,
  endpoint: '',
  async pull() {
    if (!this.enabled) return null;
    const res = await fetch(`${this.endpoint}/sync/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) throw new Error(`同步失败 ${res.status}`);
    return (await res.json()).state || null;
  },
  async push(state) {
    if (!this.enabled) return;
    await fetch(`${this.endpoint}/sync/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state }),
      keepalive: true,
    });
  },
};
