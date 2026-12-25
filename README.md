<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg">
    <img src="docs/assets/banner-light.svg" alt="Nocturne — 薇丝珀 Vesper" width="100%">
  </picture>
</p>

<p align="center">
  <strong>像真实群友一样说话的 QQ 官方机器人</strong><br>
  Cloudflare Workers + D1 · Gemini Function Calling · 零 npm 依赖
</p>

<p align="center">
  <a href="https://github.com/Evernitya/nocturne/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-E27D9E?style=flat-square&labelColor=453842" alt="license"></a>
  <a href="https://workers.cloudflare.com/"><img src="https://img.shields.io/badge/Cloudflare-Workers-EFB08C?style=flat-square&logo=cloudflare&logoColor=white&labelColor=453842" alt="Cloudflare Workers"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-24+-7FCB93?style=flat-square&logo=node.js&logoColor=white&labelColor=453842" alt="Node.js 24+"></a>
  <a href="https://q.qq.com/"><img src="https://img.shields.io/badge/QQ-官方机器人-A9C4EC?style=flat-square&labelColor=453842" alt="QQ Official Bot"></a>
  <a href="https://ai.google.dev/"><img src="https://img.shields.io/badge/Gemini-Function%20Calling-C7B0E0?style=flat-square&labelColor=453842" alt="Gemini"></a>
  <img src="https://img.shields.io/badge/dependencies-0-A18A98?style=flat-square&labelColor=453842" alt="zero dependencies">
</p>

<p align="center">
  <a href="docs/deploy.md"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/key-deploy-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/key-deploy-day.svg">
    <img src="docs/assets/readme/key-deploy-day.svg" alt="部署指南" height="46">
  </picture></a>
  <a href="docs/usage.md"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/key-usage-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/key-usage-day.svg">
    <img src="docs/assets/readme/key-usage-day.svg" alt="使用文档" height="46">
  </picture></a>
  <a href="LICENSE"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/key-license-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/key-license-day.svg">
    <img src="docs/assets/readme/key-license-day.svg" alt="MIT 协议" height="46">
  </picture></a>
</p>

---

**Nocturne（夜曲）** 是给 QQ 官方机器人 **薇丝珀（Vesper）** 写的聊天内核：会短句连发、有脾气和心情，能看表情包、发表情、发语音、画图改图、发邮件、查天气热榜、联网搜索，还会在群里认人、记人、偶尔插话。

整套东西跑在 Cloudflare Workers + D1 上，**不需要自建服务器**；所有工具调用都走 Gemini 官方 `functionDeclarations`，没有自造文本指令。

<p align="center">
  <img src="docs/assets/preview.svg" alt="Nocturne 聊天与处理流程示意" width="100%">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sec-intro-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sec-intro-day.svg">
    <img src="docs/assets/readme/sec-intro-day.svg" alt="特性" width="100%">
  </picture>
</p>

| | |
| --- | --- |
| 💬 **像人说话** | 短句、口语、默认不写句号；想多说就换行拆成多条单独发；禁止小说腔/客服腔/「作为 AI」 |
| 🎭 **自己的脾气** | 活泼、不老实、一点高冷；每会话心情状态机（平静/开心/难过/委屈/生气…），会影响语气和要不要发语音 |
| 📚 **会看场合** | 群里多人聊天会标清 `[名字]`，只回复「正在发消息的人」；并发消息不会接错人；回复方式随机直接 / 引用 / @ |
| 👀 **能读懂图** | 图片附件转 `inline_data` 交给多模态模型 |
| 🎨 **会画图** | `generate_image` 支持文生图与文+图改图；8 个 GPT Image 模型，比例 / 分辨率（1K/2K/4K）/ 精度（auto→max）档位由模型自选；参考图取当前消息图片；队列异步生成后自动发回 |
| 🗣️ **能发语音** | Fish Audio 合成 mp3 → QQ 富媒体 JSON 上传 → `msg_type:7` |
| ✉️ **能发邮件** | QQ 邮箱 SMTP 587 STARTTLS；支持 HTML 内联排版，自动剥 script/事件属性，地址校验、每日上限、防重 |
| 🧠 **会记人记事** | 滚动对话摘要、长期记忆（按相关性注入）、成员画像、每天一篇小记；后台轻模型从真人原句学习口头禅/句式/梗，自动过滤垃圾信息 |
| 🔧 **工具齐全** | 15 个官方 function calling 工具：搜索、网页抓取、天气、热榜、语音、邮件、发图、记忆、画像、小记、日志… |
| ⚡ **快且省** | 普通短聊走 `gemini-3.5-flash-lite`（~1s），复杂/情绪/长消息才升 `gemini-4-helium`；429/503 自动冷却并回落 |
| 🛡️ **有兜底** | Ed25519 验签、事件去重、任务队列 + 每分钟 cron 补跑、D1 原子 batch、限流、日志脱敏、SSRF 防护、图片域名白名单 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sec-tools-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sec-tools-day.svg">
    <img src="docs/assets/readme/sec-tools-day.svg" alt="工具一览" width="100%">
  </picture>
</p>

全部通过 Gemini 官方 Function Calling 调用，正常聊天描述需求即可，不是斜杠命令。

| 工具 | 作用 |
| --- | --- |
| `web_search` | DeepSeek Search 为主、维基百科兜底；10 分钟缓存 |
| `web_fetch` | 抓取网页正文（SSRF 校验、重定向检查、去脚本） |
| `get_weather` | Open-Meteo 天气，当前 + 未来 3 天，免 key |
| `get_hotlist` | 微博 / 百度 / B 站热榜 |
| `send_voice` | Fish Audio 语音；被要求时 80% 概率发，情绪强烈时也会发 |
| `send_email` | 收件人由模型决定，支持 HTML 美化；带地址校验/广告拦截/每日上限 |
| `send_image` | 发已有图片链接（域名白名单，可配置 `IMAGE_ALLOW_HOSTS`） |
| `generate_image` | 文字生图 / 带当前消息图片做文+图改图；模型、比例、分辨率、精度档位都在工具参数里由模型自己选；生成后自动发到聊天 |
| `mention_user` | 群里 @ 成员（`<qqbot-at-user>`，Markdown 必需） |
| `save_memory` / `forget_memory` / `recall_memory` | 主动记住、忘掉、翻旧记忆 |
| `who_is` | 查群成员画像 |
| `read_diary` | 看自己最近的小记 |
| `read_logs` | 查看自己脱敏后的运行日志 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sec-commands-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sec-commands-day.svg">
    <img src="docs/assets/readme/sec-commands-day.svg" alt="指令" width="100%">
  </picture>
</p>

输入 `/` 会弹出 QQ 指令面板（通过 `scripts/sync-panels.mjs` 同步到开放平台）：

| 指令 | 作用 | 权限 |
| --- | --- | --- |
| `/help` | 指令说明 | 所有人 |
| `/clear` | 清空当前会话消息和记忆 | 私聊任何人 · 群里管理员 |
| `/compact` | 把旧消息压缩成滚动摘要并删除旧消息 | 私聊任何人 · 群里管理员 |
| `/summary` | 查看当前滚动摘要 | 私聊任何人 · 群里管理员 |
| `/context` | 查看消息/摘要/记忆/画像/语气/心情概况 | 私聊任何人 · 群里管理员 |
| `/clearmood` | 重置当前会话心情为平静 | 私聊任何人 · 群里管理员 |
| `/ping` | 看她还在不在 | 所有人 |
| `/whoami` | 查看自己的 openid | 所有人 |
| `/stats` | 今日统计（回复/搜索/语音/邮件/限流/失败…） | 管理员 |
| `/logs` | 最近 15 条脱敏日志（Markdown 代码块） | 管理员 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sec-arch-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sec-arch-day.svg">
    <img src="docs/assets/readme/sec-arch-day.svg" alt="架构" width="100%">
  </picture>
</p>

```mermaid
flowchart LR
    QQ["QQ 开放平台"] -->|"Webhook · Ed25519 验签"| W["nocturne Worker"]
    W -->|"一次 D1 batch"| D1[("D1 · nocturne")]
    W -->|"waitUntil 立即处理"| R["Reply Job"]
    W -.->|"cron 每分钟 · 补跑/清理/小记"| J["Job Queue"]
    R --> H{"路由"}
    H -->|"短聊"| L["gemini-3.5-flash-lite"]
    H -->|"复杂 / 情绪 / 图片"| M["gemini-4-helium"]
    L --> T["Function Calling"]
    M --> T
    T --> S["搜索 / 天气 / 热榜"]
    T --> V["fish-proxy → Fish Audio"]
    T --> E["SMTP 587 STARTTLS"]
    T --> Q["QQ REST / 富媒体"]
    R -.->|"3s 后"| LE["Learn Job<br/>语气 / 记忆 / 画像 / 摘要"]
```

- **入口**：`src/index.mjs` 负责验签、事件去重、一次 `D1 batch` 落库（画像 + 消息 + 任务 + 日志）并 `waitUntil` 立即跑任务
- **回复**：`src/lib/brain.mjs` 选模型 → 官方 function calling 多轮循环 → 三种回复方式随机发送
- **学习**：后台轻模型只从真人原句提取语气、记忆、画像；滚动摘要每 8 条真人消息合并一次
- **存储**：`messages` `memories` `style_items` `moods` `profiles` `summaries` `diary` `jobs` `logs` `mail_log` `msg_seqs` `seen_events` `rate_limits` `misc`

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sec-quickstart-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sec-quickstart-day.svg">
    <img src="docs/assets/readme/sec-quickstart-day.svg" alt="快速开始" width="100%">
  </picture>
</p>

```bash
# 1. 建 D1 并建表
wrangler d1 create nocturne
wrangler d1 execute nocturne --remote --file=schema.sql

# 2. 填 wrangler.toml 的 database_id，配置 secret（详见部署指南）
wrangler secret put QQ_APPID
wrangler secret put QQ_SECRET
wrangler secret put RELAY_TOKEN
# ...

# 3. 部署
wrangler deploy

# 4. 同步 QQ 指令面板（需要 .env 里有 QQ_APPID / QQ_SECRET）
node scripts/sync-panels.mjs
```

详细步骤（QQ 开放平台回调、事件订阅、Fish 语音反代、SMTP、变量表、排查表）见 **[部署指南](docs/deploy.md)**。

## 目录结构

```text
nocturne/
├── README.md
├── LICENSE
├── wrangler.toml / wrangler-fish.toml   # Worker 配置（含 D1 绑定与每分钟 cron）
├── schema.sql                           # D1 表结构
├── package.json / .env.example / .gitignore
├── docs/
│   ├── deploy.md                        # 部署指南
│   ├── usage.md                         # 使用文档
│   ├── requirements.md                  # 需求与实现对照
│   └── assets/                          # README 横幅与示意图
├── src/
│   ├── index.mjs                        # Worker 入口：webhook / health / debug / cron
│   ├── fish-proxy.mjs                   # Fish Audio 反代 Worker
│   └── lib/
│       ├── brain.mjs                    # 路由、function calling 循环、学习、情绪、队列
│       ├── persona.mjs                  # 人设、提示词、工具声明
│       ├── heuristics.mjs               # 场景启发式 & 轻重模型路由
│       ├── gemini.mjs                   # Gemini 调用 + 多模态 + JSON 解析
│       ├── qq.mjs                       # token / REST / 富媒体 / 验签
│       ├── store.mjs                    # D1 访问
│       ├── search.mjs                   # DeepSeek Search / 维基 / 网页抓取
│       ├── external.mjs                 # 天气 / 热榜
│       ├── email.mjs                    # SMTP over cloudflare:sockets
│       ├── tts.mjs                      # Fish Audio + QQ 语音上传
│       ├── imagegen.mjs                 # 图片生成接口 / 档位换算 / 参考图转 base64
│       ├── life.mjs                     # 每日小记
│       ├── commands.mjs                 # 指令元数据
│       ├── directives.mjs / text.mjs    # 文本清洗 / 表情归一化 / 脱敏
├── scripts/
│   ├── build.mjs                        # 零依赖 ESM 打包成单文件 Worker
│   ├── deploy.mjs                       # Cloudflare MCP 部署 / 更新 secret
│   └── sync-panels.mjs                  # 同步 QQ 指令面板
├── tests/                               # node --test（32 项）
```

## 本地测试

```bash
npm run check   # 语法检查
npm test        # node --test，零依赖
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sec-limits-night.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sec-limits-day.svg">
    <img src="docs/assets/readme/sec-limits-day.svg" alt="已知限制" width="100%">
  </picture>
</p>

- QQ 官方机器人在群里默认只能收到 **@ 她** 的消息；想让她看到全部群消息并按概率插话，需要群主在群设置里开启接收全部消息权限。
- 原生 Markdown 权限未开时，`@` 外的富排版会回退为纯文本。
- 官方接口不支持「戳一戳」；主动消息受平台限制。
- 免费 Gemini 额度下 `gemini-4-helium` 容易 429，默认 `MODEL_MODE=auto` 会自动回落 `gemini-3.5-flash-lite`。

## License

[MIT](LICENSE) © 2026 Evernitya
