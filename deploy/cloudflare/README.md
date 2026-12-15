# TokenFly Relay — Cloudflare Workers + D1 + Durable Objects 部署指南

TokenFly 中继服务支持**双模式部署**，桌面端、CLI 与 Android 客户端无需任何修改即可无缝连接：

| 维度 | VPS / Docker 模式 | Cloudflare 模式 |
| --- | --- | --- |
| 入口文件 | `apps/relay/src/authenticated-cli.ts` | `apps/relay/src/cloudflare/worker.ts` |
| 持久化存储 | 本地 SQLite (`node:sqlite`) | Cloudflare D1 (`RELAY_DB`) |
| 实时 WebSocket 转发 | Node `ws` 进程内存 | Durable Object `RelayHubDO`（支持 WebSocket Hibernation 休眠计费优化） |
| 密码哈希 | `scrypt`（同时兼容验证 `pbkdf2$`） | Web Crypto `PBKDF2-SHA256`（100,000 次迭代） |
| 适用场景 | 自建服务器、大吞吐/内网穿透 | 零运维、自带全球 HTTPS/WSS 边缘节点 |

## 快速部署步骤

### 1. 安装并登录 Wrangler

```bash
npm i -g wrangler
wrangler login
```

### 2. 创建 D1 数据库并填写 `database_id`

```bash
cd deploy/cloudflare
wrangler d1 create tokenfly-relay
```

将输出的 `database_id` 填入 `deploy/cloudflare/wrangler.toml` 中的 `database_id`。

### 3. 执行数据库表结构迁移

```bash
# 本地开发测试用（可选）
wrangler d1 migrations apply tokenfly-relay --local

# 线上 D1 数据库
wrangler d1 migrations apply tokenfly-relay --remote
```

### 4. 配置密钥（Secrets）

```bash
# 生成 64 位随机十六进制管理令牌并写入 Secret
openssl rand -hex 32 | wrangler secret put TOKENFLY_RELAY_ADMIN_TOKEN

# 设置控制台初始管理员密码（至少 12 位）
wrangler secret put TOKENFLY_RELAY_ADMIN_PASSWORD
```

可选的[来源国家和地区限制](../../docs/relay-development.md#限制来源国家和地区)使用 Worker 的 `request.cf.country`。在 `wrangler.toml` 的 `[vars]` 下设置 `TOKENFLY_RELAY_ALLOWED_COUNTRIES = "CN,US"`，即可仅允许中国大陆和美国出口 IP。启用前确认管理员和客户端的出口都在名单中。

### 5. 部署上线

```bash
wrangler deploy
```

部署完成后会得到 `https://tokenfly-relay.<your-subdomain>.workers.dev`（或绑定的自定义域名）。
如果绑定了自定义域名，建议在 `wrangler.toml` 的 `[vars]` 中设置 `TOKENFLY_RELAY_PUBLIC_URL` 和 `TOKENFLY_RELAY_ALLOWED_HOSTS` 以启用严格 Origin / Host 校验。

## 注意事项与 Free 计划说明

- **Cloudflare Free 计划友好**：
  - `wrangler.toml` 使用 SQLite-backed Durable Object（`new_sqlite_classes = ["RelayHubDO"]`），**Free 计划即可部署**，无需升级付费 DO 计划。
  - 健康检查（`/healthz`）与控制台静态资源（`/`、`/app.css`、`/app.js`、`/favicon.svg`）均直接响应，不触发 D1 查询也不唤醒 DO，大幅节省每日免费请求额度。
  - 仅在 `/api/v1/auth/login` 首次触发管理员初始化，避免冷启动时 WebSocket 握手与健康检查产生冗余 D1 读操作。
  - `RelayHubDO` 使用 **DO SQLite (`ctx.storage.sql`)** 持久化防重放 Nonce、Challenge 与 Pairing Grant，即使 DO 进入 WebSocket Hibernation 被回收再唤醒，±30 秒直连签名防重放依然有效。
- **文件传输**：TokenFly 的 P2P WebRTC 直连（首选）不经过中继；即使回退到 Relay 转发，协议本身采用 `60 KB` 端到端加密分片（远小于 Cloudflare WebSocket 单帧 1 MiB 限制），图片与中小文件传输完全兼容。
- **从旧版 VPS SQLite 迁移到 D1**：新版本 VPS 与 Cloudflare 统一写入 `pbkdf2$`（100,000 次迭代）密码哈希；但如果你是从**旧版 VPS `relay.sqlite`** 直接导入历史 `scrypt` 账号到 D1，Workers 端不会运行高 CPU 开销的 `scrypt`，迁移后需通过管理员后台或 `TOKENFLY_RELAY_ADMIN_PASSWORD` 为存量账号重置一次密码。
- **国内访问**：若主要面向国内网络，建议在 Cloudflare 绑定自定义域名并配合高质量 STUN/TURN（可在中继控制台 `ICE / TURN` 页面在线配置）。
