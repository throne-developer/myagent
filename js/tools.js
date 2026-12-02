/**
 * tools.js —— 工具注册表
 *
 * 每个工具：{ label, desc, params, run(args) -> string }
 * run 返回字符串（给模型和用户看的结果），抛错表示失败。
 * 新增工具只要往 TOOLS 里加一项，agent 会自动发现。
 */

import { load, patch, uid, settings } from './store.js';

/* ---------------- 安全计算器 ---------------- */

const PREC = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3 };

function tokenize(expr) {
  const cleaned = expr.replace(/[×✕x]/gi, '*').replace(/[÷]/g, '/').replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/\s+/g, '');
  if (!/^[0-9+\-*/%^().]+$/.test(cleaned)) {
    throw new Error('表达式里只能有数字和 + - * / % ^ ( )');
  }
  const tokens = cleaned.match(/(\d+(?:\.\d+)?|\.\d+|[+\-*/%^()])/g);
  if (!tokens) throw new Error('没有可计算的表达式');
  return tokens;
}

function toRPN(tokens) {
  const out = [];
  const ops = [];
  let prev = null;
  for (const tk of tokens) {
    if (/^[\d.]/.test(tk)) {
      out.push(parseFloat(tk));
    } else if (tk === '(') {
      ops.push(tk);
    } else if (tk === ')') {
      while (ops.length && ops[ops.length - 1] !== '(') out.push(ops.pop());
      if (!ops.length) throw new Error('括号不匹配');
      ops.pop();
    } else {
      // 一元负号
      if (tk === '-' && (prev === null || prev === '(' || prev in PREC)) {
        out.push(0);
      }
      while (
        ops.length &&
        ops[ops.length - 1] !== '(' &&
        (PREC[ops[ops.length - 1]] > PREC[tk] ||
          (PREC[ops[ops.length - 1]] === PREC[tk] && tk !== '^'))
      ) {
        out.push(ops.pop());
      }
      ops.push(tk);
    }
    prev = tk;
  }
  while (ops.length) {
    const op = ops.pop();
    if (op === '(') throw new Error('括号不匹配');
    out.push(op);
  }
  return out;
}

function evalRPN(rpn) {
  const st = [];
  for (const tk of rpn) {
    if (typeof tk === 'number') {
      st.push(tk);
    } else {
      const b = st.pop();
      const a = st.pop();
      if (a === undefined || b === undefined) throw new Error('表达式不完整');
      let v;
      switch (tk) {
        case '+': v = a + b; break;
        case '-': v = a - b; break;
        case '*': v = a * b; break;
        case '/': if (b === 0) throw new Error('除数为 0'); v = a / b; break;
        case '%': if (b === 0) throw new Error('除数为 0'); v = a % b; break;
        case '^': v = a ** b; break;
        default: throw new Error(`未知运算符 ${tk}`);
      }
      st.push(v);
    }
  }
  if (st.length !== 1) throw new Error('表达式不完整');
  return st[0];
}

function formatNumber(n) {
  if (!Number.isFinite(n)) throw new Error('结果不是有效数字');
  const rounded = Math.round(n * 1e10) / 1e10;
  return Number.isInteger(rounded)
    ? rounded.toLocaleString('zh-CN')
    : rounded.toLocaleString('zh-CN', { maximumFractionDigits: 10 });
}

/* ---------------- 时间辅助 ---------------- */

function fmtTime(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${week} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ---------------- 工具定义 ---------------- */

export const TOOLS = {
  'time.now': {
    label: '查当前时间',
    desc: '获取设备当前的日期与时间',
    params: {},
    run() {
      const now = new Date();
      return `现在：${fmtTime(now)}\nISO：${now.toISOString()}\n时区：${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
    },
  },

  calc: {
    label: '计算',
    desc: '计算一个数学表达式，支持 + - * / % ^ 和括号',
    params: { expression: 'string — 要计算的表达式，如 (1280+340)*0.85' },
    run({ expression }) {
      if (!expression || typeof expression !== 'string') throw new Error('缺少 expression 参数');
      const value = evalRPN(toRPN(tokenize(expression)));
      return `${expression.trim()} = ${formatNumber(value)}`;
    },
  },

  'todo.add': {
    label: '加待办',
    desc: '新增一条待办事项',
    params: { text: 'string — 待办内容' },
    run({ text }) {
      const content = String(text || '').trim();
      if (!content) throw new Error('待办内容不能为空');
      const item = { id: uid('todo'), text: content, done: false, createdAt: Date.now() };
      patch((s) => s.todos.push(item));
      return `已加入待办：${content}\n当前未完成 ${load().todos.filter((t) => !t.done).length} 条`;
    },
  },

  'todo.list': {
    label: '看待办',
    desc: '列出待办事项，可按全部 / 未完成 / 已完成筛选',
    params: { filter: 'string — all | open | done，默认 open' },
    run({ filter = 'open' } = {}) {
      const all = load().todos;
      const list = filter === 'all' ? all : filter === 'done' ? all.filter((t) => t.done) : all.filter((t) => !t.done);
      if (!list.length) {
        const name = filter === 'done' ? '已完成' : filter === 'all' ? '' : '未完成';
        return `没有${name}的待办。`;
      }
      return list
        .map((t, i) => `${i + 1}. ${t.done ? '[x]' : '[ ]'} ${t.text}`)
        .join('\n') + `\n\n共 ${list.length} 条`;
    },
  },

  'todo.complete': {
    label: '完成待办',
    desc: '把包含指定关键词的待办标记为已完成',
    params: { query: 'string — 待办里的关键词' },
    run({ query }) {
      const q = String(query || '').trim();
      if (!q) throw new Error('需要提供待办关键词');
      const open = load().todos.filter((t) => !t.done);
      const hit = open.find((t) => t.text.includes(q));
      if (!hit) throw new Error(`没找到包含「${q}」的未完成待办`);
      patch((s) => {
        const t = s.todos.find((x) => x.id === hit.id);
        if (t) t.done = true;
      });
      return `已完成：${hit.text}`;
    },
  },

  'note.save': {
    label: '记笔记',
    desc: '保存一条笔记到本地',
    params: { text: 'string — 笔记内容' },
    run({ text }) {
      const content = String(text || '').trim();
      if (!content) throw new Error('笔记内容不能为空');
      patch((s) => s.notes.push({ id: uid('note'), text: content, createdAt: Date.now() }));
      return `已保存笔记（${content.length} 字）：${content.slice(0, 60)}${content.length > 60 ? '…' : ''}`;
    },
  },

  'note.search': {
    label: '找笔记',
    desc: '在本地笔记里按关键词搜索',
    params: { query: 'string — 搜索关键词' },
    run({ query }) {
      const q = String(query || '').trim();
      if (!q) throw new Error('需要提供搜索关键词');
      const hits = load().notes.filter((n) => n.text.includes(q));
      if (!hits.length) return `没有找到包含「${q}」的笔记。`;
      return hits
        .slice(-5)
        .map((n) => `· ${n.text}`)
        .join('\n') + `\n\n命中 ${hits.length} 条`;
    },
  },

  'reminder.set': {
    label: '设提醒',
    desc: '在指定分钟后提醒一件事（需要 App 保持打开）',
    params: { minutes: 'number — 多少分钟后', text: 'string — 提醒内容' },
    run({ minutes, text }) {
      const m = Number(minutes);
      if (!Number.isFinite(m) || m <= 0) throw new Error('minutes 必须是正数');
      if (m > 60 * 24 * 7) throw new Error('最多只能设 7 天内的提醒');
      const content = String(text || '时间到了').trim();
      const at = Date.now() + m * 60000;
      patch((s) => s.reminders.push({ id: uid('rem'), text: content, at }));
      return `已设提醒：${m} 分钟后（${fmtTime(new Date(at))}）——${content}\n注意：需要钉耙保持打开才会响。`;
    },
  },

  'data.stats': {
    label: '数据概览',
    desc: '统计本地待办、笔记、任务记录的数量',
    params: {},
    run() {
      const s = load();
      const open = s.todos.filter((t) => !t.done).length;
      return [
        `待办：${s.todos.length} 条（未完成 ${open}）`,
        `笔记：${s.notes.length} 条`,
        `任务记录：${s.runs.length} 次`,
      ].join('\n');
    },
  },

  'web.search': {
    label: '联网搜索',
    desc: '搜索互联网信息（需后端支持）',
    params: { query: 'string — 搜索词' },
    async run({ query }) {
      const s = settings();
      if (!s.allowWebTools) {
        throw new Error('联网工具未开启：去「设置」打开「允许联网工具」');
      }
      if (s.provider !== 'proxy' || !s.proxyUrl) {
        throw new Error('联网搜索需要自建后端代理（浏览器端无法安全持有搜索 Key）');
      }
      const res = await fetch(s.proxyUrl.replace(/\/chat$/, '/tool'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: 'web.search', args: { query } }),
      });
      if (!res.ok) throw new Error(`后端未实现该工具（${res.status}）`);
      const data = await res.json();
      return data.result || '没有搜到内容';
    },
  },
};

/** 给模型看的工具清单（紧凑文本，省 token） */
export function toolCatalog() {
  return Object.entries(TOOLS)
    .map(([name, t]) => {
      const p = Object.keys(t.params).length
        ? ' 参数：' + Object.entries(t.params).map(([k, v]) => `${k}(${v})`).join('，')
        : ' 无参数';
      return `- ${name}：${t.desc}${p}`;
    })
    .join('\n');
}

export function toolLabel(name) {
  return TOOLS[name]?.label || name;
}

export function hasTool(name) {
  return Object.prototype.hasOwnProperty.call(TOOLS, name);
}

/** 执行一个工具调用，统一错误处理 */
export async function execTool(name, args) {
  const tool = TOOLS[name];
  if (!tool) throw new Error(`没有名为 ${name} 的工具`);
  const safeArgs = args && typeof args === 'object' ? args : {};
  const result = await tool.run(safeArgs);
  return typeof result === 'string' ? result : JSON.stringify(result);
}
