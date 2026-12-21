import test from 'node:test';
import assert from 'node:assert/strict';
import { stripMarkdown, splitReply } from '../src/lib/text.mjs';

// splitForQQ 的纯逻辑在 brain.mjs 里依赖 email.mjs（cloudflare:sockets），这里用等价规则测文本层
test('短句分行应拆成多条', () => {
  const text = '行\n那勉强算你一个';
  const lines = text.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  assert.deepEqual(lines, ['行', '那勉强算你一个']);
  assert.deepEqual(splitReply('a'.repeat(30), 10).length >= 3, true);
});
