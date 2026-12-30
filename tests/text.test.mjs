import test from 'node:test';
import assert from 'node:assert/strict';
import {
  stripMention,
  cleanReply,
  splitReply,
  stripMarkdown,
  isJunk,
  isValidEmail,
  sanitizeLog,
  todayKey,
  sanitizeHtml,
  extractMsgIdx,
  formatNowCST,
  isGenericChatter,
  isAllowedImageHost,
  isLearnedStyleCandidate,
  isLearnableMemory,
} from '../src/lib/text.mjs';

test('stripMention 去掉 @ 标签', () => {
  assert.equal(stripMention(' <@!12345> 你好  <@abc> 在吗 '), '你好 在吗');
});

test('cleanReply 去掉外层引号但保留 markdown', () => {
  assert.equal(cleanReply('“**你好**”'), '**你好**');
  assert.equal(cleanReply('```js\n1\n```'), '```js\n1\n```');
});

test('splitReply 按长度切分且不丢内容', () => {
  const s = '第一句话。第二句话！第三句话？' + '啊'.repeat(30);
  const parts = splitReply(s, 20);
  assert.ok(parts.length > 1);
  assert.equal(parts.join(''), s);
  for (const p of parts) assert.ok(p.length <= 20 || p.length <= 21);
});

test('stripMarkdown 去掉标记用于语音/纯文本', () => {
  assert.equal(stripMarkdown('**加粗** `代码`\n# 标题\n- 列表'), '加粗 代码\n标题\n· 列表');
});

test('isJunk 过滤广告/刷屏/纯符号', () => {
  assert.equal(isJunk('加群领福利 扫码进群'), true);
  assert.equal(isJunk('哈哈哈哈哈哈哈哈'), true);
  assert.equal(isJunk('？？？？'), true);
  assert.equal(isJunk('https://example.com/a'), true);
  assert.equal(isJunk('今天吃什么'), false);
  assert.equal(isJunk('你是笨蛋吗'), false);
});

test('isValidEmail', () => {
  assert.equal(isValidEmail('test@example.com'), true);
  assert.equal(isValidEmail('a@b'), false);
  assert.equal(isValidEmail('bad\n@qq.com'), false);
});

test('sanitizeLog 脱敏 token/长串', () => {
  const s = sanitizeLog('Authorization: Bearer abcdef123456 token=supersecret 1234567890');
  assert.ok(!s.includes('abcdef123456'));
  assert.ok(!s.includes('supersecret'));
});

test('todayKey 东八区', () => {
  assert.equal(todayKey(Date.UTC(2026, 11, 20, 16, 30)), '20261221');
});

test('sanitizeHtml 去掉脚本/事件/js 协议', () => {
  const out = sanitizeHtml('<div onclick="x()"><script>alert(1)</script><a href="javascript:bad">hi</a></div>');
  assert.ok(!/script/i.test(out));
  assert.ok(!/onclick/i.test(out));
  assert.ok(!/javascript:/i.test(out));
  assert.ok(out.includes('hi'));
});

test('extractMsgIdx 从 message_scene.ext 取 REFIDX', () => {
  assert.equal(extractMsgIdx({ ext: ['msg_idx=REFIDX_abc+/==', 'auth_token=x'] }), 'REFIDX_abc+/==');
  assert.equal(extractMsgIdx({ ext: ['ref_msg_idx=REFIDX_other'] }), '');
  assert.equal(extractMsgIdx(null), '');
});

test('formatNowCST 东八区日期与星期', () => {
  const f = formatNowCST(Date.UTC(2026, 11, 20, 15, 30)); // 东八区 23:30
  assert.equal(f.date, '2026-12-20');
  assert.equal(f.time, '23:30');
  assert.equal(f.weekday, '星期日');
  assert.equal(f.period, '深夜');
});

test('isGenericChatter 过滤泛泛问候', () => {
  assert.equal(isGenericChatter('你好'), true);
  assert.equal(isGenericChatter('哈哈哈！'), true);
  assert.equal(isGenericChatter('在吗？'), true);
  assert.equal(isGenericChatter('发个语音'), true);
  assert.equal(isGenericChatter('离谱 这都能抽到'), false);
});

test('isAllowedImageHost 域名白名单', () => {
  assert.equal(isAllowedImageHost('https://gchat.qpic.cn/gchatpic_new/x'), true);
  assert.equal(isAllowedImageHost('https://i0.hdslb.com/bfs/a.jpg'), true);
  assert.equal(isAllowedImageHost('https://evil.example.com/a.png'), false);
  assert.equal(isAllowedImageHost('http://127.0.0.1/a.png'), false);
  assert.equal(isAllowedImageHost('https://evil.example.com/a.png', 'example.com'), true);
});


test('学习过滤：只留真实可复用的口头习惯', () => {
  assert.equal(isLearnedStyleCandidate('哈？'), true);
  assert.equal(isLearnedStyleCandidate('别呀'), true);
  assert.equal(isLearnedStyleCandidate('难绷这机器人'), true);
  assert.equal(isLearnedStyleCandidate('画个白毛萝莉'), false);
  assert.equal(isLearnedStyleCandidate('生图工具给图中的猫娘换一个圣诞帽子'), false);
  assert.equal(isLearnedStyleCandidate('你用工具了吗？'), false);
  assert.equal(isLearnedStyleCandidate('我是中国大陆人'), false);
  assert.equal(isLearnedStyleCandidate('模仿一下Claude'), false);
  assert.equal(isLearnedStyleCandidate('生成一个Roblox跨年路线图 允许联网搜索查询资料'), false);
});

test('记忆过滤：排除一次性命令和测试', () => {
  assert.equal(isLearnableMemory('Evernity喜欢雨夜和白猫'), true);
  assert.equal(isLearnableMemory('用户让薇丝珀生成Roblox跨年路线图'), false);
  assert.equal(isLearnableMemory('Evernity让薇丝珀画一个白毛猫娘'), false);
  assert.equal(isLearnableMemory('用户让薇丝珀画一个白毛萝莉'), false);
  assert.equal(isLearnableMemory('测试生图工具'), false);
});
