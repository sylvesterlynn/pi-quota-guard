// Plan labels are advisory. A missing window is accepted only for an
// explicitly recognized weekly plan; never synthesize an unused allowance.
export const defaults = { five: [30, 20, 10], week: [20, 10, 5] };
export const windows = ['five', 'week'];
export function thresholds(spec = {}) {
  const limits = {};
  for (const k of windows) {
    const v = spec?.[k] ?? defaults[k];
    if (
      !Array.isArray(v) ||
      v.length !== 3 ||
      !v.every((n) => Number.isInteger(n) && n >= 0 && n <= 100) ||
      !(v[0] > v[1] && v[1] > v[2])
    )
      throw Error('thresholds');
    limits[k] = [...v];
  }
  return limits;
}
export function identify(value) {
  const key = typeof value === 'string' ? value.toLowerCase().replace(/[-_ ]/g, '') : '';
  if (['pro', 'prolite', 'promax', 'pro100', 'pro200', 'pro500'].includes(key)) return 'Pro';
  if (key === 'plus') return 'Plus';
  if (key === 'businesspremium') return 'Business Premium';
  if (key === 'businessstandard') return 'Business Standard';
  if (['business', 'team'].includes(key)) return 'Business';
  return '';
}
export function parseQuota(body, now = Date.now()) {
  const r = body?.rate_limit,
    plan = identify(body?.plan_type);
  const result = { plan, at: now };
  if (!r) throw Error('schema');
  for (const w of [r.primary_window, r.secondary_window]) {
    if (w == null) continue;
    const sec = w.limit_window_seconds;
    const key = sec === 18000 ? 'five' : sec === 604800 ? 'week' : null;
    if (
      !key ||
      result[key] ||
      !Number.isFinite(w.used_percent) ||
      w.used_percent < 0 ||
      w.used_percent > 100
    )
      throw Error('schema');
    const reset = Number.isFinite(w.reset_at)
      ? w.reset_at * 1000
      : Number.isFinite(w.reset_after_seconds)
        ? now + w.reset_after_seconds * 1000
        : null;
    if (reset !== null && (reset <= now || reset > now + (sec + 600) * 1000)) throw Error('expired');
    result[key] = { left: Math.floor(100 - w.used_percent), used: w.used_percent, reset };
  }
  if (!result.week || (!result.five && !['Pro', 'Business Premium'].includes(plan)))
    throw Error('schema');
  result.blocked = r.allowed === false || r.limit_reached === true;
  result.min = result.blocked
    ? 0
    : Math.min(...windows.filter((k) => result[k]).map((k) => result[k].left));
  return result;
}
// 0 normal, 1 warn, 2 wrap up, 3 hold. Evaluate each window independently.
export function risk(q, limits = defaults) {
  if (!q) return 0;
  if (q.blocked) return 3;
  return Math.max(
    ...windows.map((k) => (q[k] ? limits[k].filter((value) => q[k].left <= value).length : 0)),
  );
}
