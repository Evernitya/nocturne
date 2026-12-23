// D1 数据访问层

import { nowSec, todayKey, truncStr } from './text.mjs';

export async function addMessage(env, { chatKey, role, name = '', authorId = '', content }) {
  const t = nowSec();
  const r = await env.DB.prepare(
    'INSERT INTO messages (chat_key, role, name, author_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(chatKey, role, name, authorId, String(content || ''), t)
    .run();
  return r.meta?.last_row_id || 0;
}

export async function recentMessages(env, chatKey, limit = 24) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM (SELECT id, role, name, author_id, content, msg_id, created_at FROM messages WHERE chat_key = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC',
  )
    .bind(chatKey, limit)
    .all();
  return results || [];
}

export async function clearChat(env, chatKey) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM messages WHERE chat_key = ?').bind(chatKey),
    env.DB.prepare('DELETE FROM memories WHERE chat_key = ?').bind(chatKey),
  ]);
}

export async function addMemory(env, chatKey, content) {
  const c = truncStr(String(content || '').trim(), 160);
  if (c.length < 2) return false;
  const r = await env.DB.prepare(
    'INSERT OR IGNORE INTO memories (chat_key, content, created_at) VALUES (?, ?, ?)',
  )
    .bind(chatKey, c, nowSec())
    .run();
  return (r.meta?.changes || 0) > 0;
}

export async function listMemories(env, chatKey, limit = 12) {
  const { results } = await env.DB.prepare(
    'SELECT content FROM memories WHERE chat_key = ? ORDER BY id DESC LIMIT ?',
  )
    .bind(chatKey, limit)
    .all();
  return results || [];
}

export async function upsertStyle(env, { scope, category, content }) {
  const c = truncStr(String(content || '').trim(), 30);
  if (!scope || !category || c.length < 1) return false;
  const t = nowSec();
  await env.DB.prepare(
    `INSERT INTO style_items (scope, category, content, weight, created_at, last_seen)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(scope, category, content) DO UPDATE SET weight = weight + 1, last_seen = excluded.last_seen`,
  )
    .bind(scope, category, c, t, t)
    .run();
  return true;
}

export async function checkRateLimit(env, key, limit, windowSec) {
  const t = nowSec();
  const start = t - windowSec;
  await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END`,
  )
    .bind(key, t, start, start, t)
    .run();
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE key = ?').bind(key).first();
  return (row?.count || 0) <= limit;
}

export async function listStyles(env, scopes, limit = 12) {
  const valid = (scopes || []).filter(Boolean);
  if (!valid.length) return [];
  const marks = valid.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT scope, category, content, weight FROM style_items WHERE scope IN (${marks})
     ORDER BY weight DESC, last_seen DESC LIMIT ?`,
  )
    .bind(...valid, limit)
    .all();
  return results || [];
}

export async function touchProfile(env, chatKey, authorId, name = '') {
  if (!authorId) return;
  const t = nowSec();
  await env.DB.prepare(
    `INSERT INTO profiles (chat_key, author_id, name, count, last_seen, summary, updated_at)
     VALUES (?, ?, ?, 1, ?, '', ?)
     ON CONFLICT(chat_key, author_id) DO UPDATE SET
       name = CASE WHEN excluded.name != '' THEN excluded.name ELSE profiles.name END,
       count = count + 1, last_seen = excluded.last_seen, updated_at = excluded.updated_at`,
  )
    .bind(chatKey, authorId, truncStr(name || '', 40), t, t)
    .run();
}

export async function listProfiles(env, chatKey, limit = 30) {
  const { results } = await env.DB.prepare(
    'SELECT author_id, name, summary, count, last_seen FROM profiles WHERE chat_key = ? ORDER BY last_seen DESC LIMIT ?',
  )
    .bind(chatKey, limit)
    .all();
  return results || [];
}

export async function updateProfileSummary(env, chatKey, authorId, note) {
  const n = truncStr(String(note || '').trim(), 80);
  if (!authorId || !n) return;
  const t = nowSec();
  const row = await env.DB.prepare('SELECT summary FROM profiles WHERE chat_key = ? AND author_id = ?')
    .bind(chatKey, authorId)
    .first();
  if (!row) {
    await env.DB.prepare(
      'INSERT INTO profiles (chat_key, author_id, name, count, last_seen, summary, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
    )
      .bind(chatKey, authorId, '', t, n, t)
      .run();
    return;
  }
  const prev = row.summary || '';
  if (prev.includes(n)) return;
  const merged = (prev ? `${prev}；${n}` : n).slice(-180);
  await env.DB.prepare('UPDATE profiles SET summary = ?, updated_at = ? WHERE chat_key = ? AND author_id = ?')
    .bind(merged, t, chatKey, authorId)
    .run();
}

export async function pruneMemories(env, chatKey, keep = 50) {
  await env.DB.prepare(
    'DELETE FROM memories WHERE chat_key = ? AND id NOT IN (SELECT id FROM memories WHERE chat_key = ? ORDER BY id DESC LIMIT ?)',
  )
    .bind(chatKey, chatKey, keep)
    .run();
}

export async function deleteMessagesUpTo(env, chatKey, id) {
  const r = await env.DB.prepare('DELETE FROM messages WHERE chat_key = ? AND id <= ?').bind(chatKey, id).run();
  return r.meta?.changes || 0;
}

export async function getSummary(env, chatKey) {
  const row = await env.DB.prepare('SELECT content, upto_id FROM summaries WHERE chat_key = ?').bind(chatKey).first();
  return row || null;
}

export async function setSummary(env, chatKey, content, uptoId) {
  await env.DB.prepare(
    `INSERT INTO summaries (chat_key, content, upto_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_key) DO UPDATE SET content = excluded.content, upto_id = excluded.upto_id, updated_at = excluded.updated_at`,
  )
    .bind(chatKey, String(content).slice(0, 600), uptoId, nowSec())
    .run();
}

export async function relevantMemories(env, chatKey, text, limit = 12) {
  const { results } = await env.DB.prepare(
    'SELECT id, content, created_at FROM memories WHERE chat_key = ? ORDER BY id DESC LIMIT 80',
  )
    .bind(chatKey)
    .all();
  const rows = results || [];
  if (!rows.length) return [];
  const t = String(text || '').toLowerCase();
  const toks = new Set();
  for (const m of t.match(/[a-z0-9]{2,}|[\u4e00-\u9fa5]{1,4}/g) || []) toks.add(m);
  const scored = rows.map((r, idx) => {
    let score = 0;
    const c = String(r.content || '').toLowerCase();
    for (const tk of toks) if (tk.length >= 2 && c.includes(tk)) score += 3;
    score += Math.max(0, 2 - idx * 0.05); // 越新略微靠前
    return { ...r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((r) => ({ content: r.content }));
}

export async function searchMemories(env, chatKey, keyword, limit = 10) {
  const kw = String(keyword || '').trim();
  if (!kw) {
    const { results } = await env.DB.prepare(
      'SELECT content FROM memories WHERE chat_key = ? ORDER BY id DESC LIMIT ?',
    )
      .bind(chatKey, limit)
      .all();
    return results || [];
  }
  const { results } = await env.DB.prepare(
    'SELECT content FROM memories WHERE chat_key = ? AND content LIKE ? ORDER BY id DESC LIMIT ?',
  )
    .bind(chatKey, `%${kw}%`, limit)
    .all();
  return results || [];
}

export async function deleteMemoriesByKeyword(env, chatKey, keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return 0;
  const r = await env.DB.prepare('DELETE FROM memories WHERE chat_key = ? AND content LIKE ?')
    .bind(chatKey, `%${kw}%`)
    .run();
  return r.meta?.changes || 0;
}

export async function findProfiles(env, chatKey, query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const { results } = await env.DB.prepare(
    'SELECT author_id, name, summary, count, last_seen FROM profiles WHERE chat_key = ? AND (author_id = ? OR name LIKE ?) ORDER BY last_seen DESC LIMIT 5',
  )
    .bind(chatKey, q, `%${q}%`)
    .all();
  return results || [];
}

export async function getMood(env, scope) {
  const row = await env.DB.prepare('SELECT * FROM moods WHERE scope = ?').bind(scope).first();
  return row || { scope, emotion: '平静', intensity: 0.3, energy: 0.6, note: '' };
}

export async function setMood(env, scope, { emotion, intensity, energy, note }) {
  const prev = await getMood(env, scope);
  const em = emotion || prev.emotion || '平静';
  const inten = Number.isFinite(Number(intensity)) ? Math.max(0, Math.min(1, Number(intensity))) : prev.intensity;
  const en = Number.isFinite(Number(energy)) ? Math.max(0, Math.min(1, Number(energy))) : prev.energy;
  const nt = note !== undefined ? truncStr(String(note || ''), 80) : prev.note || '';
  await env.DB.prepare(
    `INSERT INTO moods (scope, emotion, intensity, energy, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET emotion=excluded.emotion, intensity=excluded.intensity,
       energy=excluded.energy, note=excluded.note, updated_at=excluded.updated_at`,
  )
    .bind(scope, em, inten, en, nt, nowSec())
    .run();
}

export async function getMisc(env, key) {
  const row = await env.DB.prepare('SELECT value FROM misc WHERE key = ?').bind(key).first();
  return row?.value ?? null;
}

export async function setMisc(env, key, value) {
  await env.DB.prepare(
    'INSERT INTO misc (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
    .bind(key, String(value))
    .run();
}

export async function log(env, level, event, detail = '') {
  const d = truncStr(String(detail || ''), 500);
  try {
    await env.DB?.prepare('INSERT INTO logs (level, event, detail, created_at) VALUES (?, ?, ?, ?)')
      .bind(level, event, d, nowSec())
      .run();
  } catch {
    // 日志失败不影响主流程
  }
  console.log(`[${level}] ${event} ${d}`);
}

export async function listLogs(env, limit = 15) {
  const { results } = await env.DB.prepare(
    'SELECT level, event, detail, created_at FROM logs ORDER BY id DESC LIMIT ?',
  )
    .bind(limit)
    .all();
  return (results || []).reverse();
}

// ---------- 任务队列 ----------

export async function enqueueJob(env, kind, payload, runAfterSec = 0) {
  const t = nowSec();
  const r = await env.DB.prepare(
    'INSERT INTO jobs (kind, payload, status, attempts, run_after, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
  )
    .bind(kind, JSON.stringify(payload || {}), 'pending', t + runAfterSec, t, t)
    .run();
  return r.meta?.last_row_id || 0;
}

export async function claimJob(env, now = nowSec()) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM jobs WHERE status = 'pending' AND run_after <= ? ORDER BY id ASC LIMIT 1",
  )
    .bind(now)
    .all();
  const job = results?.[0];
  if (!job) return null;
  const r = await env.DB.prepare(
    "UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(now, job.id)
    .run();
  if ((r.meta?.changes || 0) !== 1) return null;
  let payload = {};
  try {
    payload = JSON.parse(job.payload || '{}');
  } catch {}
  return { ...job, payload };
}

export async function finishJob(env, id, { status = 'done', error = '' } = {}) {
  await env.DB.prepare('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, nowSec(), id)
    .run();
  if (error) await log(env, 'error', 'job', `#${id} ${truncStr(error, 300)}`);
}

export async function retryOrFailJob(env, job, error) {
  const attempts = job.attempts || 0;
  if (attempts < 3) {
    const delay = Math.min(300, 15 * attempts);
    await env.DB.prepare("UPDATE jobs SET status = 'pending', run_after = ?, updated_at = ? WHERE id = ?")
      .bind(nowSec() + delay, nowSec(), job.id)
      .run();
    await log(env, 'warn', 'job-retry', `#${job.id} ${job.kind} 第${attempts}次失败: ${truncStr(error, 200)}`);
    return false;
  }
  await finishJob(env, job.id, { status: 'failed', error: `${job.kind}: ${error}` });
  return true;
}

export async function resetStuckJobs(env) {
  await env.DB.prepare(
    "UPDATE jobs SET status = 'pending', run_after = ? WHERE status = 'running' AND updated_at < ?",
  )
    .bind(nowSec(), nowSec() - 120)
    .run();
}

export async function getDiary(env, day) {
  return env.DB.prepare('SELECT day, content FROM diary WHERE day = ?').bind(day).first();
}

export async function putDiary(env, day, content) {
  await env.DB.prepare(
    'INSERT INTO diary (day, content, created_at) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET content = excluded.content',
  )
    .bind(day, String(content).slice(0, 300), nowSec())
    .run();
}

export async function listDiary(env, limit = 3) {
  const { results } = await env.DB.prepare('SELECT day, content FROM diary ORDER BY day DESC LIMIT ?')
    .bind(limit)
    .all();
  return results || [];
}

export async function hasPendingJob(env, kind, chatKey) {
  // 不用 LIKE（D1 上长 pattern 会报 LIKE or GLOB pattern too complex），取出活动任务在 JS 里比对
  const { results } = await env.DB.prepare(
    "SELECT payload FROM jobs WHERE kind = ? AND status IN ('pending','running') LIMIT 50",
  )
    .bind(kind)
    .all();
  for (const r of results || []) {
    try {
      if (JSON.parse(r.payload || '{}').chatKey === chatKey) return true;
    } catch {}
  }
  return false;
}

export async function cleanupOld(env) {
  const t = nowSec();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM seen_events WHERE created_at < ?').bind(t - 2 * 86400),
    env.DB.prepare('DELETE FROM msg_seqs WHERE created_at < ?').bind(t - 86400),
    env.DB.prepare("DELETE FROM jobs WHERE status IN ('done','failed') AND updated_at < ?").bind(t - 2 * 86400),
    env.DB.prepare('DELETE FROM logs WHERE created_at < ?').bind(t - 14 * 86400),
    env.DB.prepare('DELETE FROM messages WHERE created_at < ?').bind(t - 60 * 86400),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 86400),
  ]);
}

// ---------- 邮件限流 ----------

export async function countMailsToday(env, day = todayKey()) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM mail_log WHERE status = 'sent' AND created_at >= ?",
  )
    .bind(dayStartSec())
    .first();
  return row?.n || 0;
}

export async function recentMailTo(env, to, windowSec = 600) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM mail_log WHERE to_addr = ? AND created_at > ?",
  )
    .bind(to, nowSec() - windowSec)
    .first();
  return row?.n || 0;
}

export async function addMailLog(env, { to, subject, status, error = '' }) {
  await env.DB.prepare(
    'INSERT INTO mail_log (to_addr, subject, status, error, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(to, truncStr(subject, 120), status, truncStr(error, 300), nowSec())
    .run();
}

export function dayStartSec(now = Date.now()) {
  // 东八区当天 0 点
  const shifted = new Date(now + 8 * 3600_000);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  return Math.floor(Date.UTC(y, m, d) / 1000) - 8 * 3600;
}
