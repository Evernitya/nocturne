// 文本清洗与纯函数工具（可在 Node 下直接测试）

export function normalizeQQContent(text) {
  return String(text || '')
    .replace(/<faceType=[^>]*>/g, '[表情]')
    .replace(/<(?:mface|marketface|emoji)[^>]*>/gi, '[表情]')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripMention(text) {
  return String(text || '')
    .replace(/<@!?[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanReply(text) {
  let t = String(text || '').trim();
  t = t.replace(/^["“]([\s\S]*)["”]$/, '$1').trim();
  return t;
}

/** 纯文本兜底时去掉常见的 markdown 标记 */
export function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*\n?/g, '').trim())
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 $2')
    .trim();
}

/** 按段落/句子切分，尽量不超过 max 字 */
export function splitReply(text, max = 800) {
  const t = String(text || '').trim();
  if (!t) return [];
  if (t.length <= max) return [t];
  const chunks = [];
  let rest = t;
  while (rest.length > max) {
    let cut = -1;
    for (const sep of ['\n\n', '\n', '。', '！', '？', '.', '!', '?', '；', ';', ' ']) {
      const i = rest.lastIndexOf(sep, max);
      if (i > max * 0.35) {
        cut = i + sep.length;
        break;
      }
    }
    if (cut < 0) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

/** 垃圾信息判定：广告、拉群、刷屏、纯符号、纯链接 */
export function isJunk(text) {
  const t = stripMention(text);
  if (!t) return true;
  const compact = t.replace(/\s+/g, '');
  if (compact.length < 2) return true;
  if (/^(.)\1{5,}$/.test(compact)) return true;
  if (/^[\p{P}\p{S}\d]+$/u.test(compact)) return true;
  if (/^https?:\/\/\S+$/i.test(compact)) return true;
  if (/加群|扫码|扫码领|免费领|领取福利|优惠券|代刷|刷单|兼职|日结|私聊我|低价|出售|出租|外挂|开挂|返利|引流|https?:\/\//i.test(t)) {
    if (t.length < 120 || /加群|扫码|优惠|代刷|刷单|兼职|返利/i.test(t)) return true;
  }
  return false;
}

export function isGenericChatter(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  return /^(你好|您好|在吗|在不|晚安|早安|早上好|下午好|晚上好|哈哈+|哈哈哈+|笑死|好的?|嗯+|哦+|发个语音|你在干嘛|干嘛|可以|对|行)[?？!！。.~…、]*$/.test(t);
}

/** 学到的表达过滤：只允许脱离任务也能复用的短口头习惯 */
export function isLearnedStyleCandidate(text) {
  const t = String(text || '').trim();
  if (!t || t.length < 2 || t.length > 12) return false;
  if (/[A-Za-z]{2,}|\d/.test(t)) return false;
  if (/^(我是|我叫|我来自|我在|本人是)/.test(t)) return false;
  if (/(帮我|给我|替我|请你|麻烦你|工具|联网|搜索|生成|画|改图|生图|语音|邮件|图片|照片|猫娘|萝莉|圣诞|路线图|跨年|模仿|测试|功能)/.test(t)) return false;
  if (/^(帮我|给我|替我|请你|麻烦|把|将|让|叫|发个|发条|生成|画)/.test(t)) return false;
  if (/[?？]$/.test(t) && t.length > 4) return false;
  return true;
}

/** 长期记忆过滤：排除一次性命令/请求和测试 */
export function isLearnableMemory(text) {
  const t = String(text || '').trim();
  if (!t || t.length < 4 || t.length > 120) return false;
  if (/^(用户|对方|群友|他|她)?(让|叫|请|要求|命令|请求|找)/.test(t) && /(薇丝珀|Vesper|机器人|你)/i.test(t)) return false;
  if (/(让|叫|请|要求|命令|找).{0,6}(薇丝珀|Vesper|你|机器人).{0,12}(画|生成|做|发|改|查|搜|写|P|拍|模仿|换)/i.test(t)) return false;
  if (/测试|试试|这个功能|工具|生图|画图|跨年路线图/.test(t)) return false;
  return true;
}

import { isSafeUrl } from './search.mjs';

const DEFAULT_IMAGE_HOSTS = [
  'qpic.cn', 'qq.com', 'hdslb.com', 'bilibili.com', 'baidu.com', 'sinaimg.cn', 'zhimg.com',
  'doubanio.com', 'unsplash.com', 'wikimedia.org', 'githubusercontent.com', 'deepseek.com',
  'byteimg.com', 'ixigua.com', '126.net', '360buyimg.com', 'alicdn.com', 'gstatic.com',
  'googleusercontent.com', 'pinimg.com', 'twimg.com',
];

export function isAllowedImageHost(url, extraHosts = '') {
  const raw = String(url || '').trim();
  if (!isSafeUrl(raw)) return false;
  let host;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }
  const extra = String(extraHosts || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return [...DEFAULT_IMAGE_HOSTS, ...extra].some((h) => host === h || host.endsWith(`.${h}`));
}

export function isValidEmail(addr) {
  const s = String(addr || '').trim().toLowerCase();
  if (s.length < 6 || s.length > 254) return false;
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(s);
}

/** 日志脱敏：token/授权码/长串 */
export function sanitizeLog(text, max = 600) {
  let t = String(text || '');
  t = t.replace(/(Bearer|QQBot)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***');
  t = t.replace(/(token|secret|pass|authorization|api[_-]?key)["'\s:=]+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 ***');
  t = t.replace(/[A-Za-z0-9+/=_-]{48,}/g, '***');
  t = t.replace(/\b\d{6,12}\b/g, '***');
  return t.length > max ? `${t.slice(0, max)}…` : t;
}


export function sanitizeHtml(input) {
  let s = String(input || '').slice(0, 24000);
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<iframe[\s\S]*?<\/iframe>/gi, '');
  s = s.replace(/<(object|embed|form)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/javascript:/gi, '');
  return s.trim();
}

export function extractMsgIdx(messageScene) {
  if (!messageScene) return '';
  const ext = messageScene.ext;
  const list = Array.isArray(ext) ? ext : ext ? [ext] : [];
  for (const e of list) {
    const s = typeof e === 'string' ? e : JSON.stringify(e);
    const m = s.match(/(?:^|[^A-Za-z0-9_])msg_idx["']?\s*[:=]\s*["']?(REFIDX_[A-Za-z0-9+/=_-]+)/);
    if (m) return m[1];
  }
  return '';
}

/** 东八区时间描述：日期、时刻、星期、时段 */
export function formatNowCST(now = Date.now()) {
  const d = new Date(now + 8 * 3600_000);
  const p = (n) => String(n).padStart(2, '0');
  const h = d.getUTCHours();
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const period =
    h < 5 ? '凌晨' : h < 8 ? '早上' : h < 11 ? '上午' : h < 13 ? '中午' : h < 17 ? '下午' : h < 19 ? '傍晚' : h < 23 ? '晚上' : '深夜';
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(h)}:${p(d.getUTCMinutes())}`,
    weekday: weekdays[d.getUTCDay()],
    period,
    line: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(h)}:${p(d.getUTCMinutes())} ${weekdays[d.getUTCDay()]}（${period}）`,
  };
}

export function truncStr(s, n) {
  const t = String(s || '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function todayKey(now = Date.now()) {
  // 东八区日期 YYYYMMDD
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
}
