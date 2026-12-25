# 部署指南

Nocturne 完全跑在 **Cloudflare Workers + D1** 上，不需要自己的服务器。下面按从零开始部署的顺序写。

## 0. 准备清单

| 组件 | 用途 | 是否必需 |
| --- | --- | --- |
| Cloudflare 账号 | Workers + D1 + 自定义域名 | 必需 |
| QQ 开放平台官方机器人 | 提供 AppID / AppSecret 和事件回调 | 必需 |
| Gemini API 或 Gemini 中转 | 聊天与轻任务模型 | 必需 |
| DeepSeek Search API key | `web_search` 工具 | 可用（没有则搜索回落维基百科） |
| Fish Audio API key + 音色 ID | `send_voice` 语音 | 可选（没有则不发语音） |
| QQ 邮箱（或其他 SMTP） | `send_email` 工具 | 可选 |
| Grsai API key | `generate_image` 图片生成 | 可选（没有则不发图） |
| Node.js ≥ 24 | 本地构建、测试、同步面板 | 必需 |

项目零 npm 依赖，不需要 `npm install`。

## 1. 创建 D1 数据库

Cloudflare Dashboard → Storage & Databases → D1，新建数据库，名字随意（例如 `nocturne`）。

拿到 database id 后，把 `wrangler.toml` 里的 `YOUR_D1_DATABASE_ID` 替换掉，然后执行建表 SQL：

```bash
wrangler d1 execute nocturne --remote --file=schema.sql
```

或者用 Dashboard 的 D1 Console 直接粘贴 `schema.sql` 的内容执行。

会创建这些表：

`messages` `memories` `style_items` `moods` `profiles` `summaries` `diary` `jobs` `logs` `mail_log` `msg_seqs` `seen_events` `rate_limits` `misc`

## 2. 准备模型与外部服务

### 2.1 Gemini

代码请求的地址是 `${RELAY_URL}/v1beta/models/{model}:generateContent`，带 `x-goog-api-key: RELAY_TOKEN`。两种接法都行：

- **直连 Gemini 官方**：
  - `RELAY_URL=https://generativelanguage.googleapis.com`
  - `RELAY_TOKEN=你的 Gemini API key`
- **自建中转**：把 `RELAY_URL` 和 `RELAY_TOKEN` 指向你的中转服务。

模型默认：

- `MAIN_MODEL=gemini-4-helium`（复杂、情绪、长消息、图片、求助等走它，`thinkingLevel: low`）
- `LIGHT_MODEL=gemini-3.5-flash-lite`（普通短聊天、分类/学习/摘要/小记等轻任务）
- 免费额度下 `MAIN_MODEL` 容易 429；代码会自动回落 `LIGHT_MODEL`，并把失败冷却写入 D1。想全部走轻模型设 `MODEL_MODE=lite`。

### 2.2 联网搜索（可选）

在 DeepSeek 开放平台申请 Search API key，填到 `DEEPSEEK_API_KEY`。没有 key 时 `web_search` 会回落维基百科；`web_fetch` 不依赖任何 key。

### 2.3 Fish Audio 语音（可选）

推荐加一层 `fish-proxy` Worker（`src/fish-proxy.mjs`），把 Fish Audio key 留在反代一侧，机器人只拿内部 token：

- 新建 Worker `fish-proxy`，入口 `src/fish-proxy.mjs`
- Secret：`PROXY_TOKEN`（自定义随机串，机器人和反代共用）、`FISH_KEY`（Fish Audio key）
- 绑自定义域名，例如 `fish.example.com`
- 机器人侧设置 `FISH_PROXY_URL=https://fish.example.com`、`FISH_PROXY_TOKEN=同一个 PROXY_TOKEN`、`FISH_VOICE_ID=音色 reference_id`

不想加反代也可以让机器人直接调 `https://api.fish.audio`（把 Fish key 填进 `FISH_PROXY_TOKEN` 并将 `FISH_PROXY_URL` 设为 `https://api.fish.audio`），但会让 key 出现在机器人 Worker 里。

### 2.4 图片生成（可选）

用 [Grsai](https://grsai.ai) 的 GPT Image 接口（`POST /v1/api/generate`）：

- `IMAGE_API_KEY`：Grsai API key（secret）
- `IMAGE_API_BASE`：接口节点，默认 `https://grsaiapi.com`（全球节点；国内节点 `https://grsai.dakka.com.cn`，Worker 里如果访问不了就用默认全球节点）

支持文字生图和文+图生成（会自动把当前消息附带的图片下载转 base64 作为参考图），模型自己选 8 个 GPT Image 模型以及比例 / 1K-4K 分辨率 / auto-max 精度档位，任务进队列生成后自动把图发回聊天。可用 `POST /debug/imagegen`（带 `x-internal-token`）做连通性测试。

### 2.5 邮件（可选）

QQ 邮箱开启 SMTP 后拿到**授权码**（不是登录密码）：

- `SMTP_USER=your-email@qq.com`
- `SMTP_PASS=授权码`
- `SMTP_FROM_NAME=薇丝珀`

实现走 `cloudflare:sockets` 连 `smtp.qq.com:587` + STARTTLS（实测 465 在 Workers 上会超时）。

## 3. 创建 QQ 官方机器人

1. 打开 QQ 开放平台，创建机器人，拿到 **AppID** 和 **AppSecret**。
2. 回调配置：
   - 回调地址：`https://<你的域名>/webhook`
   - 订阅事件：
     - 群聊 @ 消息（`GROUP_AT_MESSAGE_CREATE`）
     - 群聊消息全量（`GROUP_MESSAGE_CREATE`，用于「偶尔插话」）
     - 单聊消息（`C2C_MESSAGE_CREATE`）
   - 若平台要求配置 IP 白名单或回调校验，按后台提示填写；`op=13` 的地址校验由 Worker 自动完成。
3. 如果后台有独立的「机器人密钥」（64 位 hex），填到 `QQ_SEED`；否则签名默认用 `QQ_SECRET`。
4. 给机器人开通 **原生 Markdown**（用于群里 `@` 成员：`<qqbot-at-user>` 标签只能在 Markdown 消息里生效）。
5. 把机器人拉进测试群，并在群里 @ 它发一条消息。

## 4. 配置变量与 Secret

所有敏感值通过 Cloudflare Worker secret 配置，不要写进仓库。

### nocturne Worker

| 变量 | 类型 | 说明 |
| --- | --- | --- |
| `QQ_APPID` | secret | 机器人 AppID |
| `QQ_SECRET` | secret | 机器人 AppSecret |
| `QQ_SEED` | secret | 可选，独立验签密钥 |
| `RELAY_URL` | var | Gemini 接口基址，如 `https://generativelanguage.googleapis.com` |
| `RELAY_TOKEN` | secret | Gemini key 或中转 token |
| `MAIN_MODEL` | var | 默认 `gemini-4-helium` |
| `LIGHT_MODEL` | var | 默认 `gemini-3.5-flash-lite` |
| `MAIN_THINKING_LEVEL` | var | 默认 `low` |
| `MODEL_MODE` | var | `auto`（默认）/ `lite` / `heavy` |
| `MAIN_TIMEOUT_MS` / `LIGHT_TIMEOUT_MS` | var | 默认 7000 / 9000 |
| `BOT_NAME` | var | 机器人自称，默认 `薇丝珀` |
| `DEEPSEEK_API_KEY` | secret | DeepSeek Search key（可选） |
| `FISH_PROXY_URL` | var | Fish 接口/反代地址（可选） |
| `FISH_PROXY_TOKEN` | secret | 反代内部 token（可选） |
| `FISH_VOICE_ID` | secret | Fish 音色 reference_id（可选） |
| `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM_NAME` | secret/var | 发件邮箱、授权码、署名（可选） |
| `OWNER_OPENIDS` | secret | 管理员 openid，逗号分隔；上线后给机器人发 `/whoami` 获取 |
| `CONTEXT_LIMIT` | var | 注入最近消息条数，默认 60 |
| `MEMORY_LIMIT` | var | 注入相关记忆条数，默认 12 |
| `GROUP_CHIME_RATE` | var | 群聊没 @ 时插话概率，默认 0.1（0–7 点减半；设 0 关闭；需要群主开全量群消息权限） |
| `MAIL_DAILY_LIMIT` | var | 每日邮件上限，默认 10 |
| `IMAGE_ALLOW_HOSTS` | var | `send_image` 额外允许的域名，逗号分隔 |
| `ENABLE_MARKDOWN` | var | 默认 `1`，设 `0` 关闭 Markdown |
| `IMAGE_API_KEY` | secret | Grsai 图片生成 API key（可选） |
| `IMAGE_API_BASE` | var | 图片接口节点，默认 `https://grsaiapi.com` |

### fish-proxy Worker（可选）

| 变量 | 类型 | 说明 |
| --- | --- | --- |
| `PROXY_TOKEN` | secret | 机器人调用反代用的 Bearer token |
| `FISH_KEY` | secret | Fish Audio API key |

## 5. 部署 Worker

### 方式 A：wrangler

```bash
# 构建单文件（可选，wrangler 也可以直接跑 src/index.mjs）
node scripts/build.mjs src/index.mjs dist/worker.mjs
node scripts/build.mjs src/fish-proxy.mjs dist/fish-proxy.mjs

wrangler d1 execute nocturne --remote --file=schema.sql
wrangler deploy               # 部署 nocturne（wrangler.toml）
wrangler deploy -c wrangler-fish.toml   # 部署 fish-proxy
```

`wrangler.toml` 里已经配好 D1 绑定 `DB` 和每分钟 cron `* * * * *`；`src/index.mjs` 导出 `fetch` 与 `scheduled`，不需要额外的构建步骤。

### 方式 B：Cloudflare MCP 脚本（项目自带）

`scripts/deploy.mjs` 通过 Cloudflare MCP 的 `execute` 接口上传构建产物、绑定域名和 cron。需要环境变量：

```bash
export CF_MCP_TOKEN=...     # Cloudflare MCP OAuth token
export CF_ACCOUNT_ID=...
export CF_ZONE_ID=...
export CF_D1_ID=...
export BOT_HOST=nocturne.example.com
export FISH_HOST=fish.example.com

node scripts/deploy.mjs build
node scripts/deploy.mjs all        # fish-proxy + nocturne
node scripts/deploy.mjs nocturne   # 只更新主 Worker（先 build）
node scripts/deploy.mjs secrets    # 把 .env 里的凭据同步为 Worker secret
```

Worker 跑起来后把自定义域名（`nocturne.example.com`）解析/绑定到 `nocturne` Worker，并确认：

```bash
curl https://nocturne.example.com/health
# {"ok":true,"service":"nocturne"}
```

## 6. 同步指令面板

QQ 客户端里输入 `/` 会弹出指令面板。面板通过 OpenAPI `/v2/panels` 管理：

```bash
# 先在 .env 写入 QQ_APPID / QQ_SECRET
node scripts/sync-panels.mjs
```

脚本会分别创建/更新 `group` 和 `c2c` 两个全局面板（`target_type: all`），内容来自 `src/lib/commands.mjs`。

## 7. 上线后验证

1. 私聊机器人发 `/whoami`，拿到的 openid 填进 `OWNER_OPENIDS`（重新同步 secret/部署）。
2. 发 `/help`、`/ping`、`/stats` 确认指令正常。
3. 群里 @ 它说话，确认收到回复；多试几次看三种回复方式（直接/引用/@）。
4. 发「发个语音」测试语音；发一张图测试多模态。
5. 运行环境自检（需要 `RELAY_TOKEN` 作为 `x-internal-token`）：

```bash
curl -H "x-internal-token: $RELAY_TOKEN" https://nocturne.example.com/debug/timing
curl -H "x-internal-token: $RELAY_TOKEN" https://nocturne.example.com/debug/imagegen
curl -H "x-internal-token: $RELAY_TOKEN" "https://nocturne.example.com/debug/search?q=test"
curl -H "x-internal-token: $RELAY_TOKEN" "https://nocturne.example.com/debug/fetch?url=https%3A%2F%2Fexample.com%2F"
# 发测试邮件
curl -X POST -H "x-internal-token: $RELAY_TOKEN" -H 'Content-Type: application/json' \
  -d '{"to":"your-email@example.com","subject":"test","body":"hello"}' \
  https://nocturne.example.com/debug/mail
```

## 8. 常见问题排查

| 现象 | 排查 |
| --- | --- |
| Webhook 返回 401 | `QQ_SECRET`/`QQ_SEED` 不对；日志里找 `webhook-bad-sig` |
| 机器人不回私聊/群聊 | 先看 D1 `logs` 有没有收到事件：`event-ignored` 说明事件类型没接；`group-event` 里 `at=false` 表示 @ 没识别到 |
| 群里 @ 不出蓝色名字 / 露出标签 | 开放平台没开原生 Markdown，或消息没走 `msg_type=2`；日志看 `md-fallback` |
| 群里正常说话收不到（`webhook` 无记录） | 官方机器人默认只推 @ 她的消息；让群主开启全量群消息权限，或检查开放平台事件订阅 |
| 多人聊天回错人 | 已通过 `messages.msg_id` 截断历史到触发消息并标注回复对象；确认 D1 已执行最新 `schema.sql` |
| 模型 400 `Requests ending with a model turn` | 历史最后一条不是 user；代码已兜底，若仍出现检查自定义改动 |
| 模型 429 / 503 | `MAIN_MODEL` 免费额度用尽或高负载；自动回落 lite，可在 D1 `misc.heavy_cooldown_until` 看到冷却 |
| 语音 40093006 | QQ 富媒体上传只接受 JSON（`file_type:3` + `file_name` + `file_data` base64），不能 multipart |
| 语音 850019 | QQ 不接受该音频格式，换 Fish 输出格式或转码 |
| 邮件超时 | Workers 出口用 587 STARTTLS；不要用 465 |
| 搜索无结果 | 检查 `DEEPSEEK_API_KEY`；会回落维基百科 |
| `/stats` 提示不给你看 | `OWNER_OPENIDS` 没填或填错 |
| Cron 不跑 | 确认 Worker 的 Triggers 里有 `* * * * *`（`wrangler.toml` 的 `[triggers]`） |
