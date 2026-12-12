# TokenFly 认证中继与部署说明

本文档说明 TokenFly 认证中继（[apps/relay/src/authenticated.ts](../apps/relay/src/authenticated.ts)、[apps/relay/src/authenticated-cli.ts](../apps/relay/src/authenticated-cli.ts)、[apps/relay/src/identity-store.ts](../apps/relay/src/identity-store.ts)）的协议设计、多账号管理与自托管部署方式。

> 部署提示：公网生产环境必须通过反向代理或 TLS 隧道（如 Caddy 或 Cloudflare Tunnel）提供 `https://` 与 `wss://`，请勿将纯 HTTP/WS 端口直接暴露给公网。所有示例均使用 `relay.example.com` 等占位值。

---

## 1. 功能与端点概览

默认监听端口为 `8789`（仅开发测试中继 `npm run relay` 为 `8788`）。认证中继在一个 TypeScript 进程内提供以下能力：

| 路径 | 用途 |
| --- | --- |
| `GET /healthz` | 健康检查（返回 `{"status":"ok"}`，不泄露端点或账号名单） |
| `GET /` | 内置单页 Web 管理控制台（含 CSP 保护，支持管理员与普通账号登录） |
| `POST /api/v1/auth/login`、`logout`、`GET /api/v1/auth/me` | 账号会话认证（含单 IP 速率限制与防暴力破解保护） |
| `GET/POST /api/v1/account/enrollment-tokens`、`DELETE .../revoke` | 签发与撤销 64 位十六进制一次性/有次数限制的端点注册令牌 |
| `GET/POST /api/v1/admin/accounts`、`PATCH .../disable`、`.../role`、`DELETE .../sessions` | `admin` 账号管理、角色控制（RBAC）与级联撤销 |
| `POST /v1/registrations/challenge`、`complete` | 端点登记 P-256 路由公钥（支持全局注册令牌或账号级 Enrollment Token） |
| `POST /v1/pairing-enrollments` | 管理员令牌签发短期、单次有效的扫码注册凭据 |
| `POST /v1/connections/challenge` | 请求绑定房间与角色（`a` / `b`）的短期连接挑战 |
| `GET /v1/rooms/{roomId}/{role}` | 升级为 WebSocket 并执行密文二进制帧转发 |
| `POST /v1/endpoints/{endpointId}/revoke` | 立即吊销已登记端点并持久化撤销状态 |

---

## 2. 启动与配置参数

### CLI 与环境变量

```sh
npm run relay:authenticated -- \
  --host 0.0.0.0 \
  --port 8789 \
  --public-url https://relay.example.com \
  --data-dir /data/relay \
  --trusted-proxy-ips 127.0.0.1,172.18.0.1
```

主要环境变量（参见 [deploy/.env.example](../deploy/.env.example)）：

| 变量 | 说明 |
| --- | --- |
| `TOKENFLY_RELAY_HOST` / `PORT` | 监听地址与端口（容器部署通常为 `0.0.0.0:8789`） |
| `TOKENFLY_RELAY_PUBLIC_URL` | 对外公开访问地址（如 `https://relay.example.com`），启用后校验请求 `Host` 与 `Origin` |
| `TOKENFLY_RELAY_DATA_DIR` | SQLite（`relay.sqlite`）持久化目录；省略则仅存内存 |
| `TOKENFLY_RELAY_ADMIN_TOKEN` | 64 位十六进制全局管理注册令牌（可用 `openssl rand -hex 32` 生成） |
| `TOKENFLY_RELAY_ADMIN_ACCOUNT` / `PASSWORD` | 首次启动时创建的控制台管理员邮箱与密码（默认邮箱 `admin@tokenfly.local`，密码至少 12 位） |
| `TOKENFLY_RELAY_TRUSTED_PROXY_IPS` | 可信反向代理 IP 列表；用于安全解析 `CF-Connecting-IP` 或末尾 `X-Forwarded-For` 做单 IP 限流 |
| `TOKENFLY_RELAY_MAX_CLIENTS` | 允许同时在线的 WebSocket 连接上限（默认 `100`） |

### Docker Compose 自托管

新增账号使用邮箱登录，邮箱不区分大小写。升级时，旧的默认管理员 `admin` 会迁移到配置的邮箱，并保留已有密码与设备绑定。

仓库 [deploy/](../deploy/) 目录提供完整模板：
1. 复制 [deploy/.env.example](../deploy/.env.example) 为 `deploy/.env` 并填入随机高熵密钥与密码。
2. 若由 Caddy 自动签发证书：直接运行 `cd deploy && docker compose up -d --build`。
3. 若由已有面板反代或 Cloudflare Tunnel 终止 TLS：将容器端口 `8789` 仅映射至本机或内网网桥，在 `TOKENFLY_RELAY_PUBLIC_URL` 填写公网域名并将网关内网 IP 加入 `TOKENFLY_RELAY_TRUSTED_PROXY_IPS`。

---

## 3. 认证与安全边界

- **路由身份与端到端加密分离**：中继使用 ECDSA P-256/SHA-256 校验端点路由请求头（`X-TokenFly-Endpoint`、`X-TokenFly-Challenge`、`X-TokenFly-Signature`），共享签名格式定义于 [packages/protocol/src/relay-auth.ts](../packages/protocol/src/relay-auth.ts)。每个挑战为一次性、默认 30 秒过期，同时结合单调时钟与墙钟校验。
- **扫码注册凭据**：Daemon 通过管理员令牌签发最多 5 分钟有效的单次注册凭据；中继只在内存中保存其哈希，注册公钥证明成功后立即消费。该凭据不具备管理权限，也不同于端到端配对密钥；中继重启后需要重新生成二维码。
- **不持有业务解密密钥**：手机与 Daemon 在打通房间后会执行完整的 `Noise_XX_25519_ChaChaPoly_SHA256` 握手并核验固定公钥。即使中继被攻陷或替换路由公钥，攻击者也无法解密业务载荷或伪造通过设备授权的指令。
- **内存转发与背压保护**：中继只处理有界内存中的二进制转发帧，不将业务消息写入 SQLite 或持久化队列；接收端缓冲超限时会以专用关闭码 `4008`（慢消费）或 `4012`（计划停机重启）触发客户端主动退避重连，无消息静默丢弃。
