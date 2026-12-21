// 把指令同步到 QQ 开放平台指令面板（group + c2c）：node scripts/sync-panels.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPanelItems, weightLen } from '../src/lib/commands.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = {};
for (const raw of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const i = line.indexOf('=');
  if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}

const APPID = env.QQ_APPID;
const SECRET = env.QQ_SECRET;
const API = 'https://api.bot.qq.com';

const items = buildPanelItems();
if (items.length > 20) throw new Error(`面板元素超过 20（当前 ${items.length}）`);
for (const it of items) {
  if (weightLen(it.name) > 14) throw new Error(`name 太长: ${it.name} (${weightLen(it.name)})`);
  if (weightLen(it.desc) > 30) throw new Error(`desc 太长: ${it.desc} (${weightLen(it.desc)})`);
}

const tokRes = await fetch('https://bots.qq.com/app/getAppAccessToken', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ appId: APPID, clientSecret: SECRET }),
});
const tok = (await tokRes.json()).access_token;
if (!tok) throw new Error('拿不到 QQ access_token');

async function api(method, p, body) {
  const r = await fetch(`${API}${p}`, {
    method,
    headers: {
      Authorization: `QQBot ${tok}`,
      'X-Bot-Appid': APPID,
      'X-Union-Appid': APPID,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${text.slice(0, 300)}`);
  return data;
}

function pickPanels(j) {
  if (!j) return [];
  for (const k of ['records', 'data', 'panels', 'items', 'list']) if (Array.isArray(j[k])) return j[k];
  return Array.isArray(j) ? j : [];
}

for (const scope of ['group', 'c2c']) {
  const list = await api('GET', `/v2/panels?scope=${scope}`);
  const panels = pickPanels(list);
  const existing = panels[0];
  if (existing) {
    const id = existing.panel_id || existing.id;
    const res = await api('PUT', `/v2/panels/${id}`, {
      target_type: 'all',
      panel: { items, remark: 'Nocturne 指令面板' },
    });
    console.log(scope, 'updated', id, JSON.stringify(res));
    for (const extra of panels.slice(1)) {
      const eid = extra.panel_id || extra.id;
      await api('DELETE', `/v2/panels/${eid}`).catch((e) => console.log(scope, 'delete-fail', eid, e.message));
      console.log(scope, 'deleted-extra', eid);
    }
  } else {
    const res = await api('POST', '/v2/panels', {
      scope,
      target_type: 'all',
      panel: { items, remark: 'Nocturne 指令面板' },
    });
    console.log(scope, 'created', JSON.stringify(res));
  }
}
