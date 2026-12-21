// SMTP over cloudflare:sockets（QQ 邮箱 465 TLS）

import { connect } from 'cloudflare:sockets';
import { isValidEmail, sanitizeHtml } from './text.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function makeStream(socket) {
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buf = '';

  async function readLine() {
    while (true) {
      const i = buf.indexOf('\n');
      if (i >= 0) {
        const line = buf.slice(0, i + 1);
        buf = buf.slice(i + 1);
        return line;
      }
      const { value, done } = await reader.read();
      if (done) {
        const rest = buf;
        buf = '';
        return rest || null;
      }
      buf += decoder.decode(value, { stream: true });
    }
  }

  async function readResponse() {
    const lines = [];
    while (true) {
      const line = await readLine();
      if (line === null) break;
      lines.push(line);
      if (/^\d{3} /.test(line)) break;
    }
    const last = String(lines[lines.length - 1] || '');
    return { code: Number(last.slice(0, 3)) || 0, text: lines.join('') };
  }

  async function write(str) {
    await writer.write(encoder.encode(str));
  }

  async function expect(codes, label) {
    const res = await readResponse();
    const list = Array.isArray(codes) ? codes : [codes];
    if (!list.includes(res.code)) {
      throw new Error(`${label} 失败: ${res.text.trim().slice(0, 160)}`);
    }
    return res;
  }

  function release() {
    try {
      reader.releaseLock();
    } catch {}
    try {
      writer.releaseLock();
    } catch {}
  }

  return { readResponse, write, expect, release, close: () => socket.close() };
}

function b64(str) {
  const bytes = encoder.encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function encodeWord(str) {
  return `=?UTF-8?B?${b64(str)}?=`;
}

function wrapB64(body) {
  const raw = b64(body);
  return raw.replace(/.{1,76}/g, '$&\r\n');
}

function checkHeader(v, name) {
  const s = String(v || '');
  if (/[\r\n]/.test(s)) throw new Error(`${name} 含非法换行`);
  return s;
}

export async function sendMail(env, { to, subject, body, html, fromName }) {
  const from = env.SMTP_USER || '';
  const pass = env.SMTP_PASS || '';
  if (!pass) throw new Error('SMTP_PASS 未配置');
  if (!from) throw new Error('SMTP_USER 未配置');
  if (!isValidEmail(to)) throw new Error(`收件地址不合法: ${to}`);
  const subj = checkHeader(subject || '来自薇丝珀的邮件', '主题').slice(0, 120);
  const text = String(body || '').slice(0, 8000);
  const htmlSafe = html ? sanitizeHtml(html) : '';
  if (!text.trim() && !htmlSafe) throw new Error('邮件正文为空');
  const name = checkHeader(fromName || env.SMTP_FROM_NAME || '薇丝珀', '发件人');
  const domain = from.split('@')[1] || 'qq.com';
  const msgId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@${domain}>`;

  const headers =
    `From: ${encodeWord(name)} <${from}>\r\n` +
    `To: <${to}>\r\n` +
    `Subject: ${encodeWord(subj)}\r\n` +
    `Date: ${new Date().toUTCString()}\r\n` +
    `Message-ID: ${msgId}\r\n` +
    `MIME-Version: 1.0\r\n`;
  let mail;
  if (htmlSafe) {
    const boundary = `=_nocturne_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const fallbackText = text.trim() || '此邮件包含 HTML 内容，请使用支持 HTML 的客户端查看。';
    mail =
      headers +
      `Content-Type: multipart/alternative; boundary="${boundary}"\r\n` +
      `\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: text/plain; charset=UTF-8\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `\r\n` +
      `${wrapB64(fallbackText)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: text/html; charset=UTF-8\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `\r\n` +
      `${wrapB64(htmlSafe)}\r\n` +
      `--${boundary}--\r\n.\r\n`;
  } else {
    mail =
      headers +
      `Content-Type: text/plain; charset=UTF-8\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `\r\n` +
      `${wrapB64(text)}\r\n.\r\n`;
  }

  // QQ 邮箱：587 明文起步，EHLO 后 STARTTLS 再登录
  let socket = connect({ hostname: 'smtp.qq.com', port: 587 }, { secureTransport: 'starttls' });
  let s = makeStream(socket);
  const guard = new Promise((_, reject) => setTimeout(() => reject(new Error('SMTP 超时')), 20000));
  const run = (async () => {
    await s.expect(220, '连接');
    await s.write(`EHLO nocturne.example.com\r\n`);
    await s.expect(250, 'EHLO');
    await s.write(`STARTTLS\r\n`);
    await s.expect(220, 'STARTTLS');
    s.release();
    socket = socket.startTls();
    s = makeStream(socket);
    await s.write(`EHLO nocturne.example.com\r\n`);
    await s.expect(250, 'EHLO-TLS');
    await s.write(`AUTH LOGIN\r\n`);
    await s.expect(334, 'AUTH');
    await s.write(`${b64(from)}\r\n`);
    await s.expect(334, 'AUTH 用户');
    await s.write(`${b64(pass)}\r\n`);
    await s.expect(235, 'AUTH 密码');
    await s.write(`MAIL FROM:<${from}>\r\n`);
    await s.expect(250, 'MAIL FROM');
    await s.write(`RCPT TO:<${to}>\r\n`);
    await s.expect([250, 251], 'RCPT TO');
    await s.write(`DATA\r\n`);
    await s.expect(354, 'DATA');
    await s.write(mail);
    await s.expect(250, '发送正文');
    await s.write(`QUIT\r\n`);
    try {
      await s.expect(221, 'QUIT');
    } catch {}
  })();
  try {
    await Promise.race([run, guard]);
  } finally {
    try {
      s.close();
    } catch {}
  }
  return { messageId: msgId };
}
