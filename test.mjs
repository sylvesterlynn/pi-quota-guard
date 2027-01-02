// Offline only. No Pi package, real project, OAuth login or network required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strings, resolveLanguage } from './i18n.js';
import guard, { parseQuota } from './index.js';
const window = (limit_window_seconds, used_percent) => ({ limit_window_seconds, used_percent });
const sample = (five, week) => ({
  rate_limit: {
    primary_window: window(18000, 100 - five),
    secondary_window: window(604800, 100 - week),
  },
});
test('窗口按时长识别，周额度同样有效', () => {
  const x = sample(99, 7),
    r = x.rate_limit;
  [r.primary_window, r.secondary_window] = [r.secondary_window, r.primary_window];
  assert.equal(parseQuota(x).min, 7);
  assert.equal(parseQuota(x).five.left, 99);
  r.allowed = false;
  assert.equal(parseQuota(x).min, 0);
});
test('缺失、格式错误或已过期的读数均不可用', () => {
  assert.throws(() => parseQuota({ rate_limit: { primary_window: window(18000, 30) } }));
  assert.throws(() => parseQuota(sample(104, 10)));
  let x = sample(20, 50);
  x.rate_limit.primary_window.reset_at = 1;
  assert.throws(() => parseQuota(x));
});
function harness(t, lang = 'zh') {
  const oldLang = process.env.PI_QGUARD_LANG;
  process.env.PI_QGUARD_LANG = lang;
  const branch = [];
  const cwd = fs.mkdtempSync(join(tmpdir(), 'qg-test-'));
  const oldDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(cwd, 'agent');
  t.after(() => {
    if (oldDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldDir;
  });
  const prev = globalThis.fetch,
    now = Date.now,
    offline = process.env.PI_OFFLINE;
  delete process.env.PI_OFFLINE;
  const x = {
    answer: true,
    events: {},
    tools: [],
    calls: 0,
    status: '',
    draft: '',
    body: sample(77, 60),
    plus: 0,
    aborts: 0,
    notes: [],
  };
  const savedTimer = globalThis.setInterval;
  globalThis.setInterval = (fn, ms) => {
    x.timer = fn;
    x.period = ms;
    return { unref() {} };
  };
  t.after(() => {
    globalThis.setInterval = savedTimer;
  });
  Date.now = () => now() + x.plus;
  const jwt =
    'fake.' +
    Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'dummy' } }),
    ).toString('base64url') +
    '.dummy';
  globalThis.fetch = async (url, opt) => {
    ++x.calls;
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage');
    assert.equal(opt.redirect, 'error');
    assert.equal(opt.headers.Authorization, 'Bearer ' + jwt);
    if (x.networkDown) throw Error('do not log this secret');
    if (x.fail) return new Response('private body', { status: 429, headers: { 'retry-after': '360' } });
    return Response.json(x.body);
  };
  const c = (x.c = {
    cwd,
    mode: 'tui',
    sessionManager: {
      getBranch: () => branch,
      getSessionFile: () => 'dummy.jsonl',
      getSessionId: () => 'local-test',
    },
    model: { provider: 'openai-codex', baseUrl: 'https://chatgpt.com/backend-api' },
    modelRegistry: {
      isUsingOAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: jwt }),
    },
    ui: {
      notify: (m) => x.notes.push(m),
      setStatus: (_, m) => (x.status = m),
      confirm: async () => x.answer,
      getEditorText: () => x.draft,
      setEditorText: (v) => (x.draft = v),
    },
    isIdle: () => true,
    abort: () => x.aborts++,
  });
  x.file = join(cwd, '.pi', 'quota-guard', 'local-test', 'CHECKPOINT.md');
  guard({
    appendEntry: (customType, data) => branch.push({ type: 'custom', customType, data }),
    on: (e, h) => (x.events[e] = h),
    registerCommand: (name, o) => {
      x[name === 'qguard' ? 'cmd' : 'version'] = (arg = '') => o.handler(arg, c);
    },
    getAllTools: () => x.registry || [],

    registerTool: () => assert.fail('No model tools may be registered'),
    getActiveTools: () => x.tools,
    setActiveTools: () => assert.fail('Cannot alter Pi tools'),
  });
  x.event = (e, data = {}) => x.events[e](data, c);
  x.event('session_start');
  t.after(() => {
    x.event('session_shutdown');
    globalThis.fetch = prev;
    if (oldLang === undefined) delete process.env.PI_QGUARD_LANG;
    else process.env.PI_QGUARD_LANG = oldLang;
    Date.now = now;
    if (offline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = offline;
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  return x;
}
test('未启用不查询，非 Codex 与非官方端点不查询', async (t) => {
  const x = harness(t);
  assert.equal(x.calls, 0);
  x.c.model.provider = 'openai';
  await x.cmd('on');
  x.c.model.provider = 'openai-codex';
  x.c.model.baseUrl = 'https://invalid.example';
  await x.cmd('on');
  assert.equal(x.calls, 0);
});
test('建议保存、交接内容、敏感字段不落入工具事件', async (t) => {
  const x = harness(t);
  x.body = sample(20, 88);
  await x.cmd('on');
  assert.match(x.status, /建议保存/);
  await continues(x);
  x.event('tool_execution_start', { toolName: 'bash', args: { command: 'SECRET_TEXT' } });
  x.event('tool_execution_end', { toolName: 'bash', isError: false });
  const md = fs.readFileSync(x.file, 'utf8');
  assert.match(md, /bash/);
  assert.doesNotMatch(md, /SECRET_TEXT|dummy|Bearer/);
  await continues(x);
});
test('周余额降至5%时只警告，手动暂停跨重载，低余额下自主恢复', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.plus += 61000;
  x.body = sample(90, 5);
  await x.event('turn_end', { message: { stopReason: 'toolUse' }, toolResults: [{}] });
  await tick();
  assert.match(x.status, /周 5%.*紧急提醒/);
  await continues(x);
  await x.cmd('pause');
  assert.equal(x.event('tool_call', { toolName: 'write' }).block, true);
  x.event('session_start');
  await x.cmd('check');
  assert.match(x.status, /已暂停/);
  x.answer = false;
  await x.cmd('resume');
  assert.match(x.status, /已暂停/);
  x.answer = true;
  await x.cmd('resume');
  assert.equal(x.draft, '');
  await continues(x);
});
test('用量接口 HTTP 429 只提醒，遵守 Retry-After，不记录服务端正文', async (t) => {
  const x = harness(t);
  x.fail = true;
  await x.cmd('on');
  assert.match(x.status, /额度未知.*429/);
  assert.doesNotMatch(x.status, /暂停/);
  assert.equal(await x.event('input', { source: 'interactive', text: 'continue' }), undefined);
  x.plus += 320000;
  await x.cmd('check');
  assert.equal(x.calls, 1);
  assert.doesNotMatch(fs.readFileSync(x.file, 'utf8'), /private body/);
  x.plus += 50000;
  x.fail = false;
  await x.cmd('check');
  assert.equal(x.calls, 2);
  assert.doesNotMatch(x.status, /暂停/);
  assert.match(x.notes.at(-1), /历史记录.*429/);
});
test('人工暂停、解锁和关闭，已有草稿不被替换', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  await x.cmd('pause');
  assert.equal((await x.event('input', { text: '草稿', source: 'interactive' })).action, 'handled');
  await x.cmd('resume');
  assert.equal(x.draft, '草稿');
  await x.cmd('off');
  x.event('session_start');
  assert.equal(x.tools.length, 0);
  assert.equal(x.calls, 1);
});
test('Language detection and explicit overrides', () => {
  assert.equal(resolveLanguage('auto', { LANG: 'zh_CN.UTF-8' }), 'zh');
  assert.equal(resolveLanguage('auto', { LC_ALL: 'en_US', LANG: 'zh_CN' }), 'en');
  assert.equal(resolveLanguage('auto', {}, 'zh-Hans-CN'), 'zh');
  assert.equal(resolveLanguage('auto', { PI_QGUARD_LANG: 'zh', LANG: 'de_DE' }), 'zh');
  assert.equal(resolveLanguage('auto', {}, 'fr-CA'), 'en');
  assert.equal(resolveLanguage('en', { LANG: 'zh_CN' }), 'en');
  assert.equal(resolveLanguage('zh', { LANG: 'en_US' }), 'zh');
});
test('Both languages cover the same UI and model messages', () => {
  assert.deepEqual(Object.keys(strings.en).sort(), Object.keys(strings.zh).sort());
  for (const [k, v] of Object.entries(strings.en)) {
    assert.equal(typeof v, typeof strings.zh[k]);
    assert.doesNotMatch(String(v), /\p{Script=Han}/u);
    assert.ok(String(v).length > 0 && String(strings.zh[k]).length > 0);
  }
  assert.equal(strings.en.labels.length, 6);
  assert.equal(strings.zh.labels.length, 6);
});
test('Language switch keeps the pause and the original handoff', async (t) => {
  const x = harness(t, 'en');
  await x.cmd('lang zh');
  assert.equal(x.calls, 0);
  assert.equal(fs.existsSync(x.file), false);
  await x.cmd('on');
  assert.match(x.status, /剩余/);
  diskState(x, (d) => {
    d.memo = { at: Date.now(), goal: '旧摘要', next: 'check A' };
  });
  x.event('session_start');
  await tick();
  await x.cmd('pause');
  await x.cmd('lang en');
  assert.match(x.status, /Paused/);
  assert.match(x.status, /Week/);
  const md = fs.readFileSync(x.file, 'utf8');
  assert.match(md, /Pi task handoff/);
  assert.match(md, /旧摘要/);
  assert.match(md, /Paused by user/);
  assert.equal(x.calls, 2);
  await x.cmd('resume');
  assert.equal(x.draft, '');
  assert.equal(x.event('before_agent_start', { systemPrompt: 'test' }), undefined);
  await x.cmd('lang auto');
  assert.match(x.status, /Week/);
});
test('Per-session language survives reload, including when paused', async (t) => {
  const x = harness(t, 'zh');
  await x.cmd('lang en');
  await x.cmd('on');
  await x.cmd('pause');
  x.event('session_start');
  await x.cmd('check');
  assert.match(x.status, /Paused/);
  await x.cmd('lang xyz');
  assert.match(x.notes.at(-1), /Usage/);
  await x.cmd('lang auto');
  assert.match(x.status, /暂停/);
});
test('English advisories never ask the model to stop or wait after a handoff', async (t) => {
  const x = harness(t, 'en');
  x.body = sample(19, 80);
  await x.cmd('on');
  assert.match(x.status, /Consider saving/);
  assert.equal(x.event('tool_call', { toolName: 'write' }), undefined);
  await continues(x);
  x.plus += 61000;
  x.body = sample(5, 80);
  await x.cmd('check');
  assert.match(x.status, /Critical/);
  await continues(x);
});
test('A missing window warns in both languages and does not preserve a good reading as current', async (t) => {
  const x = harness(t, 'zh');
  await x.cmd('on');
  x.plus += 61000;
  delete x.body.rate_limit.secondary_window;
  await x.cmd('check');
  assert.match(x.status, /额度未知/);
  await x.cmd('lang en');
  assert.match(x.status, /Quota unavailable/);
  assert.doesNotMatch(x.status, /\p{Script=Han}/u);
  assert.equal(x.calls, 2);
});
test('overnight: query fails then fresh 100%/58% arrives, next user input is allowed', async (t) => {
  const x = harness(t, 'en');
  await x.cmd('on');
  x.fail = true;
  x.plus += 5 * 60000;
  await x.cmd('check');
  x.fail = false;
  x.plus += 8 * 3600000;
  x.body = sample(100, 58);
  await x.cmd('check');
  await x.cmd('status');
  const input = await x.event('input', { text: 'hello', source: 'interactive' });

  assert.match(x.status, /5h 100%.*Week 58%/);
  assert.doesNotMatch(x.status, /Paused/);
  assert.notEqual(input?.action, 'handled');
  assert.equal(x.draft, '');
});
test('a V0.2.0 readFail from disk is cleared on a safe fresh reading with no draft', async (t) => {
  const x = harness(t, 'en');
  await x.cmd('on');
  const file = join(x.c.cwd, '.pi', 'quota-guard', 'local-test', 'state.json');
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  d.lock = 'readFail';
  fs.writeFileSync(file, JSON.stringify(d));
  x.body = sample(100, 58);
  x.event('session_start');
  await x.cmd('check');
  assert.equal(JSON.parse(fs.readFileSync(file)).lock, '');
  assert.equal(x.draft, '');
  assert.match(x.status, /Left 5h 100%.*Week 58%/);
  assert.doesNotMatch(x.status, /Paused/);
});
test('manual pause takes precedence over an unresolved failed query', async (t) => {
  const x = harness(t);
  x.fail = true;
  await x.cmd('on');
  await x.cmd('pause');
  x.plus += 400000;
  x.fail = false;
  await x.cmd('check');
  assert.match(x.notes.at(-1), /人工暂停/);
  assert.equal((await x.event('input', { source: 'interactive', text: 'draft' })).action, 'handled');
});
test('low balance after outage warns once per escalation and resets after recovery', async (t) => {
  const x = harness(t, 'en');
  x.fail = true;
  await x.cmd('on');
  x.fail = false;
  for (const n of [4, 3, 2, 58, 4]) {
    x.plus += 400000;
    x.body = sample(100, n);
    await x.cmd('check');
    await continues(x);
  }
  assert.equal(x.notes.filter((n) => n.includes('Critical quota warning')).length, 2);
});
test('idle polling sleeps and next input refreshes in the background', async (t) => {
  const x = harness(t, 'en');
  await x.cmd('on');
  assert.equal(x.period, 300000);
  x.plus += 16 * 60000;
  x.timer();
  assert.equal(x.calls, 1);
  assert.match(x.status, /Idle/);
  x.body = sample(100, 58);
  assert.equal(await x.event('input', { source: 'interactive', text: 'next' }), undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(x.status, /100%.*58%/);
  assert.equal(x.calls, 2);
});
test('active job still polls after 15 min and continues at turn boundaries on failure', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.c.isIdle = () => false;
  x.plus += 960000;
  x.networkDown = true;
  x.timer();
  await x.cmd('check');
  assert.equal(x.calls, 2);
  assert.doesNotMatch(x.status, /暂停/);
  assert.match(x.status, /额度未知/);
  assert.match(x.notes.join(' '), /工作继续，请留意用量/);
  await x.event('turn_end', { message: { stopReason: 'toolUse' }, toolResults: [{}] });
  assert.equal(x.aborts, 0);
  x.networkDown = false;
  x.plus += 65000;
  await x.cmd('check');
  assert.doesNotMatch(x.status, /暂停/);
  assert.doesNotMatch(fs.readFileSync(x.file, 'utf8') + x.notes.join(' '), /do not log this secret/);
});
test('a query error neither intercepts input nor displays an old high reading', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.plus += 65000;
  x.networkDown = true;
  const e = await x.event('input', { source: 'interactive', text: 'verify my results' });
  assert.equal(e, undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(x.status, /额度未知/);
  assert.doesNotMatch(x.status, /77%/);
  x.networkDown = false;
  x.plus += 65000;
  await x.cmd('check');
  assert.equal(x.draft, '');
  assert.doesNotMatch(x.status, /暂停/);
  assert.match(x.status, /77%/);
});
test('a provider-reported model limit does not add a local lock', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  await x.event('turn_end', { message: { stopReason: 'error', errorMessage: 'usage_limit_reached' } });
  x.plus += 65000;
  x.fail = true;
  await x.cmd('check');
  x.fail = false;
  x.plus += 400000;
  await x.cmd('check');
  await continues(x);
  assert.match(x.notes.join(' '), /模型服务报告/);
});
test('idle repeated network errors avoid alert spam and preserve diagnostic after recovery', async (t) => {
  const x = harness(t, 'en');
  await x.cmd('on');
  const before = x.notes.length;
  x.networkDown = true;
  x.plus += 300000;
  x.timer();
  await new Promise((r) => setImmediate(r));
  x.plus += 300000;
  x.timer();
  await new Promise((r) => setImmediate(r));
  assert.equal(x.notes.length, before + 1);
  assert.match(x.notes.at(-1), /Work continues/);
  x.networkDown = false;
  x.plus += 3600000;
  await x.cmd('status');
  assert.match(x.notes.at(-1), /Last query failure .*Network/);
  assert.doesNotMatch(x.status, /Paused/);
});

import { risk, thresholds } from './quota.js';
import { calculate, sampleAccount, accountKey } from './stats.js';
const hour = 3600000,
  day = hour * 24,
  base = Date.UTC(2027, 0, 1);
function weekly(left, plan = 'pro', reset) {
  const w = window(604800, 100 - left);
  if (reset) w.reset_at = reset / 1000;
  return { plan_type: plan, rate_limit: { primary_window: w, secondary_window: null } };
}
const point = (elapsed, used, reset = base + 7 * day) =>
  parseQuota(weekly(100 - used, 'pro', reset), base + elapsed);
test('Pro 100/200/500 and explicit Premium allow a weekly-only reading in either slot', () => {
  for (const plan of ['pro', 'prolite', 'promax', 'pro_100', 'pro-200', 'pro500', 'business_premium']) {
    const b = weekly(58, plan);
    assert.equal(parseQuota(b).week.left, 58);
    b.rate_limit.secondary_window = b.rate_limit.primary_window;
    b.rate_limit.primary_window = null;
    assert.equal(parseQuota(b).five, undefined);
    assert.equal(parseQuota(b).plan, plan.includes('business') ? 'Business Premium' : 'Pro');
  }
});
test('Plus, ambiguous plans, malformed or missing windows never infer full allowance', () => {
  for (const plan of ['plus', 'business', 'business_standard', 'unknown', ''])
    assert.throws(() => parseQuota(weekly(50, plan)), /schema/);
  for (const w of [{}, window(5, 2), window(18000, -1), window(604800, 1)]) {
    const b = weekly(89);
    b.rate_limit.secondary_window = w;
    assert.throws(() => parseQuota(b), /schema/);
  }
  assert.throws(
    () => parseQuota({ plan_type: 'pro', rate_limit: { primary_window: window(18000, 3) } }),
    /schema/,
  );
  assert.equal(parseQuota({ ...sample(51, 72), plan_type: 'plus' }).plan, 'Plus');
});
test('weekly thresholds and 5h thresholds are independent and inclusive', () => {
  const score = (a, b) => risk(parseQuota(sample(a, b)));
  assert.deepEqual([score(31, 21), score(30, 21), score(20, 21), score(10, 21)], [0, 1, 2, 3]);
  assert.deepEqual([score(31, 20), score(31, 10), score(31, 5), score(15, 4)], [1, 2, 3, 3]);
  assert.deepEqual(
    [21, 20, 10, 5].map((x) => risk(parseQuota(weekly(x)))),
    [0, 1, 2, 3],
  );
  const b = weekly(97);
  b.rate_limit.allowed = false;
  assert.equal(risk(parseQuota(b)), 3);
  assert.throws(() => thresholds({ week: [18, 19, 3] }));
  assert.throws(() => thresholds({ five: [105, 15, 2] }));
});
test('Pro footer and summary omit 5h, observation survives an extension reload', async (t) => {
  const x = harness(t, 'en');
  const at = Date.now();
  x.body = weekly(84, 'pro', at + 7 * day);
  await x.cmd('on');
  assert.match(x.status, /Pro.*Week 84%/);
  assert.doesNotMatch(x.status, /5h|Paused/);
  assert.equal(await x.event('input', { source: 'interactive', text: 'hello' }), undefined);
  x.plus += day;
  x.body = weekly(64, 'pro', at + 7 * day);
  x.event('session_start');
  await x.cmd('stats');
  const notice = x.notes.at(-1);
  assert.match(notice, /20.00 pp\/day/);
  assert.match(notice, /Estimated weekly exhaustion/);
  assert.doesNotMatch(notice, /5h|Paused/);
  x.plus += 61000;
  x.body = weekly(5, 'pro', at + 7 * day);
  await x.cmd('check');
  assert.match(x.status, /Critical/);
  await continues(x);
});
test('limits command is session-persistent, validates input and cannot unlock a previous hold', async (t) => {
  const x = harness(t, 'en');
  x.body = sample(80, 11);
  await x.cmd('on');
  await x.cmd('limits week 28 20 12');
  assert.match(x.status, /Critical/);
  await continues(x);
  await x.cmd('pause');
  x.event('session_start');
  await x.cmd('check');
  await x.cmd('limits');
  assert.match(x.notes.at(-1), /28\/20\/12/);
  await x.cmd('limits week 10 10 7');
  await x.cmd('limits');
  assert.match(x.notes.at(-1), /28\/20\/12/);
  await x.cmd('limits reset');
  assert.match(x.status, /Paused/);
  await x.cmd('resume');
  assert.doesNotMatch(x.status, /Paused/);
  x.answer = false;
  await x.cmd('limits 5h 99 90 85');
  assert.doesNotMatch(x.status, /Paused/);
});
test('hourly windows are independent and can use fractional percentage points', () => {
  let v;
  for (let i = 0; i <= 12; i++) {
    const at = base + (i * hour) / 12;
    const q = parseQuota(sample(90 - i, 80 - i / 8), at);
    v = calculate(v?.history, q);
  }
  assert.equal(v.hour.five.rate, 12);
  assert.equal(v.hour.week.rate, 1.5);
  assert.equal(v.daily, null);
  assert.equal(v.outcome, 'collect');
});
test('hourly interpolation covers the most recent hour, not a whole cycle', () => {
  let v;
  for (let i = 0; i <= 7; i++) v = calculate(v?.history, point(i * 10 * 60000, 2 * i));
  v = calculate(v.history, point(75 * 60000, 15));
  assert.equal(v.hour.week.rate, 12);
  assert.equal(v.hour.week.span, hour);
});
test('at 24 h, 20 pp consumption and 60% remaining projects three days from now', () => {
  const first = calculate(null, point(0, 20));
  const v = calculate(first.history, point(day, 40));
  assert.equal(v.daily, 20);
  assert.equal(v.outcome, 'before');
  assert.equal(v.eta, base + 4 * day);
  assert.equal(v.hour.week.rate, null);
  assert.equal(v.early, false);
});
test('early daily rates only appear after 6h and never project beyond reset', () => {
  const a = calculate(null, point(0, 2));
  assert.equal(calculate(a.history, point(5 * hour, 4)).daily, null);
  const b = calculate(a.history, point(6 * hour, 4));
  assert.equal(b.early, true);
  assert.equal(b.daily, 8);
  assert.equal(b.outcome, 'resets');
  assert.equal(b.eta, null);
  assert.equal(calculate(b.history, point(day, 4)).daily, 2);
});
test('no change, exhausted and missing reset have explicit fallbacks', () => {
  const h = calculate(null, point(0, 4)).history;
  assert.equal(calculate(h, point(day, 4)).outcome, 'flat');
  assert.equal(calculate(h, point(day, 100)).outcome, 'empty');
  let v;
  for (let i = 0; i <= 24; i++)
    v = calculate(v?.history, parseQuota(weekly(99 - i), base + (i * hour) / 4));
  assert.equal(v.daily, 96);
  assert.equal(v.outcome, 'noReset');
  assert.equal(v.eta, null);
});
test('weekly reset, balance increase, and clock rollback each start a new baseline', () => {
  const a = calculate(null, point(0, 10));
  const b = calculate(a.history, point(day, 30));
  for (const q of [
    point(day * 2, 22),
    point(day * 2, 35, base + 8 * day),
    point(day / 2, 36),
    point(day * 7, 60, base + 14 * day),
  ]) {
    const v = calculate(b.history, q);
    assert.equal(v.span, 0);
    assert.equal(v.daily, null);
    assert.equal(v.hour.week.rate, null);
  }
});
test('5h reset does not erase weekly statistics', () => {
  let v;
  for (let i = 0; i <= 96; i++) {
    const q = parseQuota(sample(100 - (i % 20), 90 - i / 4), base + (i * hour) / 4);
    v = calculate(v?.history, q);
  }
  assert.equal(v.daily, 24);
  assert.equal(v.hour.five.rate, 4);
  const u = calculate(v.history, parseQuota(sample(100, 65), base + day + hour / 4));
  assert.equal(u.hour.five.rate, null);
  assert.ok(u.daily > 0);
});
test('shared account statistics deduplicate concurrent samples and isolate identities', (t) => {
  const x = harness(t);
  const key = accountKey('example-account', 'person-a', 'pro');
  sampleAccount(key, point(0, 10));
  sampleAccount(key, point(0, 10));
  const a = sampleAccount(key, point(day, 20));
  assert.equal(a.daily, 10);
  assert.equal(sampleAccount(key, point(day, 20)).daily, 10);
  for (const k of [
    accountKey('example-account', 'person-b', 'pro'),
    accountKey('second', 'person-a', 'pro'),
    accountKey('example-account', 'person-a', 'plus'),
  ]) {
    assert.equal(sampleAccount(k, point(day, 20)).daily, null);
  }
  const saved = fs.readFileSync(join(x.c.cwd, 'agent', 'quota-guard-stats', key + '.json'), 'utf8');
  assert.doesNotMatch(saved, /example-account|person-a|Bearer|dummy|chatgpt/);
});
test('statistics write failure does not block quota protection or normal work', async (t) => {
  const x = harness(t, 'en');
  const bad = join(x.c.cwd, 'unwritable');
  fs.writeFileSync(bad, 'x');
  process.env.PI_CODING_AGENT_DIR = bad;
  await x.cmd('on');
  assert.doesNotMatch(x.status, /Paused/);
  await x.cmd('stats');
  assert.match(x.notes.at(-1), /temporarily in memory/);
  x.plus += 61000;
  x.body = weekly(3);
  await x.cmd('check');
  assert.match(x.status, /Critical/);
  await continues(x);
});
test('switching plan and window shape is safe for Plus and Pro', async (t) => {
  const x = harness(t);
  x.body = { ...sample(80, 90), plan_type: 'plus' };
  await x.cmd('on');
  assert.match(x.status, /Plus.*5h/);
  x.body = weekly(60);
  x.plus += 61000;
  await x.cmd('stats');
  assert.match(x.status, /Pro.*周剩余 60%/);
  assert.doesNotMatch(x.status, /5h/);
  x.body = weekly(60, 'plus');
  x.plus += 61000;
  await x.cmd('check');
  assert.doesNotMatch(x.status, /暂停/);
  assert.match(x.status, /额度未知/);
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
function diskState(x, edit) {
  const file = join(x.c.cwd, '.pi', 'quota-guard', 'local-test', 'state.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (edit) {
    edit(data);
    fs.writeFileSync(file, JSON.stringify(data));
  }
  return data;
}
async function continues(x) {
  for (const source of ['interactive', 'extension', 'rpc'])
    assert.equal(await x.event('input', { source, text: 'continue once' }), undefined);
  assert.equal(x.event('before_agent_start', { systemPrompt: 'test' }), undefined);
  await x.event('turn_start');
  assert.equal(x.event('context', { messages: [] }), undefined);
  assert.equal(x.event('tool_call', { toolName: 'write' }), undefined);
  assert.equal(x.event('tool_call', { toolName: 'qg_checkpoint' }), undefined);
  x.c.hasPendingMessages = () => true;
  await x.event('turn_end', { message: { stopReason: 'toolUse' }, toolResults: [{}] });
  assert.equal(x.aborts, 0);
  assert.equal(diskState(x).lock, '');
}
test('12 s timeout never delays input, turn boundaries or tools, even while pending', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.plus += 61000;
  x.draft = 'another draft';
  let fire, signal;
  const timer = globalThis.setTimeout;
  t.after(() => {
    globalThis.setTimeout = timer;
  });
  globalThis.setTimeout = (fn, ms, ...a) => {
    if (ms === 12000) {
      fire = fn;
      return undefined;
    }
    return timer(fn, ms, ...a);
  };
  globalThis.fetch = async (_, opt) => {
    signal = opt.signal;
    return new Promise(() => {});
  };
  assert.equal(x.event('input', { source: 'interactive', text: 'first' }), undefined);
  await tick();
  assert.equal(signal.aborted, false);
  assert.equal(x.event('turn_start'), undefined);
  assert.equal(
    x.event('turn_end', { message: { stopReason: 'toolUse' }, toolResults: [{}] }),
    undefined,
  );
  await continues(x);
  fire();
  await tick();
  assert.equal(signal.aborted, true);
  assert.match(x.status, /额度未知.*查询超时/);
  assert.equal(diskState(x).lastFailure.code, 'timeout');
  assert.equal(x.notes.filter((n) => n.includes('工作继续')).length, 1);
  await continues(x);
  assert.equal(x.draft, 'another draft');
  assert.doesNotMatch(x.status, /暂停/);
});
for (const lock of ['waiting', 'readFail'])
  test('legacy ' + lock + ' clears on reload even if the endpoint is still down', async (t) => {
    const x = harness(t);
    await x.cmd('on');
    diskState(x, (d) => {
      d.lock = lock;
      delete d.last;
    });
    x.networkDown = true;
    x.event('session_start');
    await continues(x);
    await tick();
    await continues(x);
    assert.match(x.status, /额度未知/);
    assert.equal(x.draft, '');
  });
test('migration clears old read errors even with previously low data', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  diskState(x, (d) => {
    d.lock = 'readFail';
    d.last = parseQuota(sample(8, 50));
  });
  x.networkDown = true;
  x.event('session_start');
  await tick();
  await continues(x);
});
test('first reading unavailable, repeated retries and eventual recovery require no resume', async (t) => {
  const x = harness(t);
  x.networkDown = true;
  await x.cmd('on');
  await continues(x);
  for (let i = 0; i < 5; i++) {
    x.plus += 310000;
    x.timer();
    await tick();
    await continues(x);
  }
  assert.equal(x.notes.filter((n) => n.includes('工作继续')).length, 1);
  x.networkDown = false;
  x.plus += 310000;
  await x.event('turn_start');
  await tick();
  assert.match(x.status, /77%/);
  assert.equal(x.draft, '');
  await continues(x);
});
test('reset crossing during cooldown cannot reuse stale wrap instructions or block tools', async (t) => {
  const x = harness(t);
  x.body = sample(15, 80);
  x.body.rate_limit.primary_window.reset_after_seconds = 10;
  await x.cmd('on');
  x.event('tool_execution_start', { toolName: 'write', args: { path: 'paper/test.md' } });
  x.plus += 11000;
  await continues(x);
  assert.match(x.status, /额度未知/);
  assert.equal(x.calls, 1);
});
test('a user pause during low quota stays in force after network failure and can be lifted offline', async (t) => {
  const x = harness(t);
  x.body = sample(7, 61);
  await x.cmd('on');
  await x.cmd('pause');
  x.networkDown = true;
  x.plus += 61000;
  await x.cmd('check');
  assert.equal(diskState(x).lock, 'manual');
  assert.equal(x.event('tool_call', { toolName: 'write' }).block, true);
  const calls = x.calls;
  await x.cmd('resume');
  assert.equal(x.calls, calls);
  await continues(x);
});
test('a late check from a disabled guard cannot affect a new session', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.plus += 65000;
  let release;
  globalThis.fetch = () =>
    new Promise((r) => {
      release = r;
    });
  x.event('turn_start');
  await tick();
  await x.cmd('off');
  release(Response.json(sample(3, 10)));
  await tick();
  assert.equal(diskState(x).enabled, false);
  assert.equal(diskState(x).lock, '');
  assert.equal(x.aborts, 0);
});
test('temporary model throttling is not a permanent quota lock', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  await x.event('turn_end', {
    message: { stopReason: 'error', errorMessage: 'Rate limit reached for requests per minute' },
  });
  await continues(x);
});
for (const lock of ['low', 'modelLimit', 'modelChange', 'diskFail', 'badState'])
  test('upgrade removes automatic ' + lock + ' hold without restarting work', async (t) => {
    const x = harness(t);
    await x.cmd('on');
    diskState(x, (d) => {
      d.lock = lock;
    });
    x.body = sample(1, 1);
    x.event('session_start');
    await tick();
    assert.equal(x.draft, '');
    await continues(x);
  });
test('zero allowance and explicit server denial warn but add no local block', async (t) => {
  const x = harness(t);
  x.body = sample(0, 0);
  await x.cmd('on');
  assert.match(x.status, /紧急提醒/);
  await continues(x);
  x.body.rate_limit.allowed = false;
  x.plus += 61000;
  await x.cmd('check');
  assert.match(x.status, /服务端报告/);
  await continues(x);
  assert.equal(x.event('cache_warming_decision'), undefined);
});
test('5h threshold ladder never aborts a live tool chain or changes prompt', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.c.isIdle = () => false;
  const prompt = () => x.event('before_agent_start', { systemPrompt: 'test' });
  const original = prompt();
  for (const n of [30, 20, 10, 9, 0]) {
    x.plus += 310000;
    x.body = sample(n, 75);
    x.timer();
    await tick();
    assert.equal(prompt(), original);
    await continues(x);
    x.event('tool_execution_start', { toolName: 'write', args: { path: 'paper/summary.md' } });
    x.event('tool_execution_end', { toolName: 'write', isError: false });
    assert.match(fs.readFileSync(x.file, 'utf8'), /paper\/summary.md/);
    await continues(x);
  }
  assert.equal(x.notes.filter((n) => n.includes('紧急提醒')).length, 1);
});
test('switching provider cannot stop work', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.c.model.provider = 'other';
  x.event('model_select');
  assert.match(x.status, /不支持/);
  assert.equal(x.event('input', { text: 'go' }), undefined);
  assert.equal(x.event('tool_call', { toolName: 'write' }), undefined);
  x.event('turn_start');
  assert.equal(x.aborts, 0);
  assert.equal(x.calls, 1);
});
test('failed checkpoint writes cannot pause work', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  fs.rmSync(x.file);
  fs.mkdirSync(x.file);
  x.event('tool_execution_start', { toolName: 'write' });
  assert.match(x.status, /写入失败/);
  assert.equal(x.event('input', { text: 'go' }), undefined);
  assert.equal(x.event('tool_call', { toolName: 'write' }), undefined);
  x.event('turn_start');
  assert.equal(x.aborts, 0);
});
test('damaged state leaves work untouched and is not overwritten', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  const f = join(x.c.cwd, '.pi', 'quota-guard', 'local-test', 'state.json');
  fs.writeFileSync(f, '{');
  x.event('session_start');
  assert.equal(x.event('input', { text: 'go' }), undefined);
  assert.equal(x.event('tool_call', { toolName: 'write' }), undefined);
  x.event('turn_start');
  assert.equal(x.aborts, 0);
  assert.equal(fs.readFileSync(f, 'utf8'), '{');
});
test('version works before enabling and reports the registered source of older tools', async (t) => {
  const x = harness(t);
  await x.cmd('version');
  assert.match(x.notes.at(-1), /v0\.4\.0.*\n未检测到/);
  x.registry = [{ name: 'qg_checkpoint', sourceInfo: { path: 'old-v031/index.js' } }];
  await x.version();
  assert.match(x.notes.at(-1), /检测到旧工具.*old-v031/);
  x.event('session_start');
  assert.match(x.notes.at(-1), /检测到旧工具/);
  assert.equal(x.calls, 0);
  assert.equal(fs.existsSync(x.file), false);
});
test('a historical waiting note never becomes an instruction or editor text at 20%', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  diskState(x, (d) => {
    d.memo = { at: Date.now(), next: '额度允许且用户恢复后再写文件' };
  });
  x.body = sample(20, 65);
  x.event('session_start');
  await tick();
  const prior = [{ role: 'user', content: '在paper下写摘要' }];
  assert.equal(x.event('context', { messages: prior }), undefined);
  assert.equal(prior.length, 1);
  await continues(x);
  await x.cmd('pause');
  await x.cmd('resume');
  assert.equal(x.draft, '');
  assert.match(fs.readFileSync(x.file, 'utf8'), /旧版摘要.*仅供追溯/);
  assert.match(diskState(x).memo.next, /额度允许/);
  await continues(x);
});
test('thresholds and language do not alter the active tools or add a system prompt', async (t) => {
  const x = harness(t);
  x.tools = ['read', 'bash', 'edit', 'write'];
  x.body = sample(20, 60);
  await x.cmd('on');
  for (const lang of ['en', 'zh']) {
    await x.cmd('lang ' + lang);
    await continues(x);
    assert.deepEqual(x.tools, ['read', 'bash', 'edit', 'write']);
  }
  await x.cmd('off');
  assert.deepEqual(x.tools, ['read', 'bash', 'edit', 'write']);
});
