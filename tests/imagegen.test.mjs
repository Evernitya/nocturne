import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeImageRequest,
  pickReferenceAttachments,
  generateImage,
} from '../src/lib/imagegen.mjs';

test('normalizeImageRequest 基础模型强制 1K 与 auto 精度', () => {
  assert.deepEqual(
    normalizeImageRequest({ model: 'gpt-image-2.6', aspect_ratio: '16:9', resolution: '4K', quality: 'max' }),
    { model: 'gpt-image-2.6', aspectRatio: '16:9', quality: 'auto', resolution: '1K' },
  );
  assert.equal(normalizeImageRequest({ model: 'gpt-image-2.5', aspect_ratio: '3:1' }).aspectRatio, '2:1');
  assert.equal(normalizeImageRequest({ model: 'gpt-image-2', aspect_ratio: '1:3' }).aspectRatio, '1:2');
});

test('normalizeImageRequest 高清模型按比例和档位换算像素', () => {
  assert.deepEqual(
    normalizeImageRequest({ model: 'gpt-image-2.6-flare', aspect_ratio: '16:9', resolution: '4K', quality: 'xhigh' }),
    { model: 'gpt-image-2.6-flare', aspectRatio: '3840x2160', quality: 'xhigh', resolution: '4K' },
  );
  assert.equal(
    normalizeImageRequest({ model: 'gpt-image-2.6-sunburst', aspect_ratio: '1:1', resolution: '2K', quality: 'max' }).aspectRatio,
    '2048x2048',
  );
  assert.equal(
    normalizeImageRequest({ model: 'gpt-image-2-vip', aspect_ratio: '1:3', resolution: '2K', quality: 'xhigh' }).aspectRatio,
    '1280x3840',
  );
  assert.equal(normalizeImageRequest({ model: 'gpt-image-2-vip', aspect_ratio: '1:3', resolution: '2K', quality: 'xhigh' }).quality, 'auto');
});

test('normalizeImageRequest auto 与非法值回落', () => {
  assert.equal(normalizeImageRequest({ model: 'gpt-image-2.6-flare', aspect_ratio: 'auto', resolution: '4K' }).aspectRatio, 'auto');
  assert.equal(normalizeImageRequest({ model: 'unknown', aspect_ratio: '???', quality: 'ultra' }).model, 'gpt-image-2.6');
  assert.equal(normalizeImageRequest({ model: 'unknown', aspect_ratio: '???', quality: 'ultra' }).aspectRatio, 'auto');
  assert.equal(normalizeImageRequest({ model: 'gpt-image-2.6-flare', aspect_ratio: '4:3' }).aspectRatio, '1152x864');
});

test('pickReferenceAttachments 只取图片附件并限制数量', () => {
  const list = [
    { content_type: 'image/png', url: 'https://a/1.png' },
    { content_type: 'audio/mpeg', url: 'https://a/2.mp3' },
    { mime: 'image/jpeg', url: 'https://a/3.jpg' },
    { content_type: 'image/webp' },
  ];
  assert.deepEqual(pickReferenceAttachments(list, 3), [
    { url: 'https://a/1.png', content_type: 'image/png' },
    { url: 'https://a/3.jpg', content_type: 'image/jpeg' },
  ]);
});

test('generateImage 构造请求并解析返回', async () => {
  const orig = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, opts) => {
    seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({ id: 'x', status: 'succeeded', results: [{ url: 'https://file/a.png' }], usage: { credits: 600 } }), { status: 200 });
  };
  try {
    const out = await generateImage(
      { IMAGE_API_KEY: 'k', IMAGE_API_BASE: 'https://img.example/' },
      { prompt: '猫', model: 'gpt-image-2.6', aspectRatio: '1:1', quality: 'auto', images: ['data:image/png;base64,AA=='] },
    );
    assert.equal(out.url, 'https://file/a.png');
    assert.equal(out.credits, 600);
    assert.equal(seen.url, 'https://img.example/v1/api/generate');
    assert.equal(seen.headers.Authorization, 'Bearer k');
    assert.equal(seen.body.replyType, 'json');
    assert.deepEqual(seen.body.images, ['data:image/png;base64,AA==']);
  } finally {
    globalThis.fetch = orig;
  }
});
