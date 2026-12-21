# Nocturne · 需求与实现对照

项目：**Nocturne（夜曲）**
机器人：**薇丝珀（Vesper）**
运行：Cloudflare Worker + D1，QQ 官方机器人 Webhook，24 小时在线
主模型：`gemini-4-helium`（`thinkingLevel: low`，失败回落 lite）
轻模型：`gemini-3.5-flash-lite`

## 功能对照

| 需求 | 落点 |
| --- | --- |
| 像真实群友 | 普通群友定位；活泼、不老实、有一点高冷；短句口语、不用客服腔 |
| 语气自主学习分类 | 后台 learn 任务用轻模型提取口头禅/句式/语气词/梗/黑话/称呼，分群/分人入库；场景分类器先判场景再决定策略 |
| 清洗垃圾信息 | 学习素材过 `isJunk`；分析提示词要求把垃圾丢进 `junk`；必须命中真人原句 |
| 看懂图片 | 附件图片下载转 `inline_data` 交 Gemini 多模态 |
| 发语音 | 功能调用 `send_voice` → Fish Audio（经反代）→ QQ 富媒体 JSON 上传 → `msg_type:7` |
| 能骂人 | 人设允许真骂但不越界（不碰家人、不歧视、不违法、不刷屏） |
| 情绪 | 每会话心情状态机 + 场景即时调整 + 学习任务情绪融合 |
| @ 别人 | `mention_user`，openid 只取认识的群成员；必须走 Markdown `<qqbot-at-user>` |
| 发邮件 | `send_email`，发件人可配置，收件人由模型决定；支持 HTML 排版；地址校验、广告拦截、每日上限、同地址 10 分钟防重 |
| 看自己的日志 | `read_logs` 工具（脱敏） + 管理员 `/logs`（代码块） |
| 联网搜索 | `web_search`（DeepSeek Search 主 + 维基兜底，10 分钟缓存）与 `web_fetch`（SSRF 防护） |
| 工具调用 | 全部走 Gemini 官方 `tools/functionDeclarations` + `functionResponse` 多轮 |
| 群聊偶尔插话 | `GROUP_CHIME_RATE` 默认 0.2，0–7 点减半，每群 5 分钟最多 3 次 |
| 指令面板 | `/help` `/clear` `/compact` `/summary` `/context` `/clearmood` `/ping` `/whoami` `/stats` `/logs`，通过 `scripts/sync-panels.mjs` 同步 |
