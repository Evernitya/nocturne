import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFast, shouldUseHeavy, shouldChime } from '../src/lib/heuristics.mjs';

test('classifyFast 场景识别', () => {
  assert.equal(classifyFast({ text: '你好' }).scene, '闲聊');
  assert.equal(classifyFast({ text: '你是不是傻逼' }).scene, '被骂');
  assert.equal(classifyFast({ text: '你好可爱' }).scene, '被夸');
  assert.equal(classifyFast({ text: '我今天好难过想哭' }).scene, '难过');
  assert.equal(classifyFast({ text: '帮我写个爬虫' }).scene, '求助');
  assert.equal(classifyFast({ text: '发条语音给我' }).scene, '要语音');
  assert.equal(classifyFast({ text: '给 a@b.com 发邮件' }).scene, '要邮件');
  assert.equal(classifyFast({ text: '[图片]', hasImage: true }).scene, '发图');
  assert.equal(classifyFast({ text: '帮我画一张雨夜里的猫' }).scene, '要画图');
  assert.equal(classifyFast({ text: '给雨中的猫娘换个圣诞帽吧' }).scene, '要画图');
  assert.equal(classifyFast({ text: '你会画图吗' }).scene, '闲聊');
});

test('shouldUseHeavy 路由', () => {
  assert.equal(shouldUseHeavy({ text: '你好', scene: '闲聊' }), false);
  assert.equal(shouldUseHeavy({ text: '帮我写个爬虫', scene: '求助' }), true);
  assert.equal(shouldUseHeavy({ text: '你好', scene: '闲聊', hasImage: true }), true);
  assert.equal(shouldUseHeavy({ text: '帮我', scene: '求助', mode: 'lite' }), false);
  assert.equal(shouldUseHeavy({ text: '你好', scene: '闲聊', mode: 'heavy' }), true);
});

test('shouldChime 按概率决定', () => {
  assert.equal(shouldChime(0.2, 0.1), true);
  assert.equal(shouldChime(0.2, 0.5), false);
  assert.equal(shouldChime(0, 0), false);
  assert.equal(shouldChime(1, 0.99), true);
});

import { weatherCodeText, normalizeHotSource } from '../src/lib/external.mjs';
test('weather/external 纯函数', () => {
  assert.equal(weatherCodeText(0), '晴');
  assert.equal(weatherCodeText(95), '雷阵雨');
  assert.equal(normalizeHotSource('微博'), 'weibo');
  assert.equal(normalizeHotSource('b站'), 'bilibili');
  assert.equal(normalizeHotSource('abc'), '');
});
