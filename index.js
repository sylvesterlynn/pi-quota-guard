// Pi 1.12.0, interactive terminal. No dependencies or separate credential store.
import { strings, resolveLanguage } from './i18n.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { parseQuota, thresholds, risk } from './quota.js';
import { accountKey, sampleAccount } from './stats.js';
export { parseQuota } from './quota.js';
const expired = (q) => !q || [q.five, q.week].some((w) => w?.reset && w.reset <= Date.now());
const level = (a) => (expired(a.q) ? 0 : risk(a.q, a.limits));
const MINUTE = 60000,
  INTERVAL = 5 * MINUTE;
const IDLE_MS = 15 * MINUTE;
// Only a manual command may gate input, tool calls or turns.
const paused = (a) => a.d?.lock === 'manual';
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

async function query(c, signal) {
  if (process.env.PI_OFFLINE === '1' || !supported(c)) throw Error('provider');
  const auth = await c.modelRegistry.getApiKeyAndHeaders(c.model);
  signal.throwIfAborted();
  if (!auth.ok || (auth.baseUrl != null && !official(auth.baseUrl)) || !supported(c))
    throw Error('auth');
  const token = auth.apiKey;
  if (typeof token !== 'string' || token.split('.').length !== 3) throw Error('auth');
  let id, user;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const claims = payload['https://api.openai.com/auth'];
    id = claims?.chatgpt_account_id;
    user = claims?.chatgpt_user_id || claims?.user_id || payload.sub || '';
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
  const body = await response.json();
  const q = parseQuota(body);
  // No raw identity or OAuth credentials in project state or analytics.
  const key = accountKey(
    id,
    user,
    typeof body.plan_type === 'string' ? body.plan_type.toLowerCase() : '',
  );
  return { q, key };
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
  function format(q, detail = false) {
    if (!q) return L.unknown;
    const window = (w) => w.left + '%' + (detail && w.reset ? L.reset + time(w.reset) + L.close : '');
    const prefix = q.plan ? clean(q.plan, 30) + ' | ' : '';
    return (
      prefix +
      (q.five ? L.five + window(q.five) + L.week : L.weekOnly) +
      window(q.week) +
      (detail ? L.asOf + time(q.at) : '')
    );
  }
  function limitText(a, applicable = false) {
    return (
      L.thresholds +
      (applicable && !a.q?.five ? '' : ' · 5h ' + a.limits.five.join('/')) +
      ' · ' +
      L.weekName +
      ' ' +
      a.limits.week.join('/')
    );
  }
  function statsText(a) {
    if (!a.q || expired(a.q) || a.sleeping || !a.stats) return L.noStats;
    const v = a.stats;
    const num = (x) => (x > 0 && x < 0.005 ? '<0.01' : x.toFixed(2));
    const perHour = (x) =>
      x.rate === null
        ? L.collectHour
        : num(x.rate) + L.ppH + ' (' + Math.round(x.span / 60000) + ' min)';
    const period = ' (' + (v.span / 3600000).toFixed(1) + ' h)';
    const short = v.early ? ' · ' + L.early : '';
    const rows = [
      L.hour +
        ' · ' +
        (v.hour.five ? '5h ' + perHour(v.hour.five) + ' | ' : '') +
        L.weekName +
        ' ' +
        perHour(v.hour.week),
      L.day + ' · ' + (v.daily === null ? L.collectDay : num(v.daily) + L.ppD) + period + short,
      L.eta +
        ' · ' +
        (v.eta ? time(v.eta) : L[v.outcome]) +
        (v.outcome === 'resets' ? ' (' + time(a.q.week.reset) + ')' : '') +
        short,
    ];
    if (v.volatile) rows.push(L.volatile);
    return rows.join('\n');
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
      L.status + (!d.enabled ? L.disabled : paused(s) ? L.paused + L.manual : L.watching),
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
      // A storage fault must never change the user's pause decision.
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
    const q = expired(s.q) ? null : s.q,
      lock = paused(s);
    const text =
      (lock ? L.pausePrefix : '') +
      (s.sleeping ? L.sleep : format(q)) +
      (s.err ? ' · ' + s.err : '') +
      (!s.sleeping && !lock && level(s) >= 2
        ? ' · ' + (q.blocked ? L.server : level(s) === 3 ? L.critical : L.saveFlag)
        : '') +
      (s.bad ? ' · ' + L.diskFail : '') +
      (lock ? ' · /qguard' : '');
    const color =
      lock || level(s) === 3
        ? 'error'
        : !q || s.err || s.sleeping || level(s) >= 1
          ? 'warning'
          : 'success';
    c.ui.setStatus('qguard', c.ui.theme?.fg?.(color, text) ?? text);
  }
  function manualPause(s) {
    if (paused(s)) return;
    s.d.lock = 'manual';
    record(s, L.pauseEvent + L.manual);
    s.c.ui.notify(L.pausedNotice + L.manual + L.howResume, 'warning');
    if (s.bad) s.c.ui.notify(L.volatilePause, 'warning');
    show(s);
  }
  // Alerts go to the terminal only. Do not send instructions to the model.
  function alertUser(s) {
    const next = level(s);
    const code = next === 3 && s.q.blocked ? 4 : next;
    const prev = s.alertCode || 0;
    s.alertCode = code;
    if (paused(s) || code <= prev) return;
    const msg = [null, L.warning, L.saveFlag, L.critical, L.server][code];
    if (code >= 2) record(s, msg + ' · ' + format(s.q));
    s.c.ui.notify(msg + ' · ' + format(s.q) + (code >= 3 ? L.choice : ''), 'warning');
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
        timeout: L.timeout,
      }[e?.message] || L.network
    );
  }
  async function refresh(s, manual = false) {
    if (!s.d?.enabled || s.dead || s.unsupported) return;
    const waking = s.sleeping;
    s.sleeping = false;
    if (waking || (s.q && expired(s.q))) {
      s.q = null;
      show(s);
    }
    if (s.pending) return s.pending;
    const now = Date.now();
    if (now < s.until || now - s.tried < (manual ? 5000 : MINUTE)) return;
    s.tried = now;
    const ctrl = (s.controller = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 12000);
    s.pending = (async () => {
      try {
        const { q, key } = await Promise.race([
          query(s.c, ctrl.signal),
          new Promise((_, reject) =>
            ctrl.signal.addEventListener('abort', () => reject(Error('timeout')), { once: true }),
          ),
        ]);
        if (s.dead) return;

        s.stats = sampleAccount(key, q, s.stats);
        s.q = q;
        s.d.last = q;
        s.err = '';
        s.errorCode = '';
        const recovered = s.fail > 0;
        s.fail = 0;
        s.until = 0;
        if (recovered) record(s, L.recovered);
        alertUser(s);
        show(s);
      } catch (e) {
        if (s.dead) return;
        if (ctrl.signal.aborted) e = Error('timeout');
        s.err = describeError(e);
        s.errorCode =
          ['provider', 'auth', 'schema', 'expired', 'timeout'].includes(e?.message) ||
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
        // Retain a sanitized diagnostic, never the request, response or token.
        s.d.lastFailure = { at: Date.now(), code: s.errorCode };
        // Monitor availability never changes permission to run. Keep genuine
        // pauses and the historical reading, but never act on stale percentages.
        if (s.fail === 1 && !paused(s)) s.c.ui.notify(L.unavailable + s.err, 'warning');
        record(s, s.fail === 1 ? L.readFail + ' · ' + s.err : '');
        show(s);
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
      lastActive: Date.now(),
      tried: 0,
      until: 0,
      fail: 0,
      limits: thresholds(),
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
      a.limits = thresholds(a.d?.limits);
    } catch {
      a.bad = true;
      a.d = { enabled: false, lock: '' };
      exposeTool(false);
      c.ui.notify(L.badNotice, 'error');
      show(a);
      return;
    }
    if (!a.d?.enabled) {
      exposeTool(false);
      return;
    }
    if (a.d.lock && !paused(a)) {
      // Preserve explicit pauses (including localized state from older builds).
      const manual = [strings.zh.manual, strings.en.manual].includes(a.d.lock);
      a.d.lock = manual ? 'manual' : '';
      record(a, manual ? L.manual : L.migrated);
    }
    monitor(a);
  }
  function monitor(a) {
    exposeTool(true);
    if (!supported(a.c)) {
      a.unsupported = true;
      a.err = L.modelChange;
      show(a);
      a.c.ui.notify(L.modelChange, 'warning');
      return;
    }
    a.timer = setInterval(() => {
      if (a.dead) return;
      if (!a.c.isIdle()) a.lastActive = Date.now();
      if (Date.now() - a.lastActive >= IDLE_MS) {
        a.sleeping = true;
        show(a);
        return;
      }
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
    if (valid(c) && paused(s)) return { action: 'stop' };
  });
  // Automatic checks run off the input and model paths. A slow endpoint
  // must never hold a message, a tool call or the next turn hostage.
  pi.on('input', (e, c) => {
    if (!valid(c)) return;
    const a = s;
    a.lastActive = Date.now();
    if (!paused(a)) void refresh(a);
    if (paused(a)) {
      if (e.source === 'interactive' && !c.ui.getEditorText?.()) c.ui.setEditorText(e.text);
      c.ui.notify(L.blocked, 'warning');
      return { action: 'handled' };
    }
  });
  pi.on('before_agent_start', (e, c) => {
    if (!valid(c)) return;
    if (paused(s)) {
      c.abort();
      return;
    }
    if (s.unsupported || s.bad) return;
    return { systemPrompt: e.systemPrompt + '\n\n' + L.note };
  });
  pi.on('turn_start', (_, c) => {
    if (!valid(c)) return;
    const a = s;
    a.lastActive = Date.now();
    if (!paused(a)) void refresh(a);
    if (paused(a)) c.abort();
  });
  pi.on('context', (_, c) => {
    if (valid(c) && paused(s)) c.abort();
  });
  pi.on('tool_call', (e, c) => {
    if (valid(c) && paused(s) && e.toolName !== 'qg_checkpoint')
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
  pi.on('turn_end', (e, c) => {
    if (!valid(c)) return;
    const a = s;
    if (e.message?.stopReason === 'error') {
      if (
        /\busage[ _-]limit[ _-]reached\b|\bquota[ _-]exceeded\b|\binsufficient[ _-]quota\b|\bhit your (?:chatgpt )?(?:usage |codex )?limit\b|\blimit_reached\b/i.test(
          e.message.errorMessage || '',
        )
      ) {
        record(a, L.modelLimit);
        if (!a.modelWarning) a.c.ui.notify(L.modelLimit, 'warning');
        a.modelWarning = true;
      } else record(a, L.modelError);
    } else {
      a.modelWarning = false;
      record(a, L.ended + clean(e.message?.stopReason, 25));
    }
    a.lastActive = Date.now();
    if (!paused(a)) void refresh(a);
    if (
      !a.dead &&
      paused(a) &&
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

      record(s, L.savedEvent);
      if (s.bad) throw Error(L.saveError);
      return {
        content: [{ type: 'text', text: L.saved }],
        details: {},
      };
    },
  });
  pi.registerCommand('qguard', {
    description: 'Quota guard / 额度保护 · on | stats | limits | lang | check | pause | resume | off',
    async handler(args, c) {
      if (c.mode !== 'tui') {
        c.ui.notify(L.tui, 'warning');
        return;
      }
      if (!s || s.id !== c.sessionManager.getSessionId()) start(c);
      const a = s,
        cmd = args.trim() || 'status';
      const say = (m, t = 'info') => c.ui.notify(m, t);
      a.lastActive = Date.now();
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
        monitor(a);
        await a.pending;
      } else if (!active()) return say(L.offNotice);
      else if (/^limits(?:\s|$)/.test(cmd)) {
        const parts = cmd.split(/\s+/);
        if (parts.length === 1) return say(limitText(a) + '\n' + L.limitHelp);
        if (!c.isIdle()) return say(L.idle, 'warning');
        let next;
        try {
          if (parts.length === 2 && parts[1] === 'reset') next = thresholds();
          else {
            const name = parts[1] === '5h' ? 'five' : parts[1] === 'week' ? 'week' : null;
            if (!name || parts.length !== 5 || parts.slice(2).some((p) => !/^\d{1,3}$/.test(p)))
              throw Error();
            next = thresholds({ ...a.limits, [name]: parts.slice(2).map(Number) });
          }
        } catch {
          return say(L.limitHelp, 'warning');
        }
        if (!(await c.ui.confirm(L.setLimits, limitText({ ...a, limits: next })))) return;
        if (a.dead) return;
        a.limits = next;
        a.d.limits = next;
        record(a, limitText(a));
        alertUser(a);
        show(a);
        return say(limitText(a));
      } else if (cmd === 'off') {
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
        manualPause(a);
        return;
      } else if (cmd === 'check') await refresh(a, true);
      else if (cmd === 'resume') {
        if (!paused(a)) return say(L.notPaused);
        if (!c.isIdle()) return say(L.waitTurn, 'warning');
        const summary = !a.sleeping && !expired(a.q) ? format(a.q, true) : L.unknown;
        if (!(await c.ui.confirm(L.unlock, summary + L.unlockBody))) return;
        if (a.dead || !paused(a)) return;
        a.d.lock = '';
        record(a, L.resumed);
        show(a);
        if (a.bad) return say(L.volatileResume, 'warning');
        const prompt = L.resumeStart + a.id + L.resumeEnd;
        if (!c.ui.getEditorText()) c.ui.setEditorText(prompt);
        return say(L.unlocked);
      } else if (!['on', 'status', 'stats'].includes(cmd)) return say(L.usage);
      if (a.dead) return;
      if (
        (cmd === 'status' || cmd === 'stats') &&
        (a.sleeping || Date.now() - a.tried >= (cmd === 'stats' ? MINUTE : IDLE_MS) || expired(a.q))
      )
        await refresh(a);
      if (a.dead) return;
      show(a);
      const failure = a.d.lastFailure;
      say(
        [
          paused(a) ? L.pausePrefix + L.manual : L.enabled,
          format(expired(a.q) ? null : a.q, true),
          a.q ? statsText(a) : L.noStats,
          cmd === 'stats' ? L.accountScope : '',
          cmd === 'stats' ? limitText(a, true) : '',
          a.err,
          a.bad ? L.diskNotice : '',
          a.q && !expired(a.q) && a.q.blocked ? L.server : '',
          a.err && !a.unsupported && !paused(a) ? L.queryHelp : '',
          finite(failure?.at)
            ? L.lastFailure + time(failure.at) + ' · ' + describeError({ message: failure.code })
            : '',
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
