/**
 * llm.js —— 模型接入层
 *
 * 两种接入方式，切换只需改设置里的 provider：
 *   1. openai —— 直连任意 OpenAI 兼容接口（DeepSeek / 通义 / Kimi / 本地 ollama 都行）
 *   2. proxy  —— 自建后端代理，浏览器端不持有 Key（推荐上线后用）
 *
 * 后端契约（proxy 模式）：
 *   POST {proxyUrl}
 *   req:  { model: string, messages: [{role, content}], json?: boolean }
 *   res:  { content: string }  或  { error: string }
 */

import { settings } from './store.js';

export function status() {
  const s = settings();
  if (s.provider === 'proxy') {
    return { ready: true, mode: 'proxy', label: `代理 · ${s.model || '未指定模型'}` };
  }
  if (s.apiKey) {
    return { ready: true, mode: 'openai', label: s.model || '已配置' };
  }
  return { ready: false, mode: 'none', label: '未配置模型 · 点设置接入' };
}

function normalizeBase(url) {
  const u = (url || '').trim().replace(/\/+$/, '');
  if (!u) throw new Error('请先填写 Base URL');
  if (/\/chat\/completions$/.test(u)) return u;
  return `${u}/chat/completions`;
}

function explainHttpError(statusCode, bodyText) {
  if (statusCode === 401 || statusCode === 403) return 'API Key 无效或没有权限（401/403）';
  if (statusCode === 404) return '接口地址不对，检查 Base URL 是否少了或多了 /v1（404）';
  if (statusCode === 429) return '触发限流或额度用尽（429），稍后再试';
  if (statusCode >= 500) return `模型服务端异常（${statusCode}）`;
  const snippet = (bodyText || '').slice(0, 160);
  return `请求失败（${statusCode}）${snippet ? '：' + snippet : ''}`;
}

/**
 * 发起一次对话补全，返回纯文本内容。
 * @param {{messages: Array<{role:string, content:string}>, json?: boolean, temperature?: number, signal?: AbortSignal}} opts
 */
export async function chat({ messages, json = false, temperature = 0.2, signal } = {}) {
  const s = settings();

  if (s.provider === 'proxy') {
    const url = (s.proxyUrl || '').trim();
    if (!url) throw new Error('请填写代理地址');
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: s.model, messages, json }),
        signal,
      });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new Error('连不上代理服务，检查地址与网络');
    }
    const text = await res.text();
    if (!res.ok) throw new Error(explainHttpError(res.status, text));
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('代理返回的不是 JSON');
    }
    if (data.error) throw new Error(data.error);
    if (typeof data.content !== 'string') throw new Error('代理返回缺少 content 字段');
    return data.content;
  }

  // 直连模式
  if (!s.apiKey) throw new Error('还没配置 API Key，去「设置」填一下');

  const body = {
    model: s.model || 'deepseek-chat',
    messages,
    temperature,
    stream: false,
  };
  if (json) body.response_format = { type: 'json_object' };

  let res;
  try {
    res = await fetch(normalizeBase(s.baseUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${s.apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('网络请求失败，可能是跨域限制或断网');
  }

  const text = await res.text();
  if (!res.ok) throw new Error(explainHttpError(res.status, text));

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('接口返回的不是 JSON');
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('接口返回缺少 choices[0].message.content');
  return content;
}

/** 测试连接：发一句最短的话，验证 Key / 地址 / 模型名 */
export async function testConnection() {
  const t0 = performance.now();
  const reply = await chat({
    messages: [{ role: 'user', content: '只回复两个字：在线' }],
    temperature: 0,
  });
  const ms = Math.round(performance.now() - t0);
  return { reply: reply.trim().slice(0, 40), ms };
}
