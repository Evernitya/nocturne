// 联网搜索：DeepSeek Search 为主，维基百科兜底；网页正文抓取

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, clear: () => clearTimeout(timer) };
}

function htmlToText(input) {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractReadable(html, maxLen = 3200) {
  const raw = String(html || '');
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? htmlToText(titleMatch[1]) : '';
  let body = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const main = body.match(/<(article|main)[^>]*>([\s\S]*?)<\/\1>/i);
  if (main) body = main[2];
  const text = htmlToText(body);
  return { title, text: text.slice(0, maxLen) };
}

export function isSafeUrl(input) {
  let u;
  try {
    u = new URL(String(input || '').trim());
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (host === 'metadata.google.internal') return false;
  // URL normalizes alternate IPv4 spellings (decimal/octal/hex) to dotted form.
  // Reject IPv6 literals entirely: classifying all special-purpose and mapped
  // ranges safely is error-prone, and page fetching does not need literal IPs.
  if (host.includes(':')) return false;
  if (/^\d+(\.\d+){3}$/.test(host)) {
    const octets = host.split('.').map(Number);
    if (octets.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false;
    const [a, b, c] = octets;
    if (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) ||
      (a === 198 && ((b === 18 || b === 19) || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    ) return false;
  }
  return true;
}

/** DeepSeek Search API */
export async function deepseekSearch(env, query, count = 5) {
  const key = env.DEEPSEEK_API_KEY || '';
  if (!key) throw new Error('DEEPSEEK_API_KEY 未配置');
  const { signal, clear } = withTimeout(12000);
  try {
    const r = await fetch('https://api.deepseek.com/v1/tools/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: String(query).slice(0, 300), max_results: count, need_content: false }),
      signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`DeepSeek Search ${r.status}: ${text.slice(0, 160)}`);
    const d = JSON.parse(text);
    const list = Array.isArray(d.results) ? d.results : [];
    return list.slice(0, count).map((x) => ({
      title: String(x.title || '').slice(0, 120),
      url: String(x.url || ''),
      site: String(x.site_name || ''),
      date: x.date ? String(x.date).slice(0, 10) : '',
      summary: String(x.summary || x.snippet || x.content || '').replace(/\s+/g, ' ').slice(0, 400),
    }));
  } finally {
    clear();
  }
}

/** 维基百科兜底 */
export async function wikipediaSearch(env, query, count = 5) {
  const { signal, clear } = withTimeout(10000);
  try {
    const q = encodeURIComponent(String(query).slice(0, 200));
    const url = `https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=${q}&srlimit=${count}&format=json&utf8=1&origin=*`;
    const r = await fetch(url, { headers: { 'User-Agent': 'NocturneBot/1.0 (QQ bot)' }, signal });
    if (!r.ok) throw new Error(`Wikipedia ${r.status}`);
    const d = await r.json();
    const list = d?.query?.search || [];
    return list.slice(0, count).map((x) => ({
      title: String(x.title || ''),
      url: `https://zh.wikipedia.org/wiki/${encodeURIComponent(x.title || '')}`,
      site: '维基百科',
      date: '',
      summary: htmlToText(x.snippet || '').slice(0, 300),
    }));
  } finally {
    clear();
  }
}

/** 多来源搜索：DeepSeek 主，失败/无结果回落维基 */
export async function webSearch(env, query, count = 5) {
  const n = Math.max(1, Math.min(Number(count) || 5, 8));
  const q = String(query || '').trim();
  if (!q) throw new Error('搜索关键词为空');
  let primaryErr = '';
  try {
    const results = await deepseekSearch(env, q, n);
    if (results.length) return { engine: 'deepseek', results };
  } catch (e) {
    primaryErr = e.message || String(e);
  }
  try {
    const results = await wikipediaSearch(env, q, n);
    if (results.length) return { engine: 'wikipedia', results, fallback_note: primaryErr ? 'DeepSeek 搜索不可用，已回落维基' : '' };
  } catch (e) {
    primaryErr = primaryErr || e.message || String(e);
  }
  if (primaryErr) throw new Error(primaryErr);
  return { engine: 'none', results: [] };
}

/** 抓取网页正文（带 SSRF 校验、手动跟随重定向） */
export async function fetchPage(env, inputUrl, maxLen = 3200) {
  let current = String(inputUrl || '').trim();
  for (let hop = 0; hop < 4; hop++) {
    if (!isSafeUrl(current)) throw new Error('链接不安全或格式不对');
    const { signal, clear } = withTimeout(9000);
    let r;
    try {
      r = await fetch(current, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
        },
        redirect: 'manual',
        signal,
      });
    } catch (e) {
      clear();
      throw new Error(e.name === 'AbortError' ? '网页请求超时' : `网页请求失败: ${e.message}`);
    }
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const loc = r.headers.get('location');
      clear();
      if (!loc) throw new Error('重定向缺少地址');
      current = new URL(loc, current).toString();
      continue;
    }
    if (!r.ok) {
      clear();
      throw new Error(`网页返回 ${r.status}`);
    }
    const ct = r.headers.get('content-type') || '';
    const buf = await r.arrayBuffer();
    clear();
    const raw = new TextDecoder('utf-8').decode(buf.slice(0, 600_000));
    if (/json/i.test(ct)) return { url: current, title: '', text: raw.slice(0, maxLen) };
    if (!/html|xml|text/i.test(ct)) throw new Error(`不支持的内容类型: ${ct.slice(0, 40)}`);
    const { title, text } = extractReadable(raw, maxLen);
    return { url: current, title, text };
  }
  throw new Error('重定向次数过多');
}

export const _test = { extractReadable, isSafeUrl, htmlToText };
