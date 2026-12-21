// 群聊 @ 渲染（工具调用后的展示层）

export function renderMentionTag(openid) {
  return `<qqbot-at-user id="${openid}" />`;
}
