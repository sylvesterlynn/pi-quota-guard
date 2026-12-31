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
    registerCommand: (_, o) => (x.cmd = (arg) => o.handler(arg, c)),
    registerTool: (o) => (x.tool = o),
    getActiveTools: () => x.tools,
    setActiveTools: (t) => (x.tools = t),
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
test('收尾提示、交接内容、敏感字段不落入工具事件', async (t) => {
  const x = harness(t);
  x.body = sample(20, 88);
  await x.cmd('on');
  assert.match(x.status, /收尾/);
  assert.match(x.event('context', { messages: [] }).messages[0].content[0].text, /停止扩展/);
  x.event('tool_execution_start', { toolName: 'bash', args: { command: 'SECRET_TEXT' } });
  await x.tool.execute(
    'id',
    { goal: '测试', done: '首次检查', checks: '待复核', next: '继续' },
    null,
    null,
    x.c,
  );
  const md = fs.readFileSync(x.file, 'utf8');
  assert.match(md, /首次检查/);
  assert.doesNotMatch(md, /SECRET_TEXT|dummy|Bearer/);
  assert.match(x.event('context', { messages: [] }).messages[0].content[0].text, /不再调用/);
});
test('周额度低触发锁，加载原会话保持锁，用户拒绝时不恢复', async (t) => {
  const x = harness(t);
  await x.cmd('on');
  x.plus += 61000;
  x.body = sample(90, 10);
  await x.event('turn_end', { message: { stopReason: 'toolUse' }, toolResults: [{}] });
  assert.equal(x.aborts, 1);
  assert.equal(x.event('tool_call', { toolName: 'write' }).block, true);
  await x.cmd('resume');
  assert.match(x.status, /暂停/);
  x.body = sample(90, 70);
  x.event('session_start');
  await x.cmd('check');
  assert.match(x.status, /暂停/);
  x.answer = false;
  await x.cmd('resume');
  assert.match(x.status, /暂停/);
  x.answer = true;
  await x.cmd('resume');
  assert.match(x.draft, /CHECKPOINT/);
  assert.doesNotMatch(x.status, /暂停/);
});
test('HTTP 429 暂停，遵守 Retry-After，不记录服务端正文', async (t) => {
  const x = harness(t);
  x.fail = true;
  await x.cmd('on');
  assert.match(x.status, /暂停.*429/);
  x.plus += 320000;
  await x.cmd('check');
  assert.equal(x.calls, 1);
  assert.doesNotMatch(fs.readFileSync(x.file, 'utf8'), /private body/);
  x.plus += 50000;
  x.fail = false;
  await x.cmd('check');
  assert.equal(x.calls, 2);
  assert.match(x.status, /暂停/);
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
  await x.tool.execute('id', { goal: '旧摘要', next: 'check A' }, null, null, x.c);
  await x.cmd('pause');
  await x.cmd('lang en');
  assert.match(x.status, /Paused/);
  assert.match(x.status, /Week/);
  const md = fs.readFileSync(x.file, 'utf8');
  assert.match(md, /Pi task handoff/);
  assert.match(md, /旧摘要/);
  assert.match(md, /Paused by user/);
  assert.equal(x.calls, 1);
  await x.cmd('resume');
  assert.match(x.draft, /^Read /);
  assert.match(x.event('before_agent_start', { systemPrompt: 'test' }).systemPrompt, /in English/);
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
test('English wrap-up, stop, and manual recovery', async (t) => {
  const x = harness(t, 'en');
  x.body = sample(19, 80);
  await x.cmd('on');
  assert.match(x.status, /Wrap up/);
  assert.match(x.event('context', { messages: [] }).messages[0].content[0].text, /qg_checkpoint/);
  x.plus += 61000;
  x.body = sample(5, 80);
  await x.cmd('check');
  assert.match(x.status, /Paused/);
  assert.equal((await x.event('input', { text: 'hello' })).action, 'handled');
  x.plus += 61000;
  x.body = sample(75, 80);
  await x.cmd('resume');
  assert.match(x.draft, /CHECKPOINT/);
});
test('A missing window pauses in both languages and does not preserve a good reading as current', async (t) => {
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
