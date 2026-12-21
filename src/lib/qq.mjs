// QQ 官方机器人：token、REST、富媒体、Webhook 验签

import { stripMarkdown } from './text.mjs';

const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
const API_BASE = 'https://api.bot.qq.com';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/.{2}/g).map((h) => parseInt(h, 16)));

export async function seedBytes(secret) {
  const s = String(secret || '').trim();
  if (s.length === 64 && /^[0-9a-fA-F]+$/.test(s)) return unhex(s);
  const enc = new TextEncoder().encode(s);
  if (enc.length === 32) return enc;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc));
}

const PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const keyCache = new Map();

export async function ed25519FromSecret(secret) {
  const cacheKey = String(secret || '');
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  const seed = await seedBytes(secret);
  const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + seed.length);
  pkcs8.set(PKCS8_PREFIX);
  pkcs8.set(seed, PKCS8_PREFIX.length);
  const priv = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', priv);
  const pub = await crypto.subtle.importKey(
    'jwk',
    { kty: 'OKP', crv: 'Ed25519', x: jwk.x },
    { name: 'Ed25519' },
    false,
    ['verify'],
  );
  const pair = { priv, pub };
  keyCache.set(cacheKey, pair);
  return pair;
}

export async function signPlainToken(secret, eventTs, plainToken) {
  const { priv } = await ed25519FromSecret(secret);
  const data = new TextEncoder().encode(`${eventTs}${plainToken}`);
  return hex(await crypto.subtle.sign({ name: 'Ed25519' }, priv, data));
}

export async function verifyWebhook(headers, rawBody, secret) {
  const sig = headers.get('x-signature-ed25519');
  const ts = headers.get('x-signature-timestamp');
  if (!sig || !ts || !secret) return false;
  try {
    const { pub } = await ed25519FromSecret(secret);
    const data = new TextEncoder().encode(ts + rawBody);
    return await crypto.subtle.verify({ name: 'Ed25519' }, pub, unhex(sig), data);
  } catch {
    return false;
  }
}

let tokenCache = { v: '', exp: 0 };

export async function getAccessToken(env) {
  if (tokenCache.v && tokenCache.exp > Date.now() + 120_000) return tokenCache.v;
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId: env.QQ_APPID, clientSecret: env.QQ_SECRET }),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) throw new Error(`QQ token 失败: ${r.status} ${JSON.stringify(d).slice(0, 200)}`);
  tokenCache = {
    v: d.access_token,
    exp: Date.now() + (Number(d.expires_in) || 7200) * 1000,
  };
  return tokenCache.v;
}

export async function qqApi(env, path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  const tok = await getAccessToken(env);
  const isForm = body instanceof FormData;
  const r = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `QQBot ${tok}`,
      'X-Bot-Appid': env.QQ_APPID || '',
      'X-Union-Appid': env.QQ_APPID || '',
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  if (r.status === 401 && retry) {
    tokenCache = { v: '', exp: 0 };
    return qqApi(env, path, { method, body, headers, retry: false });
  }
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!r.ok) {
    throw new Error(`QQ API ${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  }
  return data;
}

/** 获取被动回复 msg_seq（同一 msg_id 下递增） */
export async function nextSeq(env, msgId) {
  if (!env.DB) return Math.floor(Math.random() * 100000);
  const row = await env.DB.prepare(
    `INSERT INTO msg_seqs (msg_id, seq, created_at) VALUES (?, 1, ?)
     ON CONFLICT(msg_id) DO UPDATE SET seq = seq + 1
     RETURNING seq`,
  )
    .bind(msgId, Math.floor(Date.now() / 1000))
    .first();
  return row?.seq || 1;
}

function messagePath(kind, target) {
  return kind === 'group'
    ? `/v2/groups/${encodeURIComponent(target)}/messages`
    : `/v2/users/${encodeURIComponent(target)}/messages`;
}

export async function sendText(env, kind, target, content, msgId, opts = {}) {
  const body = { content: String(content || '').slice(0, 1800), msg_type: 0 };
  if (msgId) {
    body.msg_id = msgId;
    body.msg_seq = await nextSeq(env, msgId);
  }
  if (opts.quoteIdx) body.message_reference = { message_id: opts.quoteIdx };
  return qqApi(env, messagePath(kind, target), { method: 'POST', body });
}

/** 群聊优先 markdown（msg_type=2），失败回退纯文本；私聊走纯文本 */
export async function sendMarkdown(env, kind, target, content, msgId, opts = {}) {
  const md = String(content || '');
  if (md.trim() && env.ENABLE_MARKDOWN !== '0') {
    try {
      const body = { msg_type: 2, markdown: { content: md.slice(0, 4000) } };
      if (msgId) {
        body.msg_id = msgId;
        body.msg_seq = await nextSeq(env, msgId);
      }
      if (opts.quoteIdx) body.message_reference = { message_id: opts.quoteIdx };
      return await qqApi(env, messagePath(kind, target), { method: 'POST', body });
    } catch {
      // markdown 不可用时回退纯文本：剥掉 @ 标签，避免原样泄露
      const plain = stripMarkdown(
        md
          .replace(/<qqbot-at-user\s+id="[^"]*"\s*\/>/g, '')
          .replace(/<@!?[^>]*>/g, ''),
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (!plain) return { fallback: true };
      const res = await sendText(env, kind, target, plain, msgId, opts);
      return { ...(res && typeof res === 'object' ? res : {}), fallback: true };
    }
  }
  return sendText(env, kind, target, content, msgId, opts);
}

export async function uploadMedia(env, kind, target, { fileType, base64, mime, url, fileName }) {
  const path = kind === 'group'
    ? `/v2/groups/${encodeURIComponent(target)}/files`
    : `/v2/users/${encodeURIComponent(target)}/files`;
  if (url) {
    return qqApi(env, path, {
      method: 'POST',
      body: { file_type: fileType, url, srv_send_msg: false },
    });
  }
  // 官方接口只接受 JSON + base64，file_name 必填；multipart 会报 40093006
  const ext = /wav/i.test(mime || '') ? 'wav' : /silk/i.test(mime || '') ? 'silk' : 'mp3';
  const body = {
    file_type: fileType,
    file_name: fileName || `voice.${ext}`,
    file_data: base64,
    srv_send_msg: false,
  };
  return qqApi(env, path, { method: 'POST', body });
}

export async function sendMedia(env, kind, target, fileInfo, msgId) {
  const body = { msg_type: 7, content: ' ', media: { file_info: fileInfo } };
  if (msgId) {
    body.msg_id = msgId;
    body.msg_seq = await nextSeq(env, msgId);
  }
  return qqApi(env, messagePath(kind, target), { method: 'POST', body });
}
