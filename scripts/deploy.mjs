// 通过 Cloudflare MCP（OAuth）部署 Worker：node scripts/deploy.mjs [all|nocturne|fish|secrets]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '';
const ZONE_ID = process.env.CF_ZONE_ID || '';
const D1_ID = process.env.CF_D1_ID || '';
const BOT_HOST = process.env.BOT_HOST || 'nocturne.example.com';
const FISH_HOST = process.env.FISH_HOST || 'fish.example.com';
if (!ACCOUNT_ID || !ZONE_ID || !D1_ID) throw new Error('请设置 CF_ACCOUNT_ID / CF_ZONE_ID / CF_D1_ID');

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const env = { ...loadEnv(path.join(ROOT, '.env')), ...process.env };

function mcpToken() {
  if (!process.env.CF_MCP_TOKEN) throw new Error('请设置 CF_MCP_TOKEN（Cloudflare MCP OAuth token）');
  return process.env.CF_MCP_TOKEN;
}

async function mcpExecute(code) {
  const body = { jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: 'execute', arguments: { code } } };
  const r = await fetch('https://mcp.cloudflare.com/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${mcpToken()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': 'curl/8',
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`MCP ${r.status}: ${text.slice(0, 300)}`);
  const j = JSON.parse(text);
  if (j.error) throw new Error(`MCP error: ${JSON.stringify(j.error)}`);
  const content = j.result?.content?.[0]?.text || '';
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

function build() {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs'), 'src/index.mjs', 'dist/worker.mjs'], { stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs'), 'src/fish-proxy.mjs', 'dist/fish-proxy.mjs'], { stdio: 'inherit' });
}

async function deployFish() {
  const missing = ['FISH_PROXY_TOKEN', 'FISH_KEY'].filter((name) => !env[name]);
  if (missing.length) throw new Error(`部署 fish-proxy 缺少必需密钥：${missing.join(', ')}`);
  const code = fs.readFileSync(path.join(ROOT, 'dist/fish-proxy.mjs'), 'utf8');
  const metadata = {
    main_module: 'fish-proxy.mjs',
    compatibility_date: '2026-11-01',
    bindings: [
      { type: 'secret_text', name: 'PROXY_TOKEN', text: env.FISH_PROXY_TOKEN },
      { type: 'secret_text', name: 'FISH_KEY', text: env.FISH_KEY },
    ],
  };
  const script = `
async () => {
  const code = ${JSON.stringify(code)};
  const metadata = ${JSON.stringify(metadata)};
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('fish-proxy.mjs', new Blob([code], { type: 'application/javascript+module' }), 'fish-proxy.mjs');
  const up = await cloudflare.request({ method: 'PUT', path: '/accounts/${ACCOUNT_ID}/workers/scripts/fish-proxy', body: form });
  const dom = await cloudflare.request({
    method: 'PUT',
    path: '/accounts/${ACCOUNT_ID}/workers/domains',
    body: { hostname: '${FISH_HOST}', service: 'fish-proxy', zone_id: '${ZONE_ID}', environment: 'production' },
  }).catch((e) => ({ error: e.message }));
  return { uploaded: up.success, domain: dom.error || dom.result?.hostname };
}`;
  return mcpExecute(script);
}

async function deployNocturne() {
  const missing = ['RELAY_TOKEN', 'QQ_APPID', 'QQ_SECRET'].filter((name) => !env[name]);
  if (missing.length) throw new Error(`部署 nocturne 缺少必需密钥：${missing.join(', ')}`);
  const code = fs.readFileSync(path.join(ROOT, 'dist/worker.mjs'), 'utf8');
  const vars = {
    RELAY_URL: env.RELAY_URL || 'https://gemini.example.com',
    MAIN_MODEL: env.MAIN_MODEL || 'gemini-4-helium',
    LIGHT_MODEL: env.LIGHT_MODEL || 'gemini-3.5-flash-lite',
    MAIN_THINKING_LEVEL: env.MAIN_THINKING_LEVEL || 'low',
    BOT_NAME: env.BOT_NAME || '薇丝珀',
    FISH_PROXY_URL: env.FISH_PROXY_URL || 'https://fish.example.com',
    SMTP_USER: env.SMTP_USER || '',
    SMTP_FROM_NAME: env.SMTP_FROM_NAME || '薇丝珀',
    MAIL_DAILY_LIMIT: env.MAIL_DAILY_LIMIT || '10',
    ENABLE_MARKDOWN: env.ENABLE_MARKDOWN || '1',
    MODEL_MODE: env.MODEL_MODE || 'auto',
    MAIN_TIMEOUT_MS: env.MAIN_TIMEOUT_MS || '7000',
    LIGHT_TIMEOUT_MS: env.LIGHT_TIMEOUT_MS || '9000',
    GROUP_CHIME_RATE: env.GROUP_CHIME_RATE || '0.1',
    CONTEXT_LIMIT: env.CONTEXT_LIMIT || '60',
    MEMORY_LIMIT: env.MEMORY_LIMIT || '12',
    IMAGE_ALLOW_HOSTS: env.IMAGE_ALLOW_HOSTS || '',
    IMAGE_API_BASE: env.IMAGE_API_BASE || 'https://grsaiapi.com',
  };
  const secrets = {
    QQ_APPID: env.QQ_APPID,
    QQ_SECRET: env.QQ_SECRET,
    RELAY_TOKEN: env.RELAY_TOKEN,
    SMTP_PASS: env.SMTP_PASS || '',
    FISH_PROXY_TOKEN: env.FISH_PROXY_TOKEN || '',
    FISH_VOICE_ID: env.FISH_VOICE_ID || '',
    DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY || '',
    OWNER_OPENIDS: env.OWNER_OPENIDS || '',
    IMAGE_API_KEY: env.IMAGE_API_KEY || '',
  };
  const metadata = {
    main_module: 'worker.mjs',
    compatibility_date: '2026-11-01',
    bindings: [
      { type: 'd1', name: 'DB', id: D1_ID },
      ...Object.entries(vars).map(([name, text]) => ({ type: 'plain_text', name, text })),
      ...Object.entries(secrets).map(([name, text]) => ({ type: 'secret_text', name, text })),
    ],
  };
  const script = `
async () => {
  const code = ${JSON.stringify(code)};
  const metadata = ${JSON.stringify(metadata)};
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.mjs', new Blob([code], { type: 'application/javascript+module' }), 'worker.mjs');
  const up = await cloudflare.request({ method: 'PUT', path: '/accounts/${ACCOUNT_ID}/workers/scripts/nocturne', body: form });
  const dom = await cloudflare.request({
    method: 'PUT',
    path: '/accounts/${ACCOUNT_ID}/workers/domains',
    body: { hostname: '${BOT_HOST}', service: 'nocturne', zone_id: '${ZONE_ID}', environment: 'production' },
  }).catch((e) => ({ error: e.message }));
  const sch = await cloudflare.request({
    method: 'PUT',
    path: '/accounts/${ACCOUNT_ID}/workers/scripts/nocturne/schedules',
    body: [{ cron: '* * * * *' }],
  }).catch((e) => ({ error: e.message }));
  return { uploaded: up.success, domain: dom.error || dom.result?.hostname, schedules: sch.error || sch.result?.schedules };
}`;
  return mcpExecute(script);
}

async function updateSecrets() {
  const items = [
    ['nocturne', 'QQ_APPID', env.QQ_APPID],
    ['nocturne', 'QQ_SECRET', env.QQ_SECRET],
    ['nocturne', 'FISH_VOICE_ID', env.FISH_VOICE_ID],
    ['nocturne', 'OWNER_OPENIDS', env.OWNER_OPENIDS],
    ['nocturne', 'DEEPSEEK_API_KEY', env.DEEPSEEK_API_KEY],
    ['nocturne', 'IMAGE_API_KEY', env.IMAGE_API_KEY],
    ['fish-proxy', 'FISH_KEY', env.FISH_KEY],
  ];
  const out = [];
  for (const [scriptName, name, val] of items) {
    if (!val) continue;
    const r = await mcpExecute(`
async () => {
  const r = await cloudflare.request({
    method: 'PUT',
    path: '/accounts/${ACCOUNT_ID}/workers/scripts/${scriptName}/secrets',
    body: { name: ${JSON.stringify(name)}, text: ${JSON.stringify(val)}, type: 'secret_text' },
  });
  return { ok: r.success, name: ${JSON.stringify(name)}, script: ${JSON.stringify(scriptName)} };
}`);
    out.push(r);
  }
  return { updated: out };
}

const cmd = process.argv[2] || 'all';
const actions = {
  build: async () => (build(), { built: true }),
  fish: deployFish,
  nocturne: deployNocturne,
  secrets: updateSecrets,
  all: async () => {
    build();
    return { fish: await deployFish(), nocturne: await deployNocturne() };
  },
};
if (!actions[cmd]) {
  console.error('usage: node scripts/deploy.mjs [all|build|fish|nocturne|secrets]');
  process.exit(1);
}
const res = await actions[cmd]();
console.log(JSON.stringify(res, null, 2));
