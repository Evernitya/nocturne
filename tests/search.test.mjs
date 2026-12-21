import test from 'node:test';
import assert from 'node:assert/strict';
import { extractReadable, isSafeUrl } from '../src/lib/search.mjs';

test('extractReadable 取标题和正文、去脚本', () => {
  const r = extractReadable('<html><head><title>标题</title><style>x{}</style></head><body><script>alert(1)</script><article><p>正文 &amp; 内容</p></article></body></html>');
  assert.equal(r.title, '标题');
  assert.equal(r.text, '正文 & 内容');
});

test('isSafeUrl 拦内网/危险协议', () => {
  assert.equal(isSafeUrl('https://example.com/a'), true);
  assert.equal(isSafeUrl('http://127.0.0.1/x'), false);
  assert.equal(isSafeUrl('http://169.254.169.254/latest'), false);
  assert.equal(isSafeUrl('http://192.168.1.1/'), false);
  assert.equal(isSafeUrl('file:///etc/passwd'), false);
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
});
