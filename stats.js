// Only timestamps and cumulative account percentages are retained. The weekly
// anchor survives long idle periods if the server still reports the same reset.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
const HOUR = 3600000,
  DAY = 24 * HOUR,
  GAP = HOUR / 4,
  JITTER = 90000;
export function accountKey(account, user, plan) {
  return createHash('sha256')
    .update(JSON.stringify([account, user, plan]))
    .digest('hex');
}
function validPoint(p) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    p[1] >= 0 &&
    p[1] <= 100
  );
}
function series(old, w, at, duration) {
  const cur = [at, w.used];
  const fresh = () => ({ first: cur, reset: w.reset, points: [cur] });
  if (
    !old ||
    !validPoint(old.first) ||
    !Array.isArray(old.points) ||
    !old.points.length ||
    !old.points.every(validPoint)
  )
    return fresh();
  const last = old.points.at(-1),
    age = at - old.first[0],
    gap = at - last[0];
  const timed = Number.isFinite(w.reset) && Number.isFinite(old.reset);
  if (
    gap < 0 ||
    age < 0 ||
    age >= duration ||
    old.first[0] > last[0] ||
    w.used < last[1] ||
    w.used < old.first[1] ||
    (timed
      ? old.reset <= at || Math.abs(old.reset - w.reset) > JITTER
      : gap > GAP || old.reset !== w.reset)
  )
    return fresh();
  // Keep the first sample in the cycle and a compact 1-hour trailing series.
  const points = gap > GAP ? [] : old.points.filter((p) => p[0] >= at - HOUR - GAP);
  if (points.length && Math.floor(last[0] / 60000) === Math.floor(at / 60000)) points.pop();
  points.push(cur);
  return { first: old.first, reset: w.reset, points };
}
function hourly(series) {
  const p = series.points,
    last = p.at(-1),
    start = last[0] - HOUR;
  let i = 0;
  while (i + 1 < p.length && p[i + 1][0] <= start) i++;
  let [t, used] = p[i];
  if (t < start && i + 1 < p.length) {
    const [next, u] = p[i + 1];
    used += ((u - used) * (start - t)) / (next - t);
    t = start;
  }
  const span = last[0] - t;
  if (span < GAP) return { span, rate: null };
  return { span, rate: (Math.max(0, last[1] - used) * HOUR) / span };
}
export function calculate(old, q) {
  const history = { version: 1 },
    hour = {};
  for (const key of ['five', 'week']) {
    if (!q[key]) continue;
    history[key] = series(
      old?.version === 1 ? old[key] : null,
      q[key],
      q.at,
      key === 'week' ? 7 * DAY : 5 * HOUR,
    );
    hour[key] = hourly(history[key]);
  }
  const [start, initial] = history.week.first,
    span = q.at - start;
  const daily = span < 6 * HOUR ? null : ((q.week.used - initial) * DAY) / span;
  const reset = q.week.reset;
  let outcome = 'collect',
    eta = null;
  if (q.week.used >= 100) outcome = 'empty';
  else if (daily !== null) {
    if (daily <= 0) outcome = 'flat';
    else if (!Number.isFinite(reset)) outcome = 'noReset';
    else {
      const t = q.at + ((100 - q.week.used) * DAY) / daily;
      if (t >= reset) outcome = 'resets';
      else {
        outcome = 'before';
        eta = t;
      }
    }
  }
  return { history, hour, span, daily, outcome, eta, early: daily !== null && span < DAY };
}
function folder() {
  const root = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
  const dir = path.join(root, 'quota-guard-stats');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error('stats');
  return dir;
}
// A short exclusive lock protects concurrent Pi windows. Analytics failures
// never change the quota decision. The next valid check can try again.
export function sampleAccount(key, q, previous) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('key');
  const local = previous?.key === key ? previous.history : null;
  try {
    const dir = folder(),
      file = path.join(dir, key + '.json'),
      lock = file + '.lock';
    const tmp = path.join(dir, randomUUID() + '.tmp');
    if (fs.existsSync(lock) && Date.now() - fs.lstatSync(lock).mtimeMs > 60000) fs.unlinkSync(lock);
    const fd = fs.openSync(lock, 'wx', 0o600);
    try {
      let old = local;
      if (fs.existsSync(file)) {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > 65536) throw Error('history');
        try {
          const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
          const stamp = saved?.week?.points?.at(-1)?.[0];
          if (Number.isFinite(stamp) && stamp > q.at && stamp - q.at < 60000) throw Error('late');
          if (Number.isFinite(stamp) && stamp >= (old?.week?.points?.at(-1)?.[0] ?? 0)) old = saved;
        } catch (e) {
          if (!(e instanceof SyntaxError)) throw e;
        }
      }
      const result = calculate(old, q);
      fs.writeFileSync(tmp, JSON.stringify(result.history), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
      return { ...result, key };
    } finally {
      fs.closeSync(fd);
      fs.rmSync(lock, { force: true });
      fs.rmSync(tmp, { force: true });
    }
  } catch {
    return { ...calculate(local, q), key, volatile: true };
  }
}
