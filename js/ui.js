/**
 * ui.js —— 界面接线
 * 只做三件事：把状态画出来、把操作传下去、把结果说清楚。
 */

import * as store from './store.js';
import * as llm from './llm.js';
import { runTask, scheduleReminders } from './agent.js';
import { toolLabel } from './tools.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const dom = {
  statusLine: $('#statusLine'),
  stream: $('#stream'),
  empty: $('#empty'),
  chips: $('#chips'),
  logList: $('#logList'),
  composer: $('#composer'),
  input: $('#input'),
  send: $('#send'),
  toast: $('#toast'),
  settingsForm: $('#settingsForm'),
  dataStat: $('#dataStat'),
};

let busy = false;
let toastTimer = null;

/* ---------------- 小工具 ---------------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clock(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toast(msg, ms = 2200) {
  dom.toast.textContent = msg;
  dom.toast.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.remove('is-show'), ms);
}

function refreshStatus() {
  const st = llm.status();
  dom.statusLine.textContent = st.ready ? `已接入 · ${st.label}` : st.label;
  dom.statusLine.className = st.ready ? 'is-ok' : 'is-warn';
}

/* ---------------- 任务卡片 ---------------- */

const STATUS_TEXT = {
  running: '执行中…',
  done: '完成',
  partial: '部分完成',
  error: '失败',
};

function runCard(run) {
  const card = el('article', 'run');
  card.dataset.id = run.id;

  const head = el('div', 'run-head');
  head.append(el('h2', null, run.task), el('span', 'run-time', clock(run.createdAt)));
  card.append(head);

  const status = el('div', `run-status is-${run.status === 'partial' ? 'error' : run.status}`);
  status.append(el('span', 'dot'), el('span', null, STATUS_TEXT[run.status] || run.status));
  card.append(status);

  if (run.notice) {
    const n = el('p', 'hint', run.notice);
    n.style.marginTop = '6px';
    card.append(n);
  }

  if (run.steps && run.steps.length) {
    const ol = el('ol', 'steps');
    for (const step of run.steps) {
      const li = el('li', `step is-${step.status}`);
      const tool = el('div', 'step-tool', step.tool);
      li.append(tool);
      if (step.why) li.append(el('div', 'step-why', step.why));
      if (step.result) li.append(el('pre', 'step-out', step.result));
      if (step.error) li.append(el('pre', 'step-out', step.error));
      if (step.status === 'running') li.append(el('pre', 'step-out', '执行中…'));
      ol.append(li);
    }
    card.append(ol);
  }

  // 结论与唯一一步的结果完全一致时不再重复展示
  const single = run.steps && run.steps.length === 1 ? run.steps[0] : null;
  const dupOfStep =
    single &&
    run.summary &&
    [single.result, single.error]
      .filter(Boolean)
      .some((v) => v.trim() === run.summary.trim());

  if (run.summary && !dupOfStep) {
    const s = el('div', `summary${run.steps && run.steps.length ? '' : ' is-plain'}`, run.summary);
    card.append(s);
  }

  return card;
}

function renderStream() {
  const runs = store.load().runs;
  dom.empty.hidden = runs.length > 0;
  dom.stream.replaceChildren(...runs.map(runCard));
}

function upsertRun(run) {
  dom.empty.hidden = true;
  const existing = dom.stream.querySelector(`[data-id="${run.id}"]`);
  const fresh = runCard(run);
  if (existing) {
    existing.replaceWith(fresh);
  } else {
    dom.stream.prepend(fresh);
  }
}

/* ---------------- 记录视图 ---------------- */

function renderLog() {
  const runs = store.load().runs;
  if (!runs.length) {
    dom.logList.replaceChildren(el('p', 'hint', '还没有执行记录。'));
    return;
  }
  const items = runs.map((run) => {
    const item = el('div', 'log-item');
    item.dataset.id = run.id;
    const main = el('div', 'log-main');
    main.append(el('strong', null, run.task), el('span', null, `${clock(run.createdAt)} · ${run.steps.length} 步`));
    const badge = el('span', `log-badge is-${run.status === 'done' ? 'done' : run.status === 'running' ? '' : 'error'}`, STATUS_TEXT[run.status] || run.status);
    item.append(main, badge);
    item.addEventListener('click', () => {
      switchTab('tasks');
      const card = dom.stream.querySelector(`[data-id="${run.id}"]`);
      if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return item;
  });
  dom.logList.replaceChildren(...items);
}

/* ---------------- 设置视图 ---------------- */

function fillSettings() {
  const s = store.settings();
  $('#provider').value = s.provider;
  $('#baseUrl').value = s.baseUrl || '';
  $('#apiKey').value = s.apiKey || '';
  $('#model').value = s.model || '';
  $('#proxyUrl').value = s.proxyUrl || '';
  $('#allowWebTools').checked = !!s.allowWebTools;
  syncProviderFields();
  updateDataStat();
}

function syncProviderFields() {
  const provider = $('#provider').value;
  $$('[data-when]').forEach((node) => {
    node.hidden = node.dataset.when !== provider;
  });
  $('#providerHint').textContent =
    provider === 'proxy'
      ? '浏览器端不持有 Key，由你自己的服务端转发，适合上线给别人用。'
      : 'Key 只存在这台手机的浏览器里，不会上传到任何服务器。';
}

function updateDataStat() {
  const s = store.load();
  const open = s.todos.filter((t) => !t.done).length;
  dom.dataStat.textContent = `待办 ${s.todos.length} 条（未完成 ${open}）· 笔记 ${s.notes.length} 条 · 任务记录 ${s.runs.length} 次`;
}

/* ---------------- 标签切换 ---------------- */

function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === name));
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === `view-${name}`));
  dom.composer.hidden = name !== 'tasks';
  if (name === 'log') renderLog();
  if (name === 'settings') fillSettings();
  if (name === 'tasks') setTimeout(() => { $('#view-tasks').scrollTop = 0; }, 0);
}

/* ---------------- 提交任务 ---------------- */

function autosize() {
  const ta = dom.input;
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 132)}px`;
}

async function submit() {
  const task = dom.input.value.trim();
  if (!task || busy) return;

  busy = true;
  dom.send.disabled = true;
  dom.input.value = '';
  autosize();
  dom.input.blur();
  switchTab('tasks');

  try {
    await runTask(task, { onUpdate: upsertRun });
    const latest = store.load().runs[0];
    if (latest && latest.status === 'partial') toast('有步骤没跑通，看下卡片里的报错');
  } catch (err) {
    toast(err.message || '执行失败');
  } finally {
    busy = false;
    dom.send.disabled = false;
    renderLog();
  }
}

/* ---------------- 事件绑定 ---------------- */

function bind() {
  $$('.tab').forEach((tab) => tab.addEventListener('click', () => switchTab(tab.dataset.tab)));

  dom.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });

  dom.input.addEventListener('input', autosize);
  dom.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.innerWidth >= 700) {
      e.preventDefault();
      submit();
    }
  });

  dom.chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    dom.input.value = chip.dataset.task || chip.textContent;
    autosize();
    submit();
  });

  $('#provider').addEventListener('change', syncProviderFields);

  dom.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    store.updateSettings({
      provider: $('#provider').value,
      baseUrl: $('#baseUrl').value.trim(),
      apiKey: $('#apiKey').value.trim(),
      model: $('#model').value.trim(),
      proxyUrl: $('#proxyUrl').value.trim(),
      allowWebTools: $('#allowWebTools').checked,
    });
    refreshStatus();
    updateDataStat();
    toast('设置已保存');
  });

  $('#btnTest').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '测试中…';
    try {
      const r = await llm.testConnection();
      toast(`连上了 · ${r.ms}ms · 回复「${r.reply}」`, 3000);
    } catch (err) {
      toast(err.message || '连接失败', 3600);
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  $('#btnExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(store.load(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dingpa-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });

  $('#btnWipe').addEventListener('click', () => {
    if (!confirm('清空全部本地数据？待办、笔记、任务记录都会消失，无法恢复。')) return;
    store.reset();
    renderStream();
    renderLog();
    updateDataStat();
    toast('已清空');
  });

  $('#btnNew').addEventListener('click', () => {
    switchTab('tasks');
    dom.input.value = '';
    autosize();
    dom.input.focus();
  });

  // iOS 键盘：跟随可视视口高度，避免输入框被顶出屏幕
  if (window.visualViewport) {
    const app = $('.app');
    const fit = () => {
      app.style.height = `${window.visualViewport.height}px`;
    };
    window.visualViewport.addEventListener('resize', fit);
    window.visualViewport.addEventListener('scroll', fit);
    fit();
  }

  // 回到前台时刷新状态
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshStatus();
      updateDataStat();
    }
  });
}

/* ---------------- 启动 ---------------- */

function boot() {
  bind();
  refreshStatus();
  renderStream();
  fillSettings();
  switchTab('tasks');

  scheduleReminders((r) => {
    toast(`⏰ ${r.text}`, 5000);
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('钉耙提醒', { body: r.text });
    }
  });

  if ('Notification' in window && Notification.permission === 'default') {
    // 不主动弹权限，等用户真设提醒时再问
    setTimeout(() => Notification.requestPermission().catch(() => {}), 8000);
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW 注册失败', err));
  }
}

boot();
