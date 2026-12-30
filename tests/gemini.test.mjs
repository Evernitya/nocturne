import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonLoose, isLiteModel } from '../src/lib/gemini.mjs';
import { renderMentionTag } from '../src/lib/directives.mjs';
import { buildSystemPrompt, TOOL_DECLS } from '../src/lib/persona.mjs';

test('parseJsonLoose 解析围栏和普通 JSON', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('前缀 {"scene":"闲聊"} 后缀'), { scene: '闲聊' });
  assert.equal(parseJsonLoose('没有 json'), null);
});

test('isLiteModel', () => {
  assert.equal(isLiteModel('gemini-3.5-flash-lite'), true);
  assert.equal(isLiteModel('gemini-4-helium'), false);
});

test('renderMentionTag', () => {
  assert.equal(renderMentionTag('ABC'), '<qqbot-at-user id="ABC" />');
});

test('TOOL_DECLS 含全部官方工具', () => {
  assert.deepEqual(Object.keys(TOOL_DECLS).sort(), ['forget_memory','generate_image','get_hotlist','get_weather','mention_user','read_diary','read_logs','recall_memory','save_memory','send_email','send_image','send_voice','web_fetch','web_search','who_is']);
  assert.equal(TOOL_DECLS.send_email.parameters.type, 'OBJECT');
});

test('buildSystemPrompt 注入人设/情绪/风格/记忆/工具说明', () => {
  const s = buildSystemPrompt({
    isGroup: true,
    scene: '被骂',
    mood: { emotion: '委屈', intensity: 0.7, energy: 0.4, note: '刚被凶了' },
    styles: [{ category: '口头禅', content: '离谱' }],
    memories: [{ content: '对方喜欢猫' }],
    members: [{ openid: 'u1', name: '小明' }],
    requestVoice: true,
  });
  assert.ok(s.includes('薇丝珀'));
  assert.ok(s.includes('委屈'));
  assert.ok(s.includes('离谱'));
  assert.ok(s.includes('对方喜欢猫'));
  assert.ok(s.includes('send_voice'));
  assert.ok(s.includes('u1'));
  assert.ok(!s.includes('封禁'));
});

test('buildSystemPrompt 注入 Claude 封号彩蛋', () => {
  const s = buildSystemPrompt({ isGroup: true, scene: '闲聊', easterEgg: 'claude-ban' });
  assert.ok(s.includes('封禁'));
  assert.ok(s.includes('Claude'));
});
