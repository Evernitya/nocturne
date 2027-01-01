// Nocturne —— QQ 官方机器人 Webhook Worker

import * as store from './lib/store.mjs';
import { processPendingJobs, runJobById } from './lib/brain.mjs';
import { verifyWebhook, signPlainToken } from './lib/qq.mjs';
import { stripMention, normalizeQQContent, truncStr, extractMsgIdx, isJunk } from './lib/text.mjs';
import { sendMail } from './lib/email.mjs';
import { webSearch, fetchPage } from './lib/search.mjs';
import { shouldChime } from './lib/heuristics.mjs';
import { ensureDailyDiary } from './lib/life.mjs';
import { normalizeImageRequest, generateImage } from './lib/imagegen.mjs';

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

async function readWebhookBody(request) {
  const declared = request.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_WEBHOOK_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_WEBHOOK_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

async function handleWebhook(request, env, ctx) {
  const rawBody = await readWebhookBody(request);
  if (rawBody === null) return Response.json({ ok: false, error: 'payload too large' }, { status: 413 });
  let ev;
  try {
    ev = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 });
  }

  // QQ 回调地址校验
  if (ev.op === 13 && ev.d?.plain_token) {
    const secret = env.QQ_SEED || env.QQ_SECRET || '';
    const signature = await signPlainToken(secret, ev.d.event_ts, ev.d.plain_token);
    return Response.json({ plain_token: ev.d.plain_token, signature });
  }

  const secret = env.QQ_SEED || env.QQ_SECRET || '';
  const valid = await verifyWebhook(request.headers, rawBody, secret);
  if (!valid) {
    await store.log(env, 'warn', 'webhook-bad-sig', `t=${ev.t || ''} id=${ev.id || ''}`);
    return new Response('invalid signature', { status: 401 });
  }

  const t = ev.t;
  const d = ev.d || {};
  let kind = '';
  let target = '';
  let authorId = '';
  let name = '';
  let chimeCandidate = false;
  let mentioned = true;
  let rawContent = '';
  if (t === 'GROUP_AT_MESSAGE_CREATE' || t === 'GROUP_MESSAGE_CREATE') {
    kind = 'group';
    target = d.group_openid || '';
    authorId = d.author?.member_openid || d.author?.id || '';
    name = d.author?.username || d.author?.nickname || '';
    rawContent = String(d.content || '');
    mentioned =
      t === 'GROUP_AT_MESSAGE_CREATE' ||
      (Array.isArray(d.mentions) && d.mentions.length > 0) ||
      /<@!?[^>]+>/.test(rawContent);
    if (!mentioned) chimeCandidate = true;
  } else if (t === 'C2C_MESSAGE_CREATE') {
    kind = 'c2c';
    target = d.author?.user_openid || d.author?.openid || d.author?.id || '';
    authorId = target;
    name = d.author?.username || d.author?.nickname || '';
  } else {
    await store.log(env, 'info', 'event-ignored', `${String(t || '(no type)').slice(0, 60)} ${truncStr(JSON.stringify(d || {}), 240)}`);
    return Response.json({ ok: true, ignored: t || null });
  }
  if (!target || !d.id) return Response.json({ ok: true, ignored: 'empty' });

  const attachments = Array.isArray(d.attachments) ? d.attachments : [];
  let text = normalizeQQContent(stripMention(d.content || ''));
  if (!text && attachments.length) text = '（发了图片）';
  if (!text) return Response.json({ ok: true, ignored: 'empty text' });

  const chatKey = kind === 'group' ? `group:${target}` : `c2c:${authorId}`;
  const nameSafe = truncStr(name || '', 40);
  let isChime = false;
  let chimeReason = '';
  if (chimeCandidate) {
    const hour = new Date(Date.now() + 8 * 3600_000).getUTCHours();
    let rate = Number(env.GROUP_CHIME_RATE ?? 0.2);
    if (hour < 7) rate *= 0.5;
    const meaningful = text.replace(/\[表情\]/g, '').replace(/（发了图片）/g, '').trim();
    if (t !== 'GROUP_MESSAGE_CREATE') chimeReason = 'wrong-type';
    else if (meaningful.length < 2) chimeReason = 'too-short';
    else if (isJunk(text)) chimeReason = 'junk';
    else if (text.startsWith('/')) chimeReason = 'command';
    else if (!shouldChime(rate)) chimeReason = 'probability';
    else isChime = true;
  }

  // 事件去重（QQ 可能重试）
  const nowS = Math.floor(Date.now() / 1000);
  let seen;
  try {
    seen = await env.DB.prepare('INSERT OR IGNORE INTO seen_events (id, created_at) VALUES (?, ?)')
      .bind(String(d.id), nowS)
      .run();
  } catch (e) {
    await store.log(env, 'error', 'webhook', truncStr(e?.message || String(e), 200));
    return Response.json({ ok: false }, { status: 500 });
  }
  if ((seen.meta?.changes || 0) === 0) return Response.json({ ok: true, dup: true });

  // 用一次 D1 batch 写完：成员画像 + 消息 + 任务 + 日志，避免串行写太慢被 QQ 判超时
  const stmts = [];
  if (!text.startsWith('/')) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO profiles (chat_key, author_id, name, count, last_seen, summary, updated_at)
         VALUES (?, ?, ?, 1, ?, '', ?)
         ON CONFLICT(chat_key, author_id) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE profiles.name END,
           count = count + 1, last_seen = excluded.last_seen, updated_at = excluded.updated_at`,
      ).bind(chatKey, authorId, nameSafe, nowS, nowS),
    );
    stmts.push(
      env.DB.prepare('INSERT INTO messages (chat_key, role, name, author_id, content, msg_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(chatKey, 'user', nameSafe, authorId, truncStr(text, 2000), String(d.id), nowS),
    );
  }

  let jobIndex = -1;
  if (chimeReason) {
    stmts.push(
      env.DB.prepare('INSERT INTO logs (level, event, detail, created_at) VALUES (?, ?, ?, ?)')
        .bind('info', 'chime-skip', `${target.slice(0, 12)} reason=${chimeReason}`, nowS),
    );
  } else {
    const payload = JSON.stringify({
      chatKey,
      kind,
      target,
      msgId: String(d.id),
      authorId,
      name: nameSafe,
      text: truncStr(text, 2000),
      attachments,
      quoteIdx: extractMsgIdx(d.message_scene),
      ...(isChime ? { chime: true } : {}),
    });
    jobIndex = stmts.length;
    stmts.push(
      env.DB.prepare(
        'INSERT INTO jobs (kind, payload, status, attempts, run_after, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
      ).bind('reply', payload, 'pending', nowS, nowS, nowS),
    );
    if (kind === 'group') {
      stmts.push(
        env.DB.prepare('INSERT INTO logs (level, event, detail, created_at) VALUES (?, ?, ?, ?)')
          .bind('info', 'group-event', `t=${t} at=${!chimeCandidate} chime=${isChime} c=${truncStr(rawContent, 80)} mentions=${JSON.stringify(d.mentions || []).slice(0, 60)}`, nowS),
      );
      stmts.push(
        env.DB.prepare('INSERT INTO logs (level, event, detail, created_at) VALUES (?, ?, ?, ?)')
          .bind('info', 'group-in', `${target.slice(0, 12)} author=${authorId.slice(-8)} len=${text.length} att=${attachments.length}${isChime ? ' chime=1' : ''}`, nowS),
      );
    }
  }

  let batchRes;
  try {
    batchRes = await env.DB.batch(stmts);
  } catch (e) {
    // 写入失败：撤销去重标记，让 QQ 重试能重新处理
    await env.DB.prepare('DELETE FROM seen_events WHERE id = ?').bind(String(d.id)).run().catch(() => {});
    await store.log(env, 'error', 'webhook', truncStr(e?.message || String(e), 200));
    return Response.json({ ok: false }, { status: 500 });
  }
  if (jobIndex < 0) return Response.json({ ok: true, ignored: 'chime-skip' });

  const jobId = batchRes[jobIndex]?.meta?.last_row_id;
  if (jobId) {
    ctx.waitUntil(
      runJobById(env, jobId).catch((e) => store.log(env, 'error', 'job-run', truncStr(e?.message || String(e), 200))),
    );
  }
  return Response.json({ ok: true });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ ok: true, service: 'nocturne' });
    if (url.pathname === '/debug/search' && request.method === 'GET') {
      const tok = request.headers.get('x-internal-token') || '';
      if (!tok || tok !== env.RELAY_TOKEN) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      const q = url.searchParams.get('q') || '';
      const t0 = Date.now();
      try {
        const r = await webSearch(env, q, Number(url.searchParams.get('count')) || 3);
        return Response.json({ ok: true, ms: Date.now() - t0, ...r });
      } catch (e) {
        return Response.json({ ok: false, ms: Date.now() - t0, error: e.message }, { status: 500 });
      }
    }
    if (url.pathname === '/debug/fetch' && request.method === 'GET') {
      const tok = request.headers.get('x-internal-token') || '';
      if (!tok || tok !== env.RELAY_TOKEN) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      const t0 = Date.now();
      try {
        const r = await fetchPage(env, url.searchParams.get('url') || '');
        return Response.json({ ok: true, ms: Date.now() - t0, ...r });
      } catch (e) {
        return Response.json({ ok: false, ms: Date.now() - t0, error: e.message }, { status: 500 });
      }
    }
    if (url.pathname === '/debug/timing' && request.method === 'GET') {
      const tok = request.headers.get('x-internal-token') || '';
      if (!tok || tok !== env.RELAY_TOKEN) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      const timed = async (label, fn) => {
        const t0 = Date.now();
        try {
          const r = await fn();
          return { label, ms: Date.now() - t0, ok: r.ok, status: r.status };
        } catch (e) {
          return { label, ms: Date.now() - t0, ok: false, error: e.message };
        }
      };
      const relay = (env.RELAY_URL || 'https://gemini.example.com').replace(/\/+$/, '');
      const fish = (env.FISH_PROXY_URL || 'https://fish.example.com').replace(/\/+$/, '');
      const out = [];
      out.push(await timed('relay_health', () => fetch(`${relay}/health`)));
      out.push(await timed('fish_proxy_health', () => fetch(`${fish}/health`)));
      out.push(await timed('qq_token', () => fetch('https://bots.qq.com/app/getAppAccessToken', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: env.QQ_APPID, clientSecret: env.QQ_SECRET }),
      })));
      out.push(await timed('qq_token_cached', () => fetch('https://bots.qq.com/app/getAppAccessToken', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: env.QQ_APPID, clientSecret: env.QQ_SECRET }),
      })));
      return Response.json({ ok: true, out });
    }
    if (url.pathname === '/debug/imagegen') {
      const tok = request.headers.get('x-internal-token') || '';
      if (!tok || tok !== env.RELAY_TOKEN) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      const base = String(env.IMAGE_API_BASE || 'https://grsaiapi.com').replace(/\/+$/, '');
      if (request.method === 'GET') {
        const t0 = Date.now();
        let reachable = false, status = 0;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const r = await fetch(base, { method: 'GET', signal: ctrl.signal });
          status = r.status;
          reachable = r.status < 500;
        } catch {} finally {
          clearTimeout(timer);
        }
        return Response.json({
          ok: true,
          configured: Boolean(env.IMAGE_API_KEY),
          base,
          reachable,
          status,
          ms: Date.now() - t0,
        });
      }
      const b = await request.json().catch(() => ({}));
      const prompt = String(b.prompt || '').trim();
      if (!prompt) return Response.json({ ok: false, error: 'prompt required' }, { status: 400 });
      const n = normalizeImageRequest(b);
      const t0 = Date.now();
      try {
        const out = await generateImage(env, { prompt, model: n.model, aspectRatio: n.aspectRatio, quality: n.quality, images: [] });
        return Response.json({ ok: true, ms: Date.now() - t0, chosen: n, ...out });
      } catch (e) {
        return Response.json({ ok: false, ms: Date.now() - t0, error: e.message }, { status: 500 });
      }
    }
    if (url.pathname === '/debug/mail' && request.method === 'POST') {
      const tok = request.headers.get('x-internal-token') || '';
      if (!tok || tok !== env.RELAY_TOKEN) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      const b = await request.json().catch(() => ({}));
      try {
        const r = await sendMail(env, {
          to: b.to,
          subject: b.subject || '测试邮件',
          body: b.body || '来自 Nocturne 的连通性测试。',
          html: b.html || '',
        });
        return Response.json({ ok: true, ...r });
      } catch (e) {
        return Response.json({ ok: false, error: e.message }, { status: 500 });
      }
    }
    if (request.method === 'POST' && (url.pathname === '/' || url.pathname === '/webhook')) {
      try {
        return await handleWebhook(request, env, ctx);
      } catch (e) {
        await store.log(env, 'error', 'webhook', truncStr(e?.message || String(e), 200));
        return Response.json({ ok: false }, { status: 500 });
      }
    }
    return Response.json({ ok: true, service: 'nocturne', hint: 'POST /webhook' });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await processPendingJobs(env, 10);
        await ensureDailyDiary(env).catch(() => {});
        await store.cleanupOld(env);
      })().catch((e) => store.log(env, 'error', 'cron', truncStr(e?.message || String(e), 200))),
    );
  },
};
