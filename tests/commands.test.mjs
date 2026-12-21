import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, buildPanelItems, weightLen } from '../src/lib/commands.mjs';

test('指令元数据合法且不超过面板限制', () => {
  const items = buildPanelItems();
  assert.ok(items.length > 0 && items.length <= 20);
  for (const it of items) {
    assert.ok(weightLen(it.name) <= 14, `name 超长 ${it.name}`);
    assert.ok(weightLen(it.desc) <= 30, `desc 超长 ${it.desc}`);
    assert.equal(it.type, 'command');
  }
  assert.ok(COMMANDS.some((c) => c.cmd === '/clear'));
  assert.ok(COMMANDS.some((c) => c.cmd === '/compact'));
  assert.ok(!COMMANDS.some((c) => c.cmd === '/reset'));
});

test('weightLen 中文按 2 算', () => {
  assert.equal(weightLen('abc'), 3);
  assert.equal(weightLen('北京'), 4);
  assert.equal(weightLen('/clear'), 6);
});
