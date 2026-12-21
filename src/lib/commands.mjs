// 指令元数据：/help、指令面板共用

export const COMMANDS = [
  { cmd: '/help', name: '/help', desc: '看指令说明', panel: true },
  { cmd: '/clear', name: '/clear', desc: '清空当前对话和记忆', panel: true },
  { cmd: '/compact', name: '/compact', desc: '压缩当前上下文成摘要（管理）', panel: true },
  { cmd: '/summary', name: '/summary', desc: '看当前滚动摘要（管理）', panel: true },
  { cmd: '/context', name: '/context', desc: '看上下文/记忆/画像概况（管理）', panel: true },
  { cmd: '/clearmood', name: '/clearmood', desc: '把当前心情重置平静（管理）', panel: true },
  { cmd: '/ping', name: '/ping', desc: '看她还在不在', panel: true },
  { cmd: '/whoami', name: '/whoami', desc: '查看自己的 openid', panel: true },
  { cmd: '/stats', name: '/stats', desc: '今日统计（管理）', panel: true },
  { cmd: '/logs', name: '/logs', desc: '最近运行日志（管理）', panel: true },
];

/** QQ 指令面板按权重算长度：中文 2，ASCII 1 */
export function weightLen(str) {
  let n = 0;
  for (const ch of String(str || '')) n += ch.codePointAt(0) <= 0x7f ? 1 : 2;
  return n;
}

export function buildPanelItems() {
  return COMMANDS.filter((c) => c.panel).map((c) => ({
    type: 'command',
    name: c.name,
    desc: c.desc,
  }));
}
