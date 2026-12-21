// Fish Audio 语音合成（经 fish.example.com 反代）+ QQ 富媒体发送

import { uploadMedia, sendMedia } from './qq.mjs';

const encodeB64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
};

export async function synthVoice(env, text) {
  const base = (env.FISH_PROXY_URL || 'https://fish.example.com').replace(/\/+$/, '');
  const body = {
    text: String(text || '').slice(0, 600),
    format: env.FISH_FORMAT || 'mp3',
    latency: 'normal',
  };
  if (env.FISH_VOICE_ID) body.reference_id = env.FISH_VOICE_ID;
  else if (env.FISH_MODEL_HEADER) body.reference_id = env.FISH_MODEL_HEADER;
  const r = await fetch(`${base}/v1/tts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.FISH_PROXY_TOKEN || ''}`,
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`Fish TTS ${r.status}: ${t.slice(0, 200)}`);
  }
  const buf = await r.arrayBuffer();
  if (!buf.byteLength) throw new Error('Fish TTS 返回空音频');
  return { base64: encodeB64(buf), mime: `audio/${env.FISH_FORMAT || 'mp3'}`, bytes: buf.byteLength };
}

export async function sendVoice(env, kind, target, text, msgId) {
  const audio = await synthVoice(env, text);
  const uploaded = await uploadMedia(env, kind, target, {
    fileType: 3,
    base64: audio.base64,
    mime: audio.mime,
  });
  const fileInfo = uploaded?.file_info;
  if (!fileInfo) throw new Error(`上传语音失败: ${JSON.stringify(uploaded).slice(0, 200)}`);
  return sendMedia(env, kind, target, fileInfo, msgId);
}
