import test from 'node:test';
import assert from 'node:assert/strict';
import { readWebhookBody, MAX_WEBHOOK_BODY_BYTES as LIMIT } from '../src/lib/body.mjs';

test('readWebhookBody 正常读取文本', async () => {
  const req = new Request('https://nocturne.example.com/webhook', { method: 'POST', body: '{"op":0}' });
  assert.equal(await readWebhookBody(req), '{"op":0}');
});

test('readWebhookBody 空请求体返回空串', async () => {
  const req = new Request('https://nocturne.example.com/webhook', { method: 'POST' });
  assert.equal(await readWebhookBody(req), '');
});

test('readWebhookBody 声明超长 Content-Length 直接拒绝', async () => {
  const req = { headers: new Headers({ 'content-length': String(LIMIT + 1) }), body: null };
  assert.equal(await readWebhookBody(req), null);
});

test('readWebhookBody 流式读取超限时拒绝', async () => {
  const chunk = new Uint8Array(64 * 1024).fill(97);
  let sent = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (sent > LIMIT) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const req = new Request('https://nocturne.example.com/webhook', { method: 'POST', body: stream, duplex: 'half' });
  assert.equal(await readWebhookBody(req), null);
});

test('readWebhookBody 恰好达到上限仍可读取', async () => {
  const body = 'a'.repeat(LIMIT);
  const req = new Request('https://nocturne.example.com/webhook', { method: 'POST', body });
  assert.equal((await readWebhookBody(req)).length, LIMIT);
});
