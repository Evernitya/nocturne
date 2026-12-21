// 薇丝珀的小记：每天自动写一两句当天随想

import { generateText } from './gemini.mjs';
import * as store from './store.mjs';
import { todayKey, formatNowCST, truncStr } from './text.mjs';

const DIARY_SYSTEM = `你是薇丝珀，一个普通 QQ 群友。写一两句今天的小记（20~50 字），像真人在心里随口念叨的日常：天气、上课/上班、心情、想吐槽的小事。
要求：口语、短、自然，不要提 AI、不要列清单、不要写日期、不要堆感叹号或 emoji。`;

export async function ensureDailyDiary(env) {
  const now = Date.now();
  const hour = new Date(now + 8 * 3600_000).getUTCHours();
  if (hour < 8 || hour >= 23) return null; // 只在白天生成
  const day = todayKey(now);
  const existing = await store.getDiary(env, day);
  if (existing) return existing;
  try {
    const out = await generateText({
      env,
      model: env.LIGHT_MODEL || 'gemini-3.5-flash-lite',
      system: DIARY_SYSTEM,
      text: `今天是 ${formatNowCST(now).line}，写你今天的小记。`,
      maxOutputTokens: 120,
      temperature: 1.0,
      timeoutMs: 8000,
    });
    const content = truncStr(String(out.text || '').replace(/\s+/g, ' ').trim(), 200);
    if (!content) return null;
    await store.putDiary(env, day, content);
    await store.log(env, 'info', 'diary', content.slice(0, 60));
    return { day, content };
  } catch (e) {
    await store.log(env, 'warn', 'diary-fail', truncStr(e?.message || String(e), 120));
    return null;
  }
}
