// 图片生成：Grsai GPT Image 接口（文字生图 / 参考图编辑），由工具参数决定模型与档位

export const IMAGE_MODELS = [
  'gpt-image-2.6',
  'gpt-image-2.6-flare',
  'gpt-image-2.6-sunburst',
  'gpt-image-2.5',
  'gpt-image-2.5-flare',
  'gpt-image-2.5-sunburst',
  'gpt-image-2-vip',
  'gpt-image-2',
];

export const IMAGE_RATIOS = [
  'auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3',
  '5:4', '4:5', '21:9', '9:21', '2:1', '1:2', '3:1', '1:3',
];

export const IMAGE_RESOLUTIONS = ['auto', '1K', '2K', '4K'];
export const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
export const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6';

const BASE_RATIOS = new Set([
  'auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3',
  '5:4', '4:5', '21:9', '9:21', '2:1', '1:2',
]);

// 高清模型（vip / flare / sunburst）像素档位：[1K, 2K, 4K]
const HIGH_SIZES = {
  '1:1': ['1024x1024', '2048x2048', '2880x2880'],
  '16:9': ['1280x720', '2048x1152', '3840x2160'],
  '9:16': ['720x1280', '1152x2048', '2160x3840'],
  '4:3': ['1152x864', '2304x1728', '3264x2448'],
  '3:4': ['864x1152', '1728x2304', '2448x3264'],
  '3:2': ['1536x1024', '2048x1360', '3504x2336'],
  '2:3': ['1024x1536', '1360x2048', '2336x3504'],
  '5:4': ['1120x896', '2240x1792', '3200x2560'],
  '4:5': ['896x1120', '1792x2240', '2560x3200'],
  '21:9': ['1456x624', '2912x1248', '3840x1648'],
  '9:21': ['624x1456', '1248x2912', '1648x3840'],
  '3:1': ['2048x688', '3840x1280', '3840x1280'],
  '1:3': ['688x2048', '1280x3840', '1280x3840'],
  '2:1': ['1536x768', '3072x1536', '3840x1920'],
  '1:2': ['768x1536', '1536x3072', '1920x3840'],
};

function modelSpec(model) {
  if (model === 'gpt-image-2-vip') {
    return { high: true, qualities: ['auto', 'low', 'medium', 'high'] };
  }
  if (model.endsWith('-flare') || model.endsWith('-sunburst')) {
    return { high: true, qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] };
  }
  return { high: false, qualities: ['auto'] };
}

/** 把模型选的模型/比例/分辨率/精度档位规整成接口参数 */
export function normalizeImageRequest(args = {}) {
  const model = IMAGE_MODELS.includes(args.model) ? args.model : DEFAULT_IMAGE_MODEL;
  const spec = modelSpec(model);
  const rawRatio = String(args.aspect_ratio || args.aspectRatio || 'auto').trim();
  const rawRes = String(args.resolution || 'auto').trim().toUpperCase();
  const rawQuality = String(args.quality || 'auto').trim().toLowerCase();
  const quality = spec.qualities.includes(rawQuality) ? rawQuality : 'auto';

  if (!spec.high) {
    const ratio = BASE_RATIOS.has(rawRatio) ? rawRatio : rawRatio === '3:1' ? '2:1' : rawRatio === '1:3' ? '1:2' : 'auto';
    return { model, aspectRatio: ratio, quality, resolution: '1K' };
  }

  if (rawRatio === 'auto' || !HIGH_SIZES[rawRatio]) {
    const resolution = rawRes === '2K' || rawRes === '4K' ? rawRes : rawRes === '1K' ? '1K' : 'auto';
    return { model, aspectRatio: 'auto', quality, resolution };
  }

  const idx = rawRes === '4K' ? 2 : rawRes === '2K' ? 1 : 0;
  const sizes = HIGH_SIZES[rawRatio];
  return {
    model,
    aspectRatio: sizes[Math.min(idx, sizes.length - 1)],
    quality,
    resolution: idx === 2 ? '4K' : idx === 1 ? '2K' : '1K',
  };
}

/** 当前消息里的图片附件 → 参考图列表（只存 URL，等任务执行时再下载转 base64） */
export function pickReferenceAttachments(attachments, max = 3) {
  const out = [];
  for (const a of attachments || []) {
    if (out.length >= max) break;
    const ct = String(a?.content_type || a?.mime || '');
    if (!/^image\//i.test(ct) || !a?.url) continue;
    out.push({ url: a.url, content_type: ct });
  }
  return out;
}

/** 下载参考图并转成 data URL（接口接受 data:image/...;base64,...） */
export async function fetchReferenceImages(attachments, { maxImages = 3, maxBytes = 6 * 1024 * 1024 } = {}) {
  const picked = pickReferenceAttachments(attachments, maxImages);
  const results = await Promise.all(
    picked.map(async (a) => {
      try {
        const r = await fetch(a.url);
        if (!r.ok) return null;
        const ct = String(r.headers.get('content-type') || a.content_type || 'image/png').split(';')[0].trim().toLowerCase();
        if (!/^image\//i.test(ct)) return null;
        const buf = new Uint8Array(await r.arrayBuffer());
        if (!buf.length || buf.length > maxBytes) return null;
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) {
          bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        return `data:${ct};base64,${btoa(bin)}`;
      } catch {
        return null;
      }
    }),
  );
  return results.filter(Boolean);
}

/** 调用图片生成接口（同步 JSON） */
export async function generateImage(env, { prompt, model, aspectRatio, quality, images = [], timeoutMs = 180000 }) {
  const key = String(env.IMAGE_API_KEY || '').trim();
  if (!key) throw new Error('未配置 IMAGE_API_KEY');
  const base = String(env.IMAGE_API_BASE || 'https://grsaiapi.com').replace(/\/+$/, '');
  const body = {
    model,
    prompt,
    images,
    aspectRatio,
    quality,
    replyType: 'json',
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch(`${base}/v1/api/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? `图片生成超时 ${timeoutMs}ms` : `图片接口网络错误: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 240)}`);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('图片接口返回不是 JSON');
  }
  if (data.status && data.status !== 'succeeded') {
    throw new Error(`生成失败 status=${data.status}${data.error ? ` ${String(data.error).slice(0, 160)}` : ''}`);
  }
  const url = data.results?.[0]?.url || data.data?.[0]?.url || '';
  if (!url) throw new Error('图片接口没有返回图片地址');
  return { url, id: data.id || '', credits: data.usage?.credits };
}
