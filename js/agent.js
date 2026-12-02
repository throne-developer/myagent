/**
 * agent.js —— 任务执行引擎
 *
 * 流程：任务 → 规划(plan) → 逐条执行工具 → 汇总(summary)
 * 有模型走模型规划，没模型走本地规则规划（保证空手也能用）。
 */

import { patch, load, uid } from './store.js';
import * as llm from './llm.js';
import { execTool, toolCatalog, hasTool } from './tools.js';

const MAX_STEPS = 8;

const PLAN_SYSTEM = `你是「钉耙」，一个跑在手机上的任务执行 agent。你的工作是：把用户的任务拆成最少的可执行步骤，每步调用一个工具。

规则：
1. 只输出 JSON，不要任何解释、不要 markdown 代码块。
2. 格式：{"steps":[{"tool":"工具名","args":{...},"why":"一句话说明这步在干什么"}],"reply":"当不需要任何工具时，直接给用户的回答"}
3. steps 最多 ${MAX_STEPS} 步；能用 1 步解决就别用 2 步。
4. 只需要工具能办到的事才拆步骤。纯聊天、解释、建议类请求，steps 返回空数组，把回答放在 reply 里。
5. 不要编造工具，只能用下面清单里的。
6. 参数必须具体，不要用「同上」「前面的内容」这类指代——每步都是独立执行的。

可用工具：
${toolCatalog()}`;

const SUMMARY_SYSTEM = `你是「钉耙」。下面是你刚刚执行一个任务的过程和每步的真实结果。
用中文给用户一个简短结论：办成了什么、关键数字或内容是什么、有什么需要他注意的。
要求：
- 2~4 句，口语，不要复述执行过程，不要用「首先/其次」这类套话。
- 只依据给定结果说话，不要编造结果里没有的信息。
- 如果有步骤失败，直说哪一步没成、可能是什么原因、建议怎么改。`;

/* ---------------- 解析 ---------------- */

function extractJson(text) {
  if (!text) return null;
  let s = text.trim();
  // 去掉可能的代码围栏
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  const body = s.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function sanitizePlan(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const steps = Array.isArray(raw.steps) ? raw.steps : [];
  const clean = [];
  for (const st of steps.slice(0, MAX_STEPS)) {
    if (!st || typeof st !== 'object') continue;
    const name = String(st.tool || '').trim();
    if (!hasTool(name)) continue;
    clean.push({
      id: uid('step'),
      tool: name,
      args: st.args && typeof st.args === 'object' ? st.args : {},
      why: String(st.why || '').trim() || null,
      status: 'pending',
      result: null,
      error: null,
    });
  }
  return {
    steps: clean,
    reply: typeof raw.reply === 'string' ? raw.reply.trim() : '',
  };
}

/* ---------------- 本地规则规划（无模型时兜底） ---------------- */

function localPlan(task) {
  const t = task.trim();
  const lower = t.toLowerCase();

  if (!t) return { steps: [], reply: '说点什么吧。' };

  if (/^(你好|hi|hello|在吗|嗨)/i.test(t)) {
    return { steps: [], reply: '在。说个任务，我拆步骤办掉——算数、加待办、记笔记、看时间都行。' };
  }

  if (/(有|还有|看看|列出|清单|多少).*(待办|任务)|待办.*(看看|列出|有哪些)/.test(t)) {
    return { steps: [{ id: uid('step'), tool: 'todo.list', args: { filter: 'open' }, why: '查未完成待办', status: 'pending' }], reply: '' };
  }

  if (/(统计|概览|多少条|汇总一下)/.test(t)) {
    return { steps: [{ id: uid('step'), tool: 'data.stats', args: {}, why: '统计本地数据', status: 'pending' }], reply: '' };
  }

  if (/(完成|勾掉|做完|打勾).*(待办|任务)/.test(t)) {
    const q = t.replace(/^.*?(待办|任务)/, '').replace(/[，,。.！!？?：:\s]/g, '');
    if (q) {
      return { steps: [{ id: uid('step'), tool: 'todo.complete', args: { query: q }, why: `标记「${q}」为已完成`, status: 'pending' }], reply: '' };
    }
  }

  if (/(待办|要做|记得|提醒我|todo)/i.test(t) && !/(几点|时间)/.test(t)) {
    const content = t
      .replace(/^(帮我|请|麻烦)?\s*(加个?|新增|添加|记个?)?\s*(待办|任务|todo)[:：]?\s*/i, '')
      .replace(/^(提醒我|记得)\s*/, '')
      .trim();
    if (content) {
      return { steps: [{ id: uid('step'), tool: 'todo.add', args: { text: content }, why: '加入待办', status: 'pending' }], reply: '' };
    }
  }

  if (/(笔记|记一下|记下来|记下)/.test(t)) {
    const content = t
      .replace(/^(帮我|请|麻烦)?\s*(记个?|写个?)?\s*(笔记)?[:：]?\s*/i, '')
      .replace(/^记一下[:：]?\s*/, '')
      .trim();
    if (content) {
      return { steps: [{ id: uid('step'), tool: 'note.save', args: { text: content }, why: '保存为笔记', status: 'pending' }], reply: '' };
    }
  }

  if (/(找|搜|查).*(笔记)/.test(t)) {
    const q = t.replace(/^.*?笔记/, '').replace(/[，,。.！!？?：:\s]/g, '');
    return { steps: [{ id: uid('step'), tool: 'note.search', args: { query: q || '' }, why: '搜索笔记', status: 'pending' }], reply: '' };
  }

  if (/(几点|什么时间|今天几号|日期|星期几)/.test(t)) {
    return { steps: [{ id: uid('step'), tool: 'time.now', args: {}, why: '读取设备时间', status: 'pending' }], reply: '' };
  }

  const expr = t.match(/[-+]?[\d(][\d\s+\-*/%^().×÷]*[\d)]/);
  if (expr && /(\d.*[+\-*/%^×÷]|等于|算|计算|多少)/.test(t)) {
    return {
      steps: [{ id: uid('step'), tool: 'calc', args: { expression: expr[0].trim() }, why: '直接计算', status: 'pending' }],
      reply: '',
    };
  }

  return {
    steps: [],
    reply:
      `「${t}」这个我暂时办不了。\n\n现在的我只有两种模式：\n· 没接模型时，只认算数、待办、笔记、时间这几类明确指令；\n· 去「设置」填个 API Key（DeepSeek 等任意 OpenAI 兼容接口），我就能自己拆步骤、理解复杂任务了。`,
  };
}

/* ---------------- 主流程 ---------------- */

/**
 * 执行一个任务。
 * @param {string} task 用户输入
 * @param {{onUpdate?: (run: object) => void}} opts
 */
export async function runTask(task, { onUpdate } = {}) {
  const content = String(task || '').trim();
  if (!content) throw new Error('任务不能为空');

  const run = {
    id: uid('run'),
    task: content,
    createdAt: Date.now(),
    status: 'running',
    steps: [],
    summary: '',
    error: null,
  };
  patch((s) => s.runs.unshift(run));
  const emit = () => onUpdate && onUpdate(structuredClone(run));
  emit();

  try {
    // 1. 规划
    const ready = llm.status().ready;
    let plan = null;

    if (ready) {
      try {
        const raw = await llm.chat({
          messages: [
            { role: 'system', content: PLAN_SYSTEM },
            { role: 'user', content },
          ],
          json: true,
          temperature: 0.1,
        });
        plan = sanitizePlan(extractJson(raw));
        if (!plan) {
          // 模型没给出合法 JSON，退回本地规则，别让用户卡住
          plan = localPlan(content);
        }
      } catch (err) {
        plan = localPlan(content);
        run.notice = `模型调用失败（${err.message}），已改用本地规则。`;
      }
    } else {
      plan = localPlan(content);
    }

    run.steps = plan.steps;
    emit();

    // 2. 执行
    for (const step of run.steps) {
      step.status = 'running';
      emit();
      try {
        const out = await execTool(step.tool, step.args);
        step.result = out;
        step.status = 'done';
      } catch (err) {
        step.error = err.message || String(err);
        step.status = 'error';
      }
      emit();
    }

    // 3. 汇总
    const anyStep = run.steps.length > 0;
    const allFailed = anyStep && run.steps.every((s) => s.status === 'error');

    if (!anyStep) {
      run.summary = plan.reply || '这个任务我没有可执行的步骤。';
    } else if (ready && !allFailed) {
      try {
        const transcript = run.steps
          .map((s, i) => {
            const head = `第${i + 1}步 ${s.tool}`;
            return s.status === 'done'
              ? `${head}：成功\n结果：${s.result}`
              : `${head}：失败\n错误：${s.error}`;
          })
          .join('\n\n');
        const summary = await llm.chat({
          messages: [
            { role: 'system', content: SUMMARY_SYSTEM },
            { role: 'user', content: `用户任务：${content}\n\n执行过程：\n${transcript}` },
          ],
          temperature: 0.3,
        });
        run.summary = summary.trim();
      } catch {
        run.summary = fallbackSummary(run);
      }
    } else {
      run.summary = fallbackSummary(run);
    }

    const anyError = run.steps.some((s) => s.status === 'error');
    const allError = run.steps.length > 0 && run.steps.every((s) => s.status === 'error');
    run.status = allError ? 'error' : anyError ? 'partial' : 'done';
  } catch (err) {
    run.status = 'error';
    run.error = err.message || String(err);
    run.summary = `没跑起来：${run.error}`;
  }

  patch((s) => {
    const i = s.runs.findIndex((r) => r.id === run.id);
    if (i >= 0) s.runs[i] = run;
  });
  emit();
  return run;
}

function fallbackSummary(run) {
  const ok = run.steps.filter((s) => s.status === 'done');
  const bad = run.steps.filter((s) => s.status === 'error');
  if (!ok.length && bad.length) {
    // 只有一步且失败：内容与步骤报错一致，交给界面去重
    if (run.steps.length === 1) return bad[0].error;
    return `没办成：${bad[0].error}`;
  }
  const parts = ok.map((s) => s.result);
  const tail = bad.length ? `\n有 ${bad.length} 步失败：${bad[0].error}` : '';
  return parts.join('\n') + tail;
}

/* ---------------- 提醒调度 ---------------- */

export function scheduleReminders(onFire) {
  const now = Date.now();
  for (const r of load().reminders) {
    const delay = r.at - now;
    if (delay <= 0) continue;
    if (delay > 2147483647) continue;
    setTimeout(() => onFire(r), delay);
  }
}
