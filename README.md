# Nocturne

**薇丝珀（Vesper）** —— QQ 官方机器人，像真实群友一样聊天。
Cloudflare Worker + D1，QQ 回调 Webhook 常驻；Gemini 官方 function calling 驱动工具。

- Webhook 地址：`https://nocturne.example.com/webhook`（示例域名，部署时换成自己的）
- 主聊：`gemini-4-helium`（`thinkingLevel: low`），失败自动回落 `gemini-3.5-flash-lite`
- 轻任务（分类 / 学习 / 情绪）：`gemini-3.5-flash-lite`，经自建中转 `gemini.example.com`
- 语音：Fish Audio，经反代 `https://fish.example.com` 调用（示例域名；key 存 Worker secret）
- 邮件：可配置 QQ 邮箱，SMTP 587 + STARTTLS（`cloudflare:sockets`）

## 文档

- [部署指南](docs/deploy.md) — 从零部署 Cloudflare Worker + D1、QQ 开放平台配置、变量说明、同步指令面板、排查表
- [使用文档](docs/usage.md) — 她会用哪些工具、斜杠指令、人设情绪、记忆上下文、限流、模型路由与隐私

## 功能

- **群聊 + 私聊**：群里响应 @ 她的消息；非 @ 消息按 `GROUP_CHIME_RATE`（默认 0.2，0–7 点减半，只接长度 ≥4 的非垃圾文本，每群 5 分钟最多 3 次）偶尔插一句；私聊所有人开放
- **成员画像**：每次发言更新 `profiles`（昵称/发言数/最近出现），学习任务补充一句画像摘要，注入提示词供 @ 和称呼参考
- **失败通知**：回复/任务连续失败时给 `OWNER_OPENIDS` 发一条提醒
- **人设与情绪**：活泼、不老实、带一点高冷，普通群友定位；心情状态机（平静/开心/难过/委屈/生气…），情绪会影响语气，也会影响发语音
- **语气自主学习**：后台轻模型从对话里提取口头禅、句式、语气词、梗、黑话、称呼，分群/分人入库；必须命中真人原句，过滤广告/刷屏/泛泛问候；同时提取长期记忆、成员画像和滚动对话摘要（`summaries`）；学习任务自动合并、记忆按相关性注入（最多 50 条淘汰）
- **上下文**：默认最近 60 条（`CONTEXT_LIMIT`）+ 滚动摘要 + 最近 2 天小记 + 相关记忆 + 成员画像
- **她的小记**：cron 每天 8–23 点首次运行时用 lite 写一两句当天随想存 `diary`，自动注入上下文
- **看懂图片**：消息附图转 inline_data 交给 Gemini 多模态
- **Markdown**：群聊优先 `msg_type=2` markdown 发送，失败自动回退纯文本（`ENABLE_MARKDOWN=0` 可全局关闭）
- **官方 function calling 工具**（`tools/functionDeclarations`，不用自定义文本指令）：
  - `web_search{query,count?}`：联网搜索，DeepSeek Search 为主（¥5/1000 次成功请求，实测 ~0.5s），失败/无结果回落维基百科
  - `web_fetch{url}`：抓取网页正文（SSRF 校验、手动跟随重定向、去脚本，最多约 3200 字）
  - `send_voice{text}`：Fish Audio 合成语音 → QQ 富媒体发送；被要求时 80% 概率开放，情绪强烈时开放
  - `send_email{to,subject,body,html?}`：模型决定收件人；可传内联 CSS 的 HTML 正文美化邮件（自动剥 script/iframe/事件属性，纯文本 body 兜底）；兜底校验地址格式、不给自己发、拦截疑似广告、每日上限 10 封、同地址 10 分钟 1 封
  - `mention_user{openid}`：群里 @ 成员（openid 必须在认识的成员列表里）
  - `read_logs{limit}`：读取自己最近的脱敏运行日志
  - `save_memory{content}` / `forget_memory{keyword}` / `recall_memory{query}`：主动记忆、忘掉、翻记忆
  - `who_is{query}`：查成员画像；`read_diary{days?}`：看自己最近的小记
  - `get_weather{city}`：Open-Meteo 天气（当前 + 3 天）；`get_hotlist{source}`：微博/百度/B站热榜
  - `send_image{url}`：发图片（域名白名单 `isAllowedImageHost`，可用 `IMAGE_ALLOW_HOSTS` 追加）
- **指令**：`/help`、`/clear`（原 /reset，群里限管理员）、`/ping`、`/whoami`、`/stats`、`/logs`（后两个管理员）；斜杠指令不进聊天上下文；已同步到 QQ 指令面板（群/单聊，`scripts/sync-panels.mjs`）
- **限流**：每人 30 秒 6 条、每会话 1 分钟 20 条；搜索 10 次/分钟、语音 3 条/分钟、群插话 3 次/5 分钟；超出静默跳过（记 `rate-limited` 日志）
- **回复方式**：群聊随机 直接回 / 引用回（`message_reference` + REFIDX）/ @回（`<qqbot-at-user>`，Markdown）；私聊随机 直接 / 引用
- **语音**：Fish Audio 输出 mp3 → QQ 富媒体 JSON 上传（`file_type:3` + `file_name` + `file_data` base64）→ `msg_type:7` 发送

## 架构

```
QQ 开放平台 ──webhook(Ed25519)──> nocturne Worker
                                     ├─ D1 nocturne（消息/记忆/风格/心情/任务/日志/邮件账本）
                                     ├─ waitUntil 立即处理 reply 任务
                                     ├─ cron 每分钟：补跑积压任务 + 清理旧数据
                                     ├─ gemini.example.com（helio / lite）
                                     ├─ fish.example.com → api.fish.audio（key 在 fish-proxy secret）
                                     └─ smtp.qq.com:587 STARTTLS
```

## 目录

```
nocturne/
├── README.md
├── wrangler.toml / wrangler-fish.toml   # 配置参考（实际部署走 scripts/deploy.mjs）
├── schema.sql                           # D1 表结构
├── package.json / .env.example / .gitignore
├── src/
│   ├── index.mjs                        # Worker 入口：webhook / health / debug / cron
│   ├── fish-proxy.mjs                   # fish.example.com 反代
│   └── lib/
│       ├── brain.mjs                    # 分类、function calling 循环、学习、情绪、队列
│       ├── gemini.mjs                   # 中转调用 + 多模态 + JSON 解析
│       ├── persona.mjs                  # 人设、提示词、工具声明
│       ├── qq.mjs                       # token / REST / 富媒体 / 验签
│       ├── store.mjs                    # D1 访问
│       ├── email.mjs                    # SMTP over cloudflare:sockets
│       ├── tts.mjs                      # Fish Audio + QQ 语音上传
│       ├── directives.mjs               # @ 渲染
│       └── text.mjs                     # 文本清洗 / 垃圾判定 / 脱敏
├── scripts/
│   ├── build.mjs                        # 零依赖 ESM 打包成单文件 Worker
│   └── deploy.mjs                       # 走 Cloudflare MCP 部署 / 更新 secret
├── tests/                               # node --test
├── dist/                                # 构建产物（git 忽略）
└── docs/requirements.md
```

## 配置（Worker secret / vars）

在 `.env` 里填值后跑 `node scripts/deploy.mjs secrets` 更新：

| 变量 | 说明 |
| --- | --- |
| `QQ_APPID` / `QQ_SECRET` | 新官方机器人凭据；`QQ_SEED` 可选（后台另有机器人密钥时用于验签） |
| `RELAY_TOKEN` | gemini 中转自用 token |
| `FISH_PROXY_TOKEN` | nocturne → fish-proxy 的内部 token（已生成） |
| `FISH_KEY` | Fish Audio API key（只进 fish-proxy） |
| `FISH_VOICE_ID` | Fish Audio 音色 reference_id |
| `DEEPSEEK_API_KEY` | DeepSeek Search API key |
| `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM_NAME` | 发件邮箱与 SMTP 授权码 |
| `OWNER_OPENIDS` | 管理员 openid（逗号分隔）；可先给机器人发 `/whoami` 查自己的 |
| `MAIN_MODEL` / `LIGHT_MODEL` / `MAIN_THINKING_LEVEL` | 默认 helium / lite / low |
| `MAIL_DAILY_LIMIT` | 每日邮件上限，默认 10 |

## 部署

```bash
npm run check
npm test
node scripts/deploy.mjs build
node scripts/deploy.mjs all       # fish-proxy + nocturne（含域名、cron）
node scripts/deploy.mjs nocturne  # 只更新主 Worker（先 build）
```

部署脚本需要环境变量 `CF_ACCOUNT_ID`、`CF_ZONE_ID`、`CF_D1_ID`、`CF_MCP_TOKEN`（Cloudflare MCP OAuth token），以及可选的 `BOT_HOST`、`FISH_HOST`。

QQ 开放平台后台：
1. 新建机器人，拿 AppID / AppSecret（若另有「机器人密钥」hex，填 `QQ_SEED`）
2. 回调地址填 `https://nocturne.example.com/webhook`
3. 订阅事件：`GROUP_AT_MESSAGE_CREATE`、`C2C_MESSAGE_CREATE`

## 运维

- 健康检查：`GET /health`
- 邮件连通测试：`POST /debug/mail`，header `x-internal-token: <RELAY_TOKEN>`，body `{to,subject,body,html?}`
- 搜索/抓取/延迟自检：`GET /debug/search?q=...`、`GET /debug/fetch?url=...`、`GET /debug/timing`（同 header）
- 日志与聊天记录都在 D1，可在 SQL 里查 `logs`、`jobs`、`messages`

## 尚未验证 / 已知限制

- 官方机器人在群里只能看到 @ 她的消息，戳一戳官方 API 不支持
- QQ 语音文件格式与上传字段（`msg_type=7` + `file_info`）待真实凭据到位后实测
- 群里 @ 人的标签语法暂按 `<@openid>` 发送，待实测
- 群聊 markdown 接口返回失败会自动回退纯文本

## License

MIT © 2026 YuNekoMax
