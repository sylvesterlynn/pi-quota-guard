// Pi 1.12.0, interactive terminal. No dependencies or separate credential store.
import { strings, resolveLanguage } from './i18n.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const WARN = 30,
  WRAP = 20,
  STOP = 10;
const MINUTE = 60000,
  INTERVAL = 5 * MINUTE;
const BASE = 'https://chatgpt.com/backend-api';
const USAGE = BASE + '/wham/usage';
const fields = ['goal', 'done', 'files', 'checks', 'running', 'next'];
const clean = (x, n = 500) =>
  String(x ?? '')
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, n)
    .trim();

const official = (url) => typeof url === 'string' && url.replace(/\/$/, '') === BASE;
const supported = (c) =>
  typeof c.modelRegistry?.isUsingOAuth === 'function' &&
  typeof c.modelRegistry?.getApiKeyAndHeaders === 'function' &&
  c.model?.provider === 'openai-codex' &&
  official(c.model.baseUrl) &&
  c.modelRegistry.isUsingOAuth(c.model);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

export function parseQuota(body, now = Date.now()) {
  const r = body?.rate_limit,
    result = {};
  if (!r) throw Error('schema');
  for (const w of [r.primary_window, r.secondary_window]) {
    const sec = w?.limit_window_seconds;
    const key = sec === 18000 ? 'five' : sec === 604800 ? 'week' : null;
    if (!key) continue;
    if (result[key] || !finite(w.used_percent) || w.used_percent < 0 || w.used_percent > 100)
      throw Error('schema');
    const reset = finite(w.reset_at)
      ? w.reset_at * 1000
      : finite(w.reset_after_seconds)
        ? now + w.reset_after_seconds * 1000
        : null;
    if (reset !== null && (reset <= now || reset > now + (sec + 600) * 1000)) throw Error('expired');
    result[key] = { left: Math.floor(100 - w.used_percent), reset };
  }
  // This guard is deliberately for Plus accounts with BOTH windows.
  if (!result.five || !result.week) throw Error('schema');
  result.min =
    r.allowed === false || r.limit_reached === true ? 0 : Math.min(result.five.left, result.week.left);
  result.at = now;
  return result;
}

async function query(c, signal) {
  if (process.env.PI_OFFLINE === '1' || !supported(c)) throw Error('provider');
  const auth = await c.modelRegistry.getApiKeyAndHeaders(c.model);
  signal.throwIfAborted();
  if (!auth.ok || (auth.baseUrl != null && !official(auth.baseUrl)) || !supported(c))
    throw Error('auth');
  const token = auth.apiKey;
  if (typeof token !== 'string' || token.split('.').length !== 3) throw Error('auth');
  let id;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    id = payload['https://api.openai.com/auth']?.chatgpt_account_id;
  } catch {
    throw Error('auth');
  }
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw Error('auth');
  const response = await fetch(USAGE, {
    method: 'GET',
    redirect: 'error',
    signal,
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + token, 'ChatGPT-Account-Id': id },
  });
  if (!response.ok) {
    const e = Error('HTTP ' + response.status);
    const retry = response.headers.get('retry-after');
    if (retry)
      e.until = Number.isFinite(Number(retry)) ? Date.now() + 1000 * Number(retry) : Date.parse(retry);
    throw e;
  }
  return parseQuota(await response.json());
}

function atomic(dir, file, data) {
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, path.join(dir, file));
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
function location(c, create = false) {
  const sid = c.sessionManager.getSessionId();
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(sid)) throw Error('session');
  let dir = fs.realpathSync(c.cwd);
  for (const part of ['.pi', 'quota-guard', sid]) {
    dir = path.join(dir, part);
    if (!fs.existsSync(dir)) {
      if (!create) return null;
      fs.mkdirSync(dir, { mode: 0o700 });
    }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('unsafe');
  }
  return dir;
}
function readState(c) {
  const dir = location(c);
  if (!dir) return null;
  const f = path.join(dir, 'state.json');
  if (!fs.existsSync(f)) return null;
  const st = fs.lstatSync(f);
  if (!st.isFile() || st.size > 65536) throw Error('invalid');
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (
    d.v !== 1 ||
    typeof d.enabled !== 'boolean' ||
    typeof d.lock !== 'string' ||
    !Array.isArray(d.log)
  )
    throw Error('invalid');
  return d;
}
export default function quotaGuard(pi) {
  let language = 'auto',
    L = strings[resolveLanguage(language)];
  const time = (t) => new Date(t).toLocaleString(L.locale, { hourCycle: 'h23' });
  const lockLabel = (lock) => {
    const key = [
      'manual',
      'low',
      'waiting',
      'modelLimit',
      'modelChange',
      'readFail',
      'diskFail',
      'badState',
    ].find((k) => k === lock || zhLock(k, lock));
    return key ? L[key] : clean(lock, 120);
  };
  const zhLock = (key, lock) => strings.zh[key] === lock || strings.en[key] === lock;
  function format(q, detail = false) {
    if (!q) return L.unknown;
    const window = (w) => w.left + '%' + (detail && w.reset ? L.reset + time(w.reset) + L.close : '');
    return L.five + window(q.five) + L.week + window(q.week) + (detail ? L.asOf + time(q.at) : '');
  }
  function markdown(s) {
    const d = s.d,
      m = d.memo;
    const lines = [
      L.title,
      '',
      L.sid + s.id,
      '',
      L.recorded + time(Date.now()),
      '',
      L.status + (!d.enabled ? L.disabled : d.lock ? L.paused + lockLabel(d.lock) : L.watching),
      '',
      L.historical + format(s.q || d.last, true),
      '',
      L.summary,
      '',
      m ? L.written + time(m.at) + L.after : L.noMemo,
      '',
    ];
    if (m)
      fields.forEach((f, i) =>
        lines.push('### ' + L.labels[i], '', '    ' + (clean(m[f]) || L.missing), ''),
      );
    lines.push(L.events, '', ...d.log.map((x) => '- ' + clean(x, 240)), '', L.verify, '');
    return lines.join('\n');
  }
  function record(s, msg) {
    if (!s.d || s.bad) return;
    if (msg) s.d.log = [...s.d.log, time(Date.now()) + ' ' + clean(msg, 180)].slice(-16);
    try {
      const dir = location(s.c, true);
      if (s.id !== s.c.sessionManager.getSessionId()) throw Error('stale');
      atomic(dir, 'state.json', JSON.stringify(s.d, null, 2));
      atomic(dir, 'CHECKPOINT.md', markdown(s));
    } catch {
      s.bad = true;
      s.d.lock = 'diskFail';
      show(s);
      s.c.ui.notify(L.diskNotice, 'error');
    }
  }
  function show(s) {
    const c = s.c;
    if (!s.d?.enabled) {
      c.ui.setStatus('qguard', undefined);
      return;
    }
    const q = s.q,
      lock = s.d.lock;
    const text =
      (lock ? L.pausePrefix : '') +
      format(q) +
      (s.err ? ' · ' + s.err : '') +
      (!lock && q?.min <= WRAP ? L.wrapFlag : '') +
      (lock ? ' · /qguard' : '');
    const color = lock ? 'error' : q?.min <= WARN ? 'warning' : 'success';
    c.ui.setStatus('qguard', c.ui.theme?.fg?.(color, text) ?? text);
  }
  function pause(s, reason) {
    if (!s.d.lock) {
      s.d.lock = reason;
      reason = lockLabel(reason);
      record(s, L.pauseEvent + reason);
      s.c.ui.notify(L.pausedNotice + reason + L.howResume, 'warning');
    }
    show(s);
  }
  function expired(q) {
    return !q || [q.five, q.week].some((w) => w.reset && w.reset <= Date.now());
  }
  function clear(s) {
    if (!s) return;
    s.dead = true;
    clearInterval(s.timer);
    s.controller?.abort();
    s.c.ui.setStatus('qguard', undefined);
  }
  function describeError(e) {
    if (/^HTTP \d{3}$/.test(e?.message)) return e.message;
    return (
      {
        provider: L.provider,
        auth: L.auth,
        schema: L.schema,
        expired: L.expired,
      }[e?.message] || L.network
    );
  }
  async function refresh(s, manual = false) {
    if (!s.d?.enabled || s.dead || s.bad) return;
    if (s.pending) return s.pending;
    const now = Date.now();
    if (now < s.until || now - s.tried < (manual ? 5000 : MINUTE)) {
      if (expired(s.q) && s.tried) pause(s, 'waiting');
      return;
    }
    s.tried = now;
    const ctrl = (s.controller = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 12000);
    s.pending = (async () => {
      try {
        const q = await Promise.race([
          query(s.c, ctrl.signal),
          new Promise((_, reject) =>
            ctrl.signal.addEventListener('abort', () => reject(Error('timeout')), { once: true }),
          ),
        ]);
        if (s.dead) return;
        const prev = s.q?.min ?? 101;
        s.q = q;
        s.d.last = q;
        s.err = '';
        s.errorCode = '';
        s.fail = 0;
        if (q.min <= STOP) pause(s, 'low');
        else if (!s.d.lock && q.min <= WRAP && prev > WRAP) {
          record(s, L.wrapEvent);
          s.c.ui.notify(L.wrapWarn, 'warning');
        } else if (!s.d.lock && q.min <= WARN && prev > WARN) s.c.ui.notify(L.warning, 'warning');
        show(s);
      } catch (e) {
        if (s.dead) return;
        s.err = describeError(e);
        s.errorCode =
          ['provider', 'auth', 'schema', 'expired'].includes(e?.message) ||
          /^HTTP \d{3}$/.test(e?.message)
            ? e.message
            : 'network';
        s.q = null;
        s.fail++;
        s.until = Math.max(
          Number.isFinite(e.until) ? e.until : 0,
          Date.now() +
            (e.message === 'HTTP 429'
              ? 5 * MINUTE
              : Math.min(5 * MINUTE, 15000 * 2 ** Math.min(5, s.fail - 1))),
        );
        pause(s, 'readFail');
      } finally {
        clearTimeout(timeout);
        s.pending = null;
      }
    })();
    return s.pending;
  }

  let s;
  const active = () => s && !s.dead && s.d?.enabled;
  const valid = (c) => active() && s.id === c.sessionManager.getSessionId();
  function exposeTool(on) {
    const current = pi.getActiveTools();
    if (on && !current.includes('qg_checkpoint')) pi.setActiveTools([...current, 'qg_checkpoint']);
    if (!on && current.includes('qg_checkpoint'))
      pi.setActiveTools(current.filter((x) => x !== 'qg_checkpoint'));
  }
  function start(c) {
    clear(s);
    s = null;
    if (c.mode !== 'tui') return;
    const saved = c.sessionManager
      .getBranch?.()
      .findLast((e) => e.type === 'custom' && e.customType === 'pi-quota-guard.language')
      ?.data?.language;
    language = ['zh', 'en', 'auto'].includes(saved) ? saved : 'auto';
    L = strings[resolveLanguage(language)];
    const a = (s = {
      c,
      id: c.sessionManager.getSessionId(),
      q: null,
      err: '',
      tried: 0,
      until: 0,
      fail: 0,
    });
    if (
      !/^[a-zA-Z0-9_-]{1,120}$/.test(a.id) ||
      !fs.existsSync(path.join(c.cwd, '.pi', 'quota-guard', a.id, 'state.json'))
    ) {
      exposeTool(false);
      return;
    }
    try {
      a.d = readState(c);
    } catch {
      a.bad = true;
      a.d = { enabled: true, lock: 'badState' };
      c.ui.notify(L.badNotice, 'error');
      show(a);
      return;
    }
    if (!a.d?.enabled) {
      exposeTool(false);
      return;
    }
    monitor(a);
  }
  function monitor(a) {
    exposeTool(true);
    if (!supported(a.c)) {
      pause(a, 'modelChange');
      return;
    }
    a.timer = setInterval(() => {
      void refresh(a);
    }, INTERVAL);
    a.timer.unref?.();
    show(a);
    void refresh(a);
  }
  pi.on('session_start', (_, c) => start(c));
  pi.on('session_shutdown', () => {
    clear(s);
    s = null;
  });
  pi.on('model_select', (_, c) => {
    if (s) start(c);
  });
  pi.on('cache_warming_decision', (_, c) => {
    if (valid(c)) return { action: 'stop' };
  });
  pi.on('input', async (e, c) => {
    if (!valid(c)) return;
    const a = s;
    if (!a.d.lock) await refresh(a);
    if (a.dead || a.d.lock || expired(a.q)) {
      if (e.source === 'interactive' && !c.ui.getEditorText?.()) c.ui.setEditorText(e.text);
      c.ui.notify(L.blocked, 'warning');
      return { action: 'handled' };
    }
  });
  pi.on('before_agent_start', (e, c) => {
    if (!valid(c)) return;
    if (s.d.lock) {
      c.abort();
      return;
    }
    s.wrapSaved = false;
    return { systemPrompt: e.systemPrompt + '\n\n' + L.note };
  });
  pi.on('turn_start', async (_, c) => {
    if (!valid(c)) return;
    const a = s;
    if (!a.d.lock) await refresh(a);
    if (a.dead || a.d.lock || expired(a.q)) c.abort();
  });
  pi.on('context', (e, c) => {
    if (!valid(c)) return;
    if (s.d.lock) {
      c.abort();
      return;
    }
    const guidance = s.wrapSaved ? L.finish : L.wrap;
    if (s.q?.min <= WRAP)
      return {
        messages: [
          ...e.messages,
          {
            role: 'user',
            content: [{ type: 'text', text: L.tag + guidance }],
            timestamp: Date.now(),
          },
        ],
      };
  });
  pi.on('tool_call', (e, c) => {
    if (valid(c) && s.wrapSaved && s.q?.min <= WRAP)
      return { block: true, terminate: true, reason: L.wrapped };
    if (valid(c) && s.d.lock && e.toolName !== 'qg_checkpoint')
      return { block: true, terminate: true, reason: L.wait };
  });
  pi.on('tool_execution_start', (e, c) => {
    if (!valid(c) || e.toolName === 'qg_checkpoint') return;
    const name = clean(e.toolName, 48);
    const file = ['write', 'edit'].includes(name) ? ' ' + clean(e.args?.path, 110) : '';
    record(s, L.started + name + file);
  });
  pi.on('tool_execution_end', (e, c) => {
    if (valid(c)) record(s, clean(e.toolName, 48) + (e.isError ? L.failed : L.returned));
  });
  pi.on('turn_end', async (e, c) => {
    if (!valid(c)) return;
    const a = s;
    if (e.message?.stopReason === 'error') {
      if (
        /usage.limit|quota.exceeded|insufficient.quota|limit.reached|hit your chatgpt/i.test(
          e.message.errorMessage || '',
        )
      )
        pause(a, 'modelLimit');
      else record(a, L.modelError);
    } else record(a, L.ended + clean(e.message?.stopReason, 25));
    if (!a.d.lock) await refresh(a);
    if (
      !a.dead &&
      a.d.lock &&
      e.message?.stopReason !== 'aborted' &&
      (e.toolResults?.length || c.hasPendingMessages?.())
    )
      c.abort();
  });
  pi.registerTool({
    name: 'qg_checkpoint',
    defaultActive: false,
    get label() {
      return L.label;
    },
    get description() {
      return L.tool;
    },
    parameters: {
      type: 'object',
      properties: Object.fromEntries(
        fields.map((f, i) => [
          f,
          {
            type: 'string',
            get description() {
              return L.labels[i];
            },
          },
        ]),
      ),
      required: fields,
      additionalProperties: false,
    },
    async execute(_id, p, _signal, _update, c) {
      if (!valid(c)) throw Error(L.inactive);
      s.d.memo = { at: Date.now(), ...Object.fromEntries(fields.map((f) => [f, clean(p[f])])) };
      if (s.q?.min <= WRAP) s.wrapSaved = true;
      record(s, L.savedEvent);
      if (s.bad) throw Error(L.saveError);
      return {
        content: [{ type: 'text', text: L.saved + (s.q?.min <= WRAP ? L.awaitUser : '') }],
        details: {},
      };
    },
  });
  pi.registerCommand('qguard', {
    description: 'Quota guard / 额度保护 · on | status | lang | check | pause | resume | off',
    async handler(args, c) {
      if (c.mode !== 'tui') {
        c.ui.notify(L.tui, 'warning');
        return;
      }
      if (!s || s.id !== c.sessionManager.getSessionId()) start(c);
      const a = s,
        cmd = args.trim() || 'status';
      const say = (m, t = 'info') => c.ui.notify(m, t);
      if (/^lang(?:\s|$)/.test(cmd)) {
        const lang = cmd.slice(4).trim().toLowerCase();
        if (!lang) return say(L.language + ' (' + language + ') · ' + L.langHelp);
        if (!['zh', 'en', 'auto'].includes(lang)) return say(L.langHelp, 'warning');
        pi.appendEntry('pi-quota-guard.language', { language: lang });
        language = lang;
        L = strings[resolveLanguage(language)];
        if (a.errorCode) a.err = describeError({ message: a.errorCode });
        if (active()) {
          record(a);
          show(a);
        }
        return say(L.language + ' (' + language + ')');
      }
      if (cmd === 'on' && !active()) {
        if (!c.isIdle()) return say(L.idle, 'warning');
        if (!supported(c) || process.env.PI_OFFLINE === '1') return say(L.unsupported, 'warning');
        if (!c.sessionManager.getSessionFile()) return say(L.persistent, 'warning');
        if (a.bad) return say(L.retryDir, 'error');
        if (!(await c.ui.confirm(L.enable, L.consent))) return;
        if (a.dead) return;
        a.d = { v: 1, log: [], ...a.d, enabled: true, lock: '' };
        record(a, L.onEvent);
        if (!a.bad) monitor(a);
        await a.pending;
      } else if (!active()) return say(L.offNotice);
      else if (cmd === 'off') {
        if (!(await c.ui.confirm(L.disable, L.offBody))) return;
        if (a.dead) return;
        a.d.enabled = false;
        record(a, L.offEvent);
        clear(a);
        s = null;
        exposeTool(false);
        if (a.bad) say(L.offTemp, 'warning');
        else say(L.stopped);
        return;
      } else if (cmd === 'pause') {
        pause(a, 'manual');
        return;
      } else if (cmd === 'check') await refresh(a, true);
      else if (cmd === 'resume') {
        if (!a.d.lock) return say(L.notPaused);
        if (!c.isIdle()) return say(L.waitTurn, 'warning');
        await refresh(a, true);
        if (a.dead || a.bad || expired(a.q) || !(a.q?.min > STOP) || Date.now() - a.q.at > 15000)
          return say(L.locked, 'warning');
        if (!(await c.ui.confirm(L.unlock, format(a.q, true) + L.unlockBody))) return;
        if (a.dead || a.bad || expired(a.q) || a.q.min <= STOP || Date.now() - a.q.at > 60000)
          return say(L.stale, 'warning');
        a.d.lock = '';
        record(a, L.resumed);
        show(a);
        if (a.bad) return;
        const prompt = L.resumeStart + a.id + L.resumeEnd;
        if (!c.ui.getEditorText()) c.ui.setEditorText(prompt);
        return say(L.unlocked);
      } else if (!['on', 'status'].includes(cmd)) return say(L.usage);
      if (a.dead) return;
      show(a);
      say(
        [
          a.d.lock ? L.pausePrefix + lockLabel(a.d.lock) : L.enabled,
          format(a.q, true),
          a.err,
          a.until > Date.now() ? L.retry + time(a.until) : '',
          '.pi/quota-guard/' + a.id + '/CHECKPOINT.md',
          L.guide,
        ]
          .filter(Boolean)
          .join('\n'),
      );
    },
  });
}
