// 对话核心：分类 → 主模型（官方 function calling）→ 工具执行 → 后台学习

import * as store from './store.mjs';
import { generate, generateText, parseJsonLoose, fetchImageParts } from './gemini.mjs';
import { buildSystemPrompt, ANALYST_PROMPT, TOOL_DECLS } from './persona.mjs';
import { classifyFast, shouldUseHeavy } from './heuristics.mjs';
import { renderMentionTag } from './directives.mjs';
import { sendMarkdown, sendText, uploadMedia, sendMedia } from './qq.mjs';
import { sendVoice } from './tts.mjs';
import { sendMail } from './email.mjs';
import { webSearch, fetchPage } from './search.mjs';
import { getWeather, getHotlist } from './external.mjs';
import { generateImage, fetchReferenceImages, pickReferenceAttachments, normalizeImageRequest } from './imagegen.mjs';
import { COMMANDS } from './commands.mjs';
import {
  stripMention,
  cleanReply,
  splitReply,
  stripMarkdown,
  isJunk,
  isGenericChatter,
  isAllowedImageHost,
  isLearnedStyleCandidate,
  isLearnableMemory,
  isValidEmail,
  sanitizeLog,
  formatNowCST,
  nowSec,
  truncStr,
} from './text.mjs';

const STYLE_CATEGORIES = new Set(['口头禅', '句式', '语气词', '梗', '黑话', '称呼']);
const SUMMARY_SYSTEM = '你是聊天摘要助手。把旧摘要和一段新聊天合并成 150 字以内的中文摘要：只保留稳定的关系、偏好、约定、重要事件和当前话题走向；忽略刷屏、寒暄、一次性命令、工具调用细节和临时故障。只输出摘要正文。';

function cfg(env) {
  return {
    mainModel: env.MAIN_MODEL || 'gemini-4-helium',
    lightModel: env.LIGHT_MODEL || 'gemini-3.5-flash-lite',
    mainThinking: env.MAIN_THINKING_LEVEL || 'low',
    botName: env.BOT_NAME || '薇丝珀',
    contextLimit: Number(env.CONTEXT_LIMIT) || 60,
    memoryLimit: Number(env.MEMORY_LIMIT) || 12,
    owners: new Set(String(env.OWNER_OPENIDS || '').split(',').map((s) => s.trim()).filter(Boolean)),
  };
}

function isOwner(env, authorId) {
  return cfg(env).owners.has(authorId);
}

function moodScopeFor(p) {
  return p.kind === 'group' ? `group:${p.target}` : `c2c:${p.authorId}`;
}

// ---------- 情绪 ----------

function applyMoodByScene(mood, scene, emotion, intensity) {
  const e = emotion || '平静';
  if (['被骂', '挑衅'].includes(scene)) {
    return {
      emotion: e === '生气' ? '生气' : '委屈',
      intensity: Math.max(mood.intensity * 0.8, intensity || 0.7),
      energy: Math.max(0.2, mood.energy - 0.1),
      note: '刚被凶了',
    };
  }
  if (scene === '被夸') {
    return {
      emotion: '开心',
      intensity: Math.max(0.5, intensity || 0.6),
      energy: Math.min(1, mood.energy + 0.1),
      note: '被夸了',
    };
  }
  if (scene === '难过') {
    return {
      emotion: '难过',
      intensity: Math.max(0.5, intensity || 0.6),
      energy: Math.max(0.2, mood.energy - 0.05),
      note: '对方心情不好',
    };
  }
  return {
    emotion: mood.intensity > 0.25 ? mood.emotion : '平静',
    intensity: Math.max(0.15, mood.intensity * 0.85),
    energy: Math.min(0.8, mood.energy + 0.02),
    note: mood.note,
  };
}

// ---------- 上下文构建 ----------

function mergeContents(rows, imagesParts = [], fallbackText = '') {
  const contents = [];
  for (const row of rows) {
    const role = row.role === 'model' ? 'model' : 'user';
    if (role === 'user' && String(row.content || '').startsWith('/')) continue;
    let text = role === 'user' && row.name ? `${row.name}：${row.content}` : row.content;
    if (role === 'model') {
      // 历史回复里的 @ 标签不给模型看，免得它自己仿写标签
      text = String(text || '').replace(/<qqbot-at-user\s+id="[^"]*"\s*\/>/g, '').replace(/<@!?[^>]*>/g, '').trim();
    }
    if (!text) continue;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts[0].text += `\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }
  while (contents.length && contents[0].role === 'model') contents.shift();
  // Gemini 要求最后一条是 user：重试/并发时历史可能停在 model
  if (!contents.length || contents[contents.length - 1].role !== 'user') {
    contents.push({ role: 'user', parts: [{ text: fallbackText || '（发了一条消息）' }] });
  }
  if (imagesParts.length) contents[contents.length - 1].parts.push(...imagesParts);
  return contents;
}

async function buildMembers(env, chatKey, authorId, name) {
  const profiles = await store.listProfiles(env, chatKey, 30);
  const map = new Map();
  for (const p of profiles) {
    map.set(p.author_id, { openid: p.author_id, name: p.name || '群友', note: p.summary || '' });
  }
  if (authorId) {
    const cur = map.get(authorId);
    if (!cur) map.set(authorId, { openid: authorId, name: name || '群友', note: '' });
    else if (name) cur.name = name;
  }
  return [...map.values()];
}

function logsToText(rows) {
  return rows
    .map((r) => {
      const ts = new Date(r.created_at * 1000).toISOString().replace('T', ' ').slice(0, 19);
      return `${ts} [${r.level}] ${r.event} ${sanitizeLog(r.detail, 200)}`;
    })
    .join('\n');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function needsMarkdown(text) {
  return /\*\*|__|`|\n\s*[-*] |\n\s*\d+\. |^#{1,6} |\[[^\]]+\]\(https?:|qqbot-at-user/.test(String(text || ''));
}

/** 像真人一样：短句分行时每条单独发，否则按长度切 */
export function splitForQQ(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const lines = t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  if (lines.length >= 2 && lines.length <= 4 && lines.every((l) => l.length <= 120)) return lines;
  return splitReply(t, 500).slice(0, 3);
}

// ---------- 邮件内容检查 ----------

export function looksLikeSpamMail({ subject, body, html }) {
  const htmlText = String(html || '').replace(/<[^>]+>/g, ' ');
  const t = `${subject || ''}\n${body || ''}\n${htmlText}`;
  const links = t.match(/https?:\/\//g) || [];
  if (links.length > 2) return '链接过多';
  if (/加群|扫码领|代刷|刷单|兼职|日结|返利|优惠券|低价出售|外挂|开挂|引流/i.test(t)) return '疑似广告';
  return '';
}

async function guardedSendMail(env, { to, subject, body, html }) {
  const addr = String(to || '').trim().toLowerCase();
  if (!isValidEmail(addr)) return { ok: false, error: '收件地址格式不对' };
  if (addr === String(env.SMTP_USER || '').toLowerCase()) return { ok: false, error: '不给自己发' };
  if (html && String(html).length > 24000) return { ok: false, error: 'HTML 正文过长' };
  const spam = looksLikeSpamMail({ subject, body, html });
  if (spam) return { ok: false, error: `内容被拦：${spam}` };
  const limit = Number(env.MAIL_DAILY_LIMIT) || 10;
  if ((await store.countMailsToday(env)) >= limit) return { ok: false, error: `今日已达上限 ${limit} 封` };
  if ((await store.recentMailTo(env, addr, 600)) >= 1) return { ok: false, error: '同一收件人 10 分钟内只发一封' };
  try {
    const res = await sendMail(env, { to: addr, subject, body, html });
    await store.addMailLog(env, { to: addr, subject, status: 'sent' });
    await store.log(env, 'info', 'mail-sent', `${addr} ${truncStr(subject, 40)}`);
    return { ok: true, message: '已发送' };
  } catch (e) {
    await store.addMailLog(env, { to: addr, subject, status: 'failed', error: truncStr(e.message, 200) });
    await store.log(env, 'warn', 'mail-fail', `${addr} ${truncStr(e.message, 160)}`);
    return { ok: false, error: truncStr(e.message, 120) };
  }
}

// ---------- 工具执行 ----------

async function runTool(env, name, args, ctx) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'send_voice') {
    if (!ctx.allowVoice) return { ok: false, error: '当前不适合发语音' };
    if (!(await store.checkRateLimit(env, `voice:${ctx.p.authorId}`, 3, 60))) {
      return { ok: false, error: '语音发太频繁了，等会儿再说' };
    }
    const text = stripMarkdown(a.text || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!text) return { ok: false, error: '语音内容为空' };
    try {
      await sendVoice(env, ctx.p.kind, ctx.p.target, text, ctx.p.msgId);
      ctx.effects.voiceSent = true;
      await store.log(env, 'info', 'voice', `${ctx.p.kind}:${ctx.p.target} ${text.length}字`);
      return { ok: true };
    } catch (e) {
      await store.log(env, 'warn', 'voice-fail', truncStr(e.message, 160));
      return { ok: false, error: truncStr(e.message, 120) };
    }
  }
  if (name === 'send_email') {
    const res = await guardedSendMail(env, {
      to: a.to,
      subject: String(a.subject || '来自薇丝珀的邮件'),
      body: String(a.body || ''),
      html: a.html ? String(a.html) : '',
    });
    if (res.ok) ctx.effects.mailSent = true;
    return res;
  }
  if (name === 'mention_user') {
    if (ctx.p.kind !== 'group') return { ok: false, error: '私聊不能 @ 人' };
    const id = String(a.openid || '').trim();
    if (!id || !ctx.memberIds.has(id)) {
      return { ok: false, error: 'openid 不在认识的群成员里', allowed: [...ctx.memberIds].slice(0, 20) };
    }
    if (!ctx.mentions.includes(id)) ctx.mentions.push(id);
    return { ok: true };
  }
  if (name === 'read_logs') {
    const limit = Math.min(Math.max(Number(a.limit) || 15, 1), 30);
    const rows = await store.listLogs(env, limit);
    return { ok: true, logs: rows.length ? logsToText(rows) : '暂无日志' };
  }
  if (name === 'web_search') {
    const query = String(a.query || '').trim().slice(0, 200);
    if (!query) return { ok: false, error: '搜索关键词为空' };
    if (!(await store.checkRateLimit(env, `search:${ctx.p.authorId}`, 10, 60))) {
      return { ok: false, error: '搜太频繁了，歇一会儿' };
    }
    const t0 = Date.now();
    const count = Math.max(1, Math.min(Number(a.count) || 5, 8));
    const cacheKey = `sc:${count}:${query.toLowerCase().slice(0, 80)}`;
    try {
      const cachedRaw = await store.getMisc(env, cacheKey);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && Date.now() - cached.t < 10 * 60_000) {
          await store.log(env, 'info', 'search-cache', `q=${truncStr(query, 50)}`);
          return { ...cached.r, cached: true };
        }
      }
    } catch {}
    try {
      const res = await webSearch(env, query, count);
      await store.log(env, 'info', 'search', `${res.engine} n=${res.results.length} ${Date.now() - t0}ms q=${truncStr(query, 60)}`);
      const out = { ok: true, engine: res.engine, results: res.results, ...(res.fallback_note ? { note: res.fallback_note } : {}) };
      try {
        await store.setMisc(env, cacheKey, JSON.stringify({ t: Date.now(), r: out }));
      } catch {}
      return out;
    } catch (e) {
      await store.log(env, 'warn', 'search-fail', `${Date.now() - t0}ms ${truncStr(e.message, 140)}`);
      return { ok: false, error: truncStr(e.message, 120) };
    }
  }
  if (name === 'web_fetch') {
    const t0 = Date.now();
    try {
      const res = await fetchPage(env, a.url);
      await store.log(env, 'info', 'fetch', `${Date.now() - t0}ms ${truncStr(res.title || res.url, 60)}`);
      return { ok: true, ...res };
    } catch (e) {
      await store.log(env, 'warn', 'fetch-fail', `${Date.now() - t0}ms ${truncStr(e.message, 140)}`);
      return { ok: false, error: truncStr(e.message, 120) };
    }
  }
  if (name === 'save_memory') {
    const content = truncStr(String(a.content || '').trim(), 160);
    if (content.length < 2 || isJunk(content)) return { ok: false, error: '内容太短或者是垃圾信息' };
    await store.addMemory(env, ctx.p.chatKey, content);
    return { ok: true, saved: content };
  }
  if (name === 'forget_memory') {
    const kw = String(a.keyword || '').trim();
    if (!kw) return { ok: false, error: '关键词为空' };
    const deleted = await store.deleteMemoriesByKeyword(env, ctx.p.chatKey, kw);
    return { ok: true, deleted };
  }
  if (name === 'recall_memory') {
    const rows = await store.searchMemories(env, ctx.p.chatKey, a.query || '', 10);
    return { ok: true, memories: rows.map((r) => r.content) };
  }
  if (name === 'who_is') {
    const rows = await store.findProfiles(env, ctx.p.chatKey, a.query || '');
    return {
      ok: true,
      profiles: rows.map((r) => ({ name: r.name || '', openid: r.author_id, note: r.summary || '', count: r.count })),
    };
  }
  if (name === 'get_weather') {
    if (!(await store.checkRateLimit(env, `ext:${ctx.p.authorId}`, 12, 60))) return { ok: false, error: '查太频繁了' };
    const t0 = Date.now();
    try {
      const w = await getWeather(env, a.city);
      await store.log(env, 'info', 'weather', `${Date.now() - t0}ms ${w.city}`);
      return { ok: true, ...w };
    } catch (e) {
      return { ok: false, error: truncStr(e.message, 120) };
    }
  }
  if (name === 'get_hotlist') {
    if (!(await store.checkRateLimit(env, `ext:${ctx.p.authorId}`, 12, 60))) return { ok: false, error: '查太频繁了' };
    const t0 = Date.now();
    try {
      const h = await getHotlist(env, a.source);
      await store.log(env, 'info', 'hotlist', `${Date.now() - t0}ms ${h.source} n=${h.items.length}`);
      return { ok: true, ...h };
    } catch (e) {
      return { ok: false, error: truncStr(e.message, 120) };
    }
  }
  if (name === 'generate_image') {
    if (!env.IMAGE_API_KEY) return { ok: false, error: '画图功能还没配置' };
    const prompt = String(a.prompt || '').trim().slice(0, 1500);
    if (!prompt) return { ok: false, error: '画面描述为空' };
    if (!(await store.checkRateLimit(env, `genimg:${ctx.p.authorId}`, 3, 300))) {
      return { ok: false, error: '画图太频繁了，过几分钟再试' };
    }
    const norm = normalizeImageRequest(a);
    const refs = a.use_reference_image === false ? [] : pickReferenceAttachments(ctx.p.attachments, 3);
    await store.enqueueJob(
      env,
      'image',
      {
        chatKey: ctx.p.chatKey,
        kind: ctx.p.kind,
        target: ctx.p.target,
        msgId: ctx.p.msgId,
        authorId: ctx.p.authorId,
        prompt,
        ...norm,
        images: refs,
      },
      0,
    );
    ctx.effects.imageGen = true;
    await store.log(env, 'info', 'imagegen-queue', `${ctx.p.kind}:${ctx.p.target} model=${norm.model} size=${norm.aspectRatio} res=${norm.resolution} q=${norm.quality} refs=${refs.length}`);
    return {
      ok: true,
      status: 'generating',
      chosen: {
        model: norm.model,
        aspectRatio: norm.aspectRatio,
        resolution: norm.resolution,
        quality: norm.quality,
        references: refs.length,
      },
      note: '图片生成任务已提交，画好后会直接发到当前聊天；不用再调用 generate_image，先简短回一句让对方等一下。',
    };
  }
  if (name === 'send_image') {
    const url = String(a.url || '').trim();
    if (!isAllowedImageHost(url, env.IMAGE_ALLOW_HOSTS || '')) return { ok: false, error: '图片域名不在白名单或链接不安全' };
    if (!(await store.checkRateLimit(env, `img:${ctx.p.authorId}`, 5, 60))) return { ok: false, error: '发图太频繁了' };
    try {
      const up = await uploadMedia(env, ctx.p.kind, ctx.p.target, { fileType: 1, url });
      const fileInfo = up?.file_info;
      if (!fileInfo) return { ok: false, error: '上传图片失败' };
      await sendMedia(env, ctx.p.kind, ctx.p.target, fileInfo, ctx.p.msgId);
      ctx.effects.imageSent = true;
      await store.log(env, 'info', 'image', `${ctx.p.kind}:${ctx.p.target} ${new URL(url).hostname}`);
      return { ok: true };
    } catch (e) {
      await store.log(env, 'warn', 'image-fail', truncStr(e.message, 140));
      return { ok: false, error: truncStr(e.message, 120) };
    }
  }
  if (name === 'read_diary') {
    const days = Math.min(Math.max(Number(a.days) || 3, 1), 7);
    const rows = await store.listDiary(env, days);
    return { ok: true, diary: rows.map((r) => `${r.day}：${r.content}`) };
  }
  return { ok: false, error: `未知工具 ${name}` };
}

// ---------- 命令 ----------

async function handleCommand(env, p) {
  const text = p.text.trim();
  const c = cfg(env);
  const m = text.match(/^\/(\S+)/);
  if (!m) return null;
  const cmd = `/${m[1].toLowerCase()}`;

  if (cmd === '/help') {
    const core = COMMANDS.filter((x) => !/管理/.test(x.desc)).map((x) => `${x.name} · ${x.desc}`);
    const admin = COMMANDS.filter((x) => /管理/.test(x.desc)).map((x) => `${x.name} · ${x.desc}`);
    return [
      '**可用指令**',
      ...core,
      '',
      '**管理指令（管理员）**',
      ...admin,
    ].join('\n');
  }
  if (cmd === '/clear') {
    if (p.kind === 'group' && !isOwner(env, p.authorId)) return '群里的记录得让主人来清。';
    await store.clearChat(env, p.chatKey);
    return '**已清空**\n这个会话的对话记录和长期记忆都清干净了。';
  }
  if (cmd === '/compact') {
    if (p.kind === 'group' && !isOwner(env, p.authorId)) return '这个得让主人来。';
    const rows = await store.recentMessages(env, p.chatKey, 200);
    const keep = 4;
    if (rows.length <= keep) return '没什么可压缩的，消息还很少。';
    const oldRows = rows.slice(0, -keep);
    const sumRow = await store.getSummary(env, p.chatKey);
    const transcript = oldRows
      .map((r) => `[${r.role === 'model' ? '薇丝珀' : r.name || '群友'}] ${truncStr(r.content, 120)}`)
      .join('\n');
    let merged = '';
    try {
      const out = await generateText({
        env,
        model: env.LIGHT_MODEL || 'gemini-3.5-flash-lite',
        system: SUMMARY_SYSTEM,
        text: `旧摘要：${sumRow?.content || '（无）'}\n新聊天：\n${transcript}\n请输出合并后的新摘要。`,
        maxOutputTokens: 300,
        temperature: 0.3,
        timeoutMs: 12000,
      });
      merged = truncStr(String(out.text || '').replace(/\s+/g, ' ').trim(), 300);
    } catch (e) {
      await store.log(env, 'warn', 'compact-fail', truncStr(e?.message || String(e), 120));
      return '摘要生成失败，上下文没动。';
    }
    if (!merged) return '摘要生成失败，上下文没动。';
    const upto = oldRows[oldRows.length - 1].id;
    await store.setSummary(env, p.chatKey, merged, upto);
    const deleted = await store.deleteMessagesUpTo(env, p.chatKey, upto);
    await store.log(env, 'info', 'compact', `${p.chatKey} 压缩 ${deleted} 条，保留 ${keep} 条`);
    return [
      '**上下文已压缩**',
      `旧消息 ${deleted} 条 → 摘要，保留最近 ${keep} 条`,
      '',
      `> ${truncStr(merged, 260)}`,
    ].join('\n');
  }
  if (cmd === '/summary') {
    if (p.kind === 'group' && !isOwner(env, p.authorId)) return '这个得让主人来。';
    const sum = await store.getSummary(env, p.chatKey);
    if (!sum?.content) return '还没有摘要。';
    return ['**当前滚动摘要**', '', sum.content].join('\n');
  }
  if (cmd === '/context') {
    if (p.kind === 'group' && !isOwner(env, p.authorId)) return '这个得让主人来。';
    const [mc, memo, prof, sty, sum, mood] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_key = ?').bind(p.chatKey).first(),
      env.DB.prepare('SELECT COUNT(*) AS n FROM memories WHERE chat_key = ?').bind(p.chatKey).first(),
      env.DB.prepare('SELECT COUNT(*) AS n FROM profiles WHERE chat_key = ?').bind(p.chatKey).first(),
      store.listStyles(env, [p.chatKey, 'global'], 20),
      store.getSummary(env, p.chatKey),
      store.getMood(env, p.chatKey),
    ]);
    return [
      '**上下文概况**',
      `原始消息：${mc?.n || 0} 条（窗口 ${c.contextLimit}）`,
      `滚动摘要：${sum?.content ? `${sum.content.length} 字` : '无'}`,
      `长期记忆：${memo?.n || 0} 条`,
      `成员画像：${prof?.n || 0} 个`,
      `学到的语气：${sty.length} 条`,
      `当前心情：${mood.emotion} ${Math.round((mood.intensity || 0) * 100)}%`,
    ].join('\n');
  }
  if (cmd === '/clearmood') {
    if (p.kind === 'group' && !isOwner(env, p.authorId)) return '这个得让主人来。';
    await store.setMood(env, p.chatKey, { emotion: '平静', intensity: 0.3, energy: 0.6, note: '' });
    return '**心情已重置**\n现在是平静。';
  }
  if (cmd === '/stats') {
    if (!isOwner(env, p.authorId)) return '这个不给你看。';
    const dayStart = store.dayStartSec();
    const [row, evRows, mood] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE created_at >= ?').bind(dayStart).first(),
      env.DB.prepare('SELECT event, COUNT(*) AS n FROM logs WHERE created_at >= ? GROUP BY event').bind(dayStart).all(),
      store.getMood(env, p.chatKey),
    ]);
    const ev = {};
    for (const r of evRows?.results || []) ev[r.event] = r.n;
    return [
      '**今日统计**',
      `消息：${row?.n || 0} 条`,
      `回复：${ev.reply || 0} · 搜索：${ev.search || 0} · 语音：${ev.voice || 0}`,
      `邮件：${ev['mail-sent'] || 0} · 发图：${ev.image || 0} · 插话跳过：${ev['chime-skip'] || 0}`,
      `限流：${ev['rate-limited'] || 0} · 模型失败：${(ev['llm-heavy-fail'] || 0) + (ev['llm-main-fail'] || 0) + (ev['reply-failed'] || 0)}`,
      `心情：${mood.emotion} ${Math.round((mood.intensity || 0) * 100)}%`,
      `模型：${c.mainModel} / ${c.lightModel}`,
    ].join('\n');
  }
  if (cmd === '/logs') {
    if (!isOwner(env, p.authorId)) return '这个不给你看。';
    const rows = await store.listLogs(env, 15);
    if (!rows.length) return '暂时没有日志。';
    let body = rows
      .map((r) => {
        const ts = new Date(r.created_at * 1000).toISOString().replace('T', ' ').slice(5, 19);
        return `${ts} [${r.level}] ${r.event} ${sanitizeLog(r.detail, 140)}`;
      })
      .join('\n')
      .replace(/```/g, '[code]');
    if (body.length > 1500) body = body.slice(-1500);
    return ['**最近日志**', '', '```', body, '```'].join('\n');
  }
  if (cmd === '/ping') return '在。';
  if (cmd === '/whoami') return `**你的 openid**\n\`${p.authorId || '(未知)'}\``;
  if (text.startsWith('/')) return '不认识这个指令，/help 看看。';
  return null;
}

async function notifyOwner(env, text) {
  const ids = String(env.OWNER_OPENIDS || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  for (const id of ids.slice(0, 2)) {
    try {
      await sendText(env, 'c2c', id, truncStr(text, 400));
    } catch (e) {
      await store.log(env, 'warn', 'notify-fail', truncStr(e.message, 120));
    }
  }
}

// ---------- 回复任务 ----------

function nextQuotaResetMs() {
  // 免费额度按太平洋时间午夜重置（PST=UTC-8 → 08:00 UTC）
  const now = new Date();
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8, 0, 0));
  if (reset.getTime() <= now.getTime()) reset.setUTCDate(reset.getUTCDate() + 1);
  return reset.getTime();
}

async function callModelRouted(env, { contents, tools, system, heavy, toolConfig }) {
  const c = cfg(env);
  const mode = env.MODEL_MODE || 'auto';
  let cooldownUntil = 0;
  if (heavy && mode === 'auto') {
    try {
      cooldownUntil = Number((await store.getMisc(env, 'heavy_cooldown_until')) || 0);
    } catch {}
  }
  const tryHeavy = heavy && mode !== 'lite' && (mode === 'heavy' || Date.now() > cooldownUntil);
  if (tryHeavy) {
    try {
      const out = await generate({
        env,
        model: c.mainModel,
        system,
        contents,
        tools,
        toolConfig,
        maxOutputTokens: 1200,
        temperature: 0.95,
        thinkingLevel: c.mainThinking,
        timeoutMs: Number(env.MAIN_TIMEOUT_MS) || 7000,
      });
      return { out, model: c.mainModel };
    } catch (e) {
      const status = e.status || 0;
      const until = status === 429 ? nextQuotaResetMs() : Date.now() + 10 * 60_000;
      try {
        await store.setMisc(env, 'heavy_cooldown_until', String(Math.max(cooldownUntil, until)));
      } catch {}
      await store.log(env, 'warn', 'llm-heavy-fail', `${c.mainModel}: ${truncStr(e.message, 100)} (${status === 429 ? 'quota→reset' : 'cooldown 10m'})`);
    }
  }
  const out = await generate({
    env,
    model: c.lightModel,
    system,
    contents,
    tools,
    toolConfig,
    maxOutputTokens: 900,
    temperature: 0.95,
    timeoutMs: Number(env.LIGHT_TIMEOUT_MS) || 9000,
  });
  return { out, model: c.lightModel };
}

export async function handleReplyJob(env, job) {
  const p = job.payload;
  const c = cfg(env);
  const started = Date.now();
  const isGroup = p.kind === 'group';

  // 限流：同一个人 30 秒内最多 6 条，同一会话 1 分钟最多 20 条
  const [userOk, chatOk] = await Promise.all([
    store.checkRateLimit(env, `u:${p.authorId}`, 6, 30),
    store.checkRateLimit(env, `chat:${p.chatKey}`, 20, 60),
  ]);
  if (!userOk || !chatOk) {
    await store.log(env, 'info', 'rate-limited', `${p.chatKey} author=${String(p.authorId).slice(-8)} userOk=${userOk} chatOk=${chatOk}`);
    return;
  }
  if (p.chime) {
    const chimeOk = await store.checkRateLimit(env, `chime:${p.chatKey}`, 3, 300);
    if (!chimeOk) {
      await store.log(env, 'info', 'chime-skip', `${p.chatKey} 插话太频繁，本次跳过`);
      return;
    }
  }

  if (p.text.startsWith('/')) {
    const cmdReply = await handleCommand(env, p);
    if (cmdReply !== null) {
      if (typeof cmdReply === 'string' && cmdReply.trim()) {
        await sendMarkdown(env, p.kind, p.target, cmdReply, p.msgId);
      }
      return;
    }
  }

  const hasImage = (p.attachments || []).some((a) => /^image\//i.test(String(a.content_type || a.mime || '')));
  const cls = classifyFast({ text: p.text, hasImage });
  const heavy = shouldUseHeavy({ text: p.text, scene: cls.scene, hasImage, mode: env.MODEL_MODE || 'auto' });
  const moodScope = moodScopeFor(p);
  const scopes = p.kind === 'group' ? [p.chatKey, 'global'] : [p.chatKey, `user:${p.authorId}`, 'global'];

  const [prevMood, rows, memories, styles, members, summaryRow, diaryRows] = await Promise.all([
    store.getMood(env, moodScope),
    store.recentMessages(env, p.chatKey, c.contextLimit),
    store.relevantMemories(env, p.chatKey, p.text, c.memoryLimit),
    store.listStyles(env, scopes, 10),
    isGroup ? buildMembers(env, p.chatKey, p.authorId, p.name) : Promise.resolve([]),
    store.getSummary(env, p.chatKey),
    store.listDiary(env, 2),
  ]);
  const nextMoodData = applyMoodByScene(prevMood, cls.scene, cls.emotion, cls.intensity);
  await store.setMood(env, moodScope, nextMoodData);
  const mood = { ...prevMood, ...nextMoodData };

  const images = hasImage ? await fetchImageParts(p.attachments) : [];
  // 多人并发时只取“触发消息之前”的历史，并把当前要回复的消息单独标出来，避免接错人
  const curIdx = rows.findIndex((r) => r.msg_id && p.msgId && r.msg_id === p.msgId);
  const historyRows = curIdx >= 0 ? rows.slice(0, curIdx) : rows;
  const contents = mergeContents(historyRows, [], '');
  const speaker = p.name || '对方';
  const curText = `[${speaker}]：${p.text || '（发了一条消息）'}`;
  const marker = `（下面是现在要回复的消息，回复对象是 ${speaker}，不要接错成其他人说的话）\n${curText}`;
  if (contents.length && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts[0].text += `\n${marker}`;
  } else {
    contents.push({ role: 'user', parts: [{ text: marker }] });
  }
  if (images.length) contents[contents.length - 1].parts.push(...images);

  const strongEmotion =
    cls.intensity >= 0.75 || (['难过', '委屈', '生气', '激动'].includes(mood.emotion) && (mood.intensity || 0) >= 0.6);
  // 被要求时 80% 概率给语音；情绪强烈时允许发
  const allowVoice = (cls.want_voice && Math.random() < 0.8) || strongEmotion;

  const tools = [
    TOOL_DECLS.send_email,
    TOOL_DECLS.generate_image,
    TOOL_DECLS.send_image,
    TOOL_DECLS.web_search,
    TOOL_DECLS.web_fetch,
    TOOL_DECLS.read_logs,
    TOOL_DECLS.save_memory,
    TOOL_DECLS.forget_memory,
    TOOL_DECLS.recall_memory,
    TOOL_DECLS.who_is,
    TOOL_DECLS.get_weather,
    TOOL_DECLS.get_hotlist,
    TOOL_DECLS.read_diary,
  ];
  if (allowVoice) tools.push(TOOL_DECLS.send_voice);
  if (isGroup && !p.chime) tools.push(TOOL_DECLS.mention_user);

  const recentText = [...historyRows.slice(-10), { content: p.text || '' }].map((r) => String(r.content || '')).join('\n');
  const claudeBanMeme =
    /Claude|克劳德/i.test(recentText) &&
    /(?:我是|俺是|本人是|来自)?(?:中国大陆人|中国人|大陆人|内地人)/.test(p.text || '') &&
    String(p.text || '').length <= 40;
  const claudeBanReply = claudeBanMeme
    ? '你的账户已被封禁\n\n由于违反我们的服务条款，你的 Vesper 账户已经被封禁。如果你认为这是一个错误，请联系支持团队。'
    : '';

  const system = buildSystemPrompt({
    botName: c.botName,
    isGroup,
    nowLine: formatNowCST().line,
    senderName: p.name || '',
    senderOpenid: p.authorId || '',
    chime: Boolean(p.chime),
    summary: summaryRow?.content || '',
    diary: diaryRows.map((d) => `${d.day}：${d.content}`).join('\n'),
    scene: cls.scene,
    mood,
    styles,
    memories,
    members,
    requestVoice: cls.want_voice && allowVoice,
    easterEgg: claudeBanMeme ? 'claude-ban' : '',
  });

  const ctx = {
    p,
    allowVoice,
    memberIds: new Set(members.map((m) => m.openid)),
    mentions: [],
    effects: { voiceSent: false, mailSent: false, imageSent: false, imageGen: false },
  };

  const conversation = [...contents];
  let finalText = '';
  let usedModel = c.mainModel;
  let lastErr = null;

  try {
    if (claudeBanReply) {
      finalText = claudeBanReply;
      usedModel = 'easter-egg';
    } else for (let round = 0; round < 4; round++) {
      const forceDraw = round === 0 && cls.scene === '要画图' && !ctx.effects.imageGen;
      const toolConfig = forceDraw
        ? { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['generate_image'] } }
        : undefined;
      const { out, model } = await callModelRouted(env, { contents: conversation, tools, system, heavy, toolConfig });
      usedModel = model;
      if (out.text) finalText = out.text;
      if (!out.functionCalls.length) break;

      const modelContent = out.content?.parts?.length
        ? { role: out.content.role || 'model', parts: out.content.parts }
        : { role: 'model', parts: out.functionCalls.map((fc) => ({ functionCall: { name: fc.name, args: fc.args } })) };
      conversation.push(modelContent);

      const respParts = [];
      for (const fc of out.functionCalls) {
        const res = await runTool(env, fc.name, fc.args, ctx);
        const fr = { name: fc.name, response: res };
        if (fc.id) fr.id = fc.id;
        respParts.push({ functionResponse: fr });
      }
      conversation.push({ role: 'user', parts: respParts });

      if (round === 3) {
        // 轮次用尽，强制要一段文字
        const lastRound = await callModelRouted(env, { contents: conversation, tools: [], system, heavy });
        usedModel = lastRound.model;
        if (lastRound.out.text) finalText = lastRound.out.text;
      }
    }
  } catch (e) {
    lastErr = e;
    await store.log(env, 'error', 'llm-fail', `主备都失败: ${truncStr(e.message, 160)}`);
  }

  if (!finalText && !ctx.effects.voiceSent && !ctx.effects.mailSent && !ctx.effects.imageGen) {
    const fallback = '……走神了一下，等会儿再跟我说。';
    await sendMarkdown(env, p.kind, p.target, fallback, p.msgId);
    await store.addMessage(env, { chatKey: p.chatKey, role: 'model', content: fallback });
    if (lastErr) {
      await store.log(env, 'error', 'reply-failed', `chat=${p.chatKey} err=${truncStr(lastErr.message, 200)}`);
      await notifyOwner(env, `⚠️ 回复失败 ${p.chatKey}：${truncStr(lastErr.message, 160)}`);
    }
    return;
  }

  // 三种回复方式随机：直接回 / 引用回 / @回（私聊只有直接回、引用回；插话不 @ 人）
  const modePool = isGroup && !p.chime ? ['direct', 'quote', 'at'] : ['direct', 'quote'];
  let replyMode = claudeBanReply ? 'direct' : modePool[Math.floor(Math.random() * modePool.length)];
  if (replyMode === 'quote' && !p.quoteIdx) replyMode = 'direct';
  if (replyMode === 'at' && !p.authorId) replyMode = 'direct';
  if (replyMode === 'at' && !ctx.mentions.includes(p.authorId)) ctx.mentions.push(p.authorId);

  let replyText = cleanReply(finalText || '');
  replyText = replyText.replace(/<qqbot-at-user\s+id="[^"]*"\s*\/>/g, '').replace(/<@!?[^>]*>/g, '').trim();
  if (replyText.length <= 40) replyText = replyText.replace(/。+$/, '');
  if (ctx.mentions.length) {
    const prefix = ctx.mentions.map(renderMentionTag).join(' ') + ' ';
    replyText = prefix + replyText;
  }

  if (replyText.trim()) {
    await store.addMessage(env, { chatKey: p.chatKey, role: 'model', content: replyText });
    const chunks = splitForQQ(replyText);
    for (let i = 0; i < chunks.length; i++) {
      if (i > 0) await sleep(220 + Math.floor(Math.random() * 220));
      const opts = replyMode === 'quote' && i === 0 ? { quoteIdx: p.quoteIdx } : {};
      try {
        if (needsMarkdown(chunks[i])) {
          const r = await sendMarkdown(env, p.kind, p.target, chunks[i], p.msgId, opts);
          if (r?.fallback) await store.log(env, 'warn', 'md-fallback', `${p.kind}: markdown 发送失败，已回退纯文本`);
        } else {
          await sendText(env, p.kind, p.target, chunks[i], p.msgId, opts);
        }
      } catch (e) {
        if (opts.quoteIdx) {
          // 引用失败就退回直接回
          try {
            await sendText(env, p.kind, p.target, chunks[i], p.msgId);
            replyMode = 'direct-fallback';
            continue;
          } catch (e2) {
            await store.log(env, 'error', 'send-fail', `${p.kind}:${p.target} ${truncStr(e2.message, 160)}`);
            break;
          }
        }
        await store.log(env, 'error', 'send-fail', `${p.kind}:${p.target} ${truncStr(e.message, 160)}`);
        break;
      }
    }
  }

  await store.log(
    env,
    'info',
    'reply',
    `${p.chatKey} ${usedModel} scene=${cls.scene} mood=${mood.emotion} heavy=${heavy ? 1 : 0}${p.chime ? ' chime=1' : ''} mode=${replyMode} ${Date.now() - started}ms${hasImage ? ' img' : ''}${ctx.effects.voiceSent ? ' voice' : ''}${ctx.effects.mailSent ? ' mail' : ''}${ctx.effects.imageGen ? ' genimg' : ''}`,
  );

  try {
    if (!(await store.hasPendingJob(env, 'learn', p.chatKey))) {
      await store.enqueueJob(env, 'learn', { chatKey: p.chatKey, kind: p.kind }, 3);
    }
  } catch (e) {
    await store.log(env, 'warn', 'learn-enqueue', truncStr(e?.message || String(e), 120));
  }
}

// ---------- 学习任务 ----------

export async function handleLearnJob(env, job) {
  const { chatKey } = job.payload;
  const c = cfg(env);
  const lastId = Number((await store.getMisc(env, `learn:${chatKey}`)) || 0);
  const { results } = await env.DB.prepare(
    'SELECT id, role, name, author_id, content FROM messages WHERE chat_key = ? AND id > ? ORDER BY id ASC LIMIT 30',
  )
    .bind(chatKey, lastId)
    .all();
  const rows = results || [];
  if (rows.length < 2) {
    if (rows.length) await store.setMisc(env, `learn:${chatKey}`, rows[rows.length - 1].id);
    return;
  }

  const learnRows = rows.filter((r) => !(r.role === 'user' && String(r.content || '').startsWith('/')));
  const userRows = learnRows.filter((r) => r.role === 'user');
  const transcript = learnRows
    .map((r) => `[${r.role === 'model' ? '薇丝珀' : `${r.name || '群友'}(${r.author_id})`}] ${truncStr(r.content, 220)}`)
    .join('\n');

  let analysis = null;
  try {
    const out = await generateText({
      env,
      model: c.lightModel,
      system: ANALYST_PROMPT,
      text: `聊天记录（chat=${chatKey}）：\n${transcript}`,
      maxOutputTokens: 700,
      temperature: 0.3,
      responseMimeType: 'application/json',
      timeoutMs: 10000,
    });
    analysis = parseJsonLoose(out.text);
  } catch (e) {
    await store.log(env, 'warn', 'learn-fail', truncStr(e.message, 160));
    throw e;
  }

  if (analysis && typeof analysis === 'object') {
    const styles = Array.isArray(analysis.styles) ? analysis.styles.slice(0, 5) : [];
    let added = 0;
    const compact = (x) => String(x || '').replace(/\s+/g, '');
    for (const s of styles) {
      if (!s || !STYLE_CATEGORIES.has(s.category)) continue;
      const content = stripMention(s.content || '').trim();
      if (!content || content.startsWith('/') || isJunk(content) || isGenericChatter(content) || !isLearnedStyleCandidate(content)) continue;
      const cc = compact(content);
      // 必须真的在真人消息里出现过，防止模型把机器人自己的话或幻觉当口头禅
      const hit = userRows.find((r) => compact(r.content).includes(cc));
      if (!hit) continue;
      const scope = s.scope === 'user' && s.source_id && hit.author_id === s.source_id ? `user:${s.source_id}` : chatKey;
      await store.upsertStyle(env, { scope, category: s.category, content });
      added++;
    }
    const memories = Array.isArray(analysis.memories) ? analysis.memories.slice(0, 3) : [];
    let memAdded = 0;
    for (const m of memories) {
      const text = String(m || '').trim();
      if (text && !isJunk(text) && isLearnableMemory(text) && (await store.addMemory(env, chatKey, text))) memAdded++;
    }
    if (memAdded) await store.pruneMemories(env, chatKey, 50);
    const profiles = Array.isArray(analysis.profiles) ? analysis.profiles.slice(0, 5) : [];
    const validIds = new Set(userRows.map((r) => r.author_id).filter(Boolean));
    for (const pr of profiles) {
      if (!pr || !pr.openid || !pr.note) continue;
      if (!validIds.has(String(pr.openid))) continue;
      const note = String(pr.note).trim();
      if (note && note.length <= 80 && !isJunk(note)) await store.updateProfileSummary(env, chatKey, String(pr.openid), note);
    }
    const em = analysis.emotion;
    if (em && em.emotion) {
      const mood = await store.getMood(env, chatKey);
      const intensity = Number.isFinite(Number(em.intensity)) ? Number(em.intensity) : mood.intensity;
      const energyDelta = em.emotion === '难过' || em.emotion === '委屈' ? -0.08 : em.emotion === '开心' ? 0.06 : 0;
      const blended = Math.round(((mood.intensity || 0.3) * 0.5 + intensity * 0.5) * 100) / 100;
      await store.setMood(env, chatKey, {
        emotion: String(em.emotion).slice(0, 8),
        intensity: Math.min(1, blended),
        energy: Math.max(0.1, Math.min(1, (mood.energy || 0.6) + energyDelta)),
        note: em.note ? truncStr(String(em.note), 60) : mood.note,
      });
    }
    const junkCount = Array.isArray(analysis.junk) ? analysis.junk.length : 0;
    await store.log(env, 'info', 'learn', `${chatKey} styles+${added} junk=${junkCount}`);
  }
  await store.setMisc(env, `learn:${chatKey}`, rows[rows.length - 1].id);

  // 滚动摘要：自上次摘要以来积累了 >=8 条真人消息就合并一次
  try {
    const sumRow = await store.getSummary(env, chatKey);
    const upto = sumRow?.upto_id || 0;
    const { results: newer } = await env.DB.prepare(
      'SELECT id, role, name, content FROM messages WHERE chat_key = ? AND id > ? ORDER BY id ASC LIMIT 40',
    )
      .bind(chatKey, upto)
      .all();
    const list = newer || [];
    const userCount = list.filter((r) => r.role === 'user' && !String(r.content || '').startsWith('/')).length;
    if (list.length && userCount >= 8) {
      const text = list
        .map((r) => `[${r.role === 'model' ? '薇丝珀' : r.name || '群友'}] ${truncStr(r.content, 160)}`)
        .join('\n');
      const out = await generateText({
        env,
        model: env.LIGHT_MODEL || 'gemini-3.5-flash-lite',
        system: SUMMARY_SYSTEM,
        text: `旧摘要：${sumRow?.content || '（无）'}\n新聊天：\n${text}\n请输出合并后的新摘要。`,
        maxOutputTokens: 300,
        temperature: 0.3,
        timeoutMs: 10000,
      });
      const merged = truncStr(String(out.text || '').replace(/\s+/g, ' ').trim(), 220);
      if (merged) {
        await store.setSummary(env, chatKey, merged, list[list.length - 1].id);
        await store.log(env, 'info', 'summary', `${chatKey} ${merged.length}字`);
      }
    }
  } catch (e) {
    await store.log(env, 'warn', 'summary-fail', truncStr(e?.message || String(e), 120));
  }
}

// ---------- 语音 / 邮件任务（保留给队列重试用） ----------

export async function handleVoiceJob(env, job) {
  const { kind, target, msgId, text } = job.payload;
  if (!text) return;
  await sendVoice(env, kind, target, text, msgId);
  await store.log(env, 'info', 'voice', `${kind}:${target} ${text.length}字`);
}

export async function handleMailJob(env, job) {
  const { to, subject, body, html } = job.payload;
  const res = await guardedSendMail(env, { to, subject, body, html });
  if (!res.ok) throw new Error(res.error);
  return res;
}

export async function handleImageJob(env, job) {
  const p = job.payload || {};
  if (!p.prompt) return;
  const t0 = Date.now();
  const refs = p.images?.length ? await fetchReferenceImages(p.images) : [];
  const out = await generateImage(env, {
    prompt: p.prompt,
    model: p.model,
    aspectRatio: p.aspectRatio,
    quality: p.quality,
    images: refs,
  });
  const up = await uploadMedia(env, p.kind, p.target, { fileType: 1, url: out.url });
  const fileInfo = up?.file_info;
  if (!fileInfo) throw new Error('上传生成图片失败');
  await sendMedia(env, p.kind, p.target, fileInfo, p.msgId);
  await store.log(
    env,
    'info',
    'imagegen',
    `${p.kind}:${p.target} ${p.model} ${p.aspectRatio} ${p.quality} refs=${refs.length} ${Date.now() - t0}ms credits=${out.credits ?? '?'}`,
  );
}

// ---------- 队列执行 ----------

const HANDLERS = {
  reply: handleReplyJob,
  learn: handleLearnJob,
  voice: handleVoiceJob,
  mail: handleMailJob,
  image: handleImageJob,
};

export async function runJobById(env, jobId) {
  const row = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(jobId).first();
  if (!row || row.status !== 'pending') return;
  const t = nowSec();
  const r = await env.DB.prepare(
    "UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(t, jobId)
    .run();
  if ((r.meta?.changes || 0) !== 1) return;
  let payload = {};
  try {
    payload = JSON.parse(row.payload || '{}');
  } catch {}
  const job = { ...row, payload, attempts: (row.attempts || 0) + 1 };
  const handler = HANDLERS[job.kind];
  if (!handler) {
    await store.finishJob(env, job.id, { status: 'failed', error: `未知任务 ${job.kind}` });
    return;
  }
  try {
    await handler(env, job);
    await store.finishJob(env, job.id, { status: 'done' });
  } catch (e) {
    const errText = e?.message || String(e);
    const exhausted = await store.retryOrFailJob(env, job, errText);
    if (exhausted) await notifyOwner(env, `⚠️ 任务 ${job.kind} 连续失败：${truncStr(errText, 200)}`);
  }
}

export async function processPendingJobs(env, max = 5) {
  await store.resetStuckJobs(env);
  const t = nowSec();
  const { results } = await env.DB.prepare(
    "SELECT id FROM jobs WHERE status = 'pending' AND run_after <= ? ORDER BY id ASC LIMIT ?",
  )
    .bind(t, max)
    .all();
  for (const r of results || []) {
    await runJobById(env, r.id);
  }
}
