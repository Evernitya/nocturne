// Gemini 中转调用（gemini.lyxowo.top），支持官方 function calling

export class GeminiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
  }
}

export function isLiteModel(model) {
  return /flash-lite/i.test(model || '');
}

function extract(data) {
  const cand = data?.candidates?.[0];
  const parts = cand?.content?.parts || [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();
  const functionCalls = parts
    .filter((p) => p.functionCall)
    .map((p) => ({
      id: p.functionCall.id || '',
      name: p.functionCall.name,
      args: p.functionCall.args || {},
    }));
  return {
    text,
    functionCalls,
    content: cand?.content || null,
    finishReason: cand?.finishReason || '',
    usage: data?.usageMetadata || null,
    modelVersion: data?.modelVersion || '',
  };
}

export async function generate({
  env,
  model,
  system,
  contents,
  tools = [],
  maxOutputTokens = 1024,
  temperature = 0.95,
  thinkingLevel,
  toolConfig,
  responseMimeType,
  timeoutMs = 25000,
}) {
  const base = (env.RELAY_URL || 'https://gemini.lyxowo.top').replace(/\/+$/, '');
  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = { contents };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (tools.length) {
    body.tools = [{ functionDeclarations: tools }];
    body.toolConfig = toolConfig || { functionCallingConfig: { mode: 'AUTO' } };
  }
  const gen = { temperature, maxOutputTokens };
  if (thinkingLevel && !isLiteModel(model)) gen.thinkingConfig = { thinkingLevel };
  if (responseMimeType) gen.responseMimeType = responseMimeType;
  body.generationConfig = gen;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.RELAY_TOKEN || '',
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new GeminiError(e.name === 'AbortError' ? `超时 ${timeoutMs}ms` : `网络错误: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await r.text();
  if (!r.ok) {
    throw new GeminiError(`HTTP ${r.status}: ${text.slice(0, 300)}`, r.status);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new GeminiError('返回不是 JSON', r.status);
  }
  const out = extract(data);
  if (!out.text && !out.functionCalls.length) {
    throw new GeminiError(`空回复 finishReason=${out.finishReason}`, r.status);
  }
  return out;
}

/** 纯文本快捷调用 */
export function generateText({ text, userParts, contents, ...opts }) {
  const list = contents || [{ role: 'user', parts: [{ text }, ...(userParts || [])] }];
  return generate({ ...opts, contents: list });
}

/** 从模型输出里解析 JSON（允许 ```json 包裹） */
export function parseJsonLoose(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  const start = body.search(/[[{]/);
  if (start < 0) return null;
  const open = body[start];
  const close = open === '{' ? '}' : ']';
  const end = body.lastIndexOf(close);
  if (end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 图片附件 → Gemini inline_data parts */
export async function fetchImageParts(attachments, { maxImages = 2, maxBytes = 6 * 1024 * 1024 } = {}) {
  const parts = [];
  for (const a of (attachments || []).slice(0, maxImages)) {
    const ct = String(a.content_type || a.mime || '');
    if (!/^image\//i.test(ct)) continue;
    try {
      const r = await fetch(a.url);
      if (!r.ok) continue;
      const buf = new Uint8Array(await r.arrayBuffer());
      if (!buf.length || buf.length > maxBytes) continue;
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) {
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      }
      parts.push({ inline_data: { mime_type: ct.split(';')[0], data: btoa(bin) } });
    } catch {
      // 图片拿不到就跳过
    }
  }
  return parts;
}
