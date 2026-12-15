# 认证中继与部署

认证中继提供邮箱账号、设备登记、配对授权、Web 管理控制台和加密数据转发，支持 **VPS（Node + SQLite）** 与 **Cloudflare（Workers + D1 + Durable Objects）** 双模式部署，客户端零改动无缝连接。

代码结构：

- 共享核心：`apps/relay/src/core/`（Web Crypto 验签与 PBKDF2、统一 `RelayStore` 接口、ICE/TURN 签发、标准 Fetch HTTP 路由器）
- VPS / Node 实现：[authenticated.ts](../apps/relay/src/authenticated.ts)、[authenticated-cli.ts](../apps/relay/src/authenticated-cli.ts)、[identity-store.ts](../apps/relay/src/identity-store.ts)
- Cloudflare 实现：[worker.ts](../apps/relay/src/cloudflare/worker.ts)、[d1-store.ts](../apps/relay/src/cloudflare/d1-store.ts)、[hub-do.ts](../apps/relay/src/cloudflare/hub-do.ts)

公网部署应通过 TLS 反向代理提供 HTTPS/WSS，不要把未加密的中继端口直接开放到公网。以下域名和邮箱均为示例。

## 账号、令牌与设备

- 控制台管理员负责创建、禁用或删除账号，以及管理设备；普通账号可以登录并管理自己的设备。新账号要求邮箱格式，登录时不区分大小写；密码长度为 12–1024 个字符。
- 默认管理员邮箱为 `admin@tokenfly.local`。首次配置密码并启动后创建账号；之后修改启动环境变量中的密码**不会**覆盖已有账号密码，请通过控制台修改或重置。
- 旧版本默认管理员名为 `admin` 时，升级会尝试迁移到配置的管理员邮箱，保留账号 ID、原密码和设备归属。使用已有数据前应先备份。
- `TOKENFLY_RELAY_ADMIN_TOKEN` 是**服务端**的 64 位十六进制管理注册令牌。Compose 模板要求配置它；本机执行核心、桌面应用和 Android 手机正常配对使用账号会话及短期配对凭据，不需要该令牌。
- 工作电脑登录邮箱账号后，可申请最长 5 分钟有效的一次性扫码注册凭据；手机成功证明路由公钥后，凭据被消费，设备归属到该账号。中继重启会使尚未使用的扫码凭据失效。
- 中继登记的主机/客户端设备 ID、角色和路由端点与端到端加密身份相关但并不相同。控制台可查看和撤销设备；工作电脑的配对列表也有独立的手机授权与撤销操作。

## 本机开发启动

在仓库根目录安装依赖并启动：

```sh
npm ci
export TOKENFLY_RELAY_ADMIN_ACCOUNT=admin@tokenfly.local
# 通过安全方式在环境中设置至少 12 位的 TOKENFLY_RELAY_ADMIN_PASSWORD。
npm run relay:authenticated -- --host 127.0.0.1 --port 8789 --data-dir /absolute/path/to/relay-data
```

访问 `http://127.0.0.1:8789/` 登录控制台，`/healthz` 可用于健康检查。未设置服务端管理令牌时，进程会生成一个临时令牌并输出到日志；重启后会变化，请勿公开该日志。省略数据目录时，账号和设备仅保存在内存中。

## Docker Compose 部署

[deploy/compose.yaml](../deploy/compose.yaml) 提供认证中继与 Caddy 模板。中继数据存于 `relay_data` 卷，Caddy 数据存于独立的卷。

1. 将中继域名解析到服务器，准备好可用的 80/443 端口。
2. 首次部署时复制 [deploy/.env.example](../deploy/.env.example) 到 `deploy/.env`，设置域名、管理员邮箱、管理员密码和随机管理令牌。示例中的密码和令牌留空，未填写时 Compose 会拒绝启动；可用 `openssl rand -hex 32` 生成服务端令牌。**升级已有服务时不要覆盖已有 `.env`、卷或密码。**
3. 在仓库根目录执行快捷部署脚本（自动校验 `deploy/.env`、`docker compose config -q`、构建启动并探测 `/healthz`）：

```sh
npm run deploy:relay:vps
# 仅升级中继容器不重启 Caddy：
bash scripts/deploy-relay-vps.sh --no-deps
```

也可以在 `deploy/` 目录手动执行 `docker compose up -d --build`。部署完成后通过 `https://relay.example.com/` 登录管理控制台，创建普通邮箱账号供工作电脑使用。不要把真实 `.env`、数据库或密钥提交到仓库。

## Cloudflare Workers + D1 + Durable Objects 部署

零 VPS 运维方案，内置全球 HTTPS/WSS 边缘节点，**支持 Cloudflare Free 计划**（基于 SQLite-backed Durable Object `new_sqlite_classes` 与 WebSocket Hibernation 休眠 API）。完整步骤见 [deploy/cloudflare/README.md](../deploy/cloudflare/README.md)。

| 维度 | VPS / Docker 模式 | Cloudflare 模式 |
| --- | --- | --- |
| 持久化 | 本地 SQLite (`relay.sqlite`) | Cloudflare D1 (`RELAY_DB`) |
| 实时房间与多路复用 | Node `ws` 进程内存 | Durable Object `RelayHubDO`（SQLite 存储 + WebSocket Hibernation） |
| 密码哈希 | 默认写入 `pbkdf2$`（兼容验证历史 `scrypt`） | Web Crypto `PBKDF2-SHA256`（100,000 次迭代） |
| 防重放与挑战状态 | 内存 Map | DO SQLite (`ctx.storage.sql`)，休眠重启不丢失 |

快速部署命令：

```sh
# 1. 创建 D1 数据库并把返回的 database_id 填入 deploy/cloudflare/wrangler.toml
cd deploy/cloudflare && wrangler d1 create tokenfly-relay

# 2. 写入服务端 Secret
openssl rand -hex 32 | wrangler secret put TOKENFLY_RELAY_ADMIN_TOKEN
wrangler secret put TOKENFLY_RELAY_ADMIN_PASSWORD

# 3. 回到仓库根目录一键执行远端 D1 迁移并部署
npm run deploy:relay:cf

# 本地模拟运行（含本地 D1 迁移）
npm run relay:cf:dev
```

Free 计划优化与注意事项：

- `/healthz` 与控制台静态资源直接由 Worker 响应，不查 D1、不唤醒 DO；管理员初始化仅在 `POST /api/v1/auth/login` 首次按需触发。
- 若从旧版 VPS `relay.sqlite` 直接迁移存量 `scrypt` 账号到 D1，迁移后需在管理员后台或通过 `TOKENFLY_RELAY_ADMIN_PASSWORD` 重置一次密码。

### 可信代理

`TOKENFLY_RELAY_PUBLIC_URL` 指定对外地址并启用 Host/Origin 校验。Compose 模板用 `TOKENFLY_DOMAIN` 构造该地址。TLS 由其他反向代理或隧道终止时，确保它可转发 WebSocket，并将中继仅暴露在受控内网。

`TOKENFLY_RELAY_TRUSTED_PROXY_IPS` 接受逗号分隔的**精确 IP 地址**，只信任直接连接中继的代理。中继从可信代理读取 `CF-Connecting-IP` 或 `X-Forwarded-For` 来计算客户端限流；未信任时使用直接连接方 IP，多个用户可能共享同一限额。Caddy 与中继位于不同容器时，`127.0.0.1` 通常不是 Caddy 的容器 IP；应检查实际网络并在地址变化后更新配置。只有当代理可靠地清除或覆盖来自不可信客户端的转发头时才信任它，避免客户端伪造来源 IP。

### 限制来源国家和地区

默认不限制。仅允许中国大陆和美国出口 IP 时，在 VPS 的 `deploy/.env` 添加以下配置，重新部署中继。

```dotenv
TOKENFLY_RELAY_ALLOWED_COUNTRIES=CN,US
```

Cloudflare Workers 在 `deploy/cloudflare/wrangler.toml` 的 `[vars]` 下配置 `TOKENFLY_RELAY_ALLOWED_COUNTRIES = "CN,US"` 并重新部署。两端都支持以逗号或空格分隔的两字母代码，忽略大小写。删除此项或留空并重新部署即可取消限制。

- **VPS** 需要通过 Cloudflare CDN 代理域名并开启 [IP Geolocation](https://developers.cloudflare.com/network/ip-geolocation/)，无需本地 GeoIP 库。默认 Caddy 用 TCP 对端地址覆盖 `X-Forwarded-For`。自定义反代也必须覆盖此头为单个真实对端 IP，并将反代地址列入可信代理。中继先验证上游属于 [Cloudflare 网络](https://www.cloudflare.com/ips/)，再读取 `CF-IPCountry` 和 `CF-Connecting-IP`。直连源站、转发链不明确或缺少必要标头时一律拒绝。Cloudflare 公网网段变更后需同步更新 `apps/relay/src/cloudflare/edge-ips.ts`。
- **Cloudflare Tunnel** 直接连接中继时，用 `TOKENFLY_RELAY_CLOUDFLARED_IPS` 指定中继看到的 cloudflared 进程或容器的独占 IP，多地址用逗号分隔。中继仅按 TCP 对端匹配隧道，忽略转发头中的代理地址，仍要求有效的 `CF-IPCountry` 和 `CF-Connecting-IP`。请固定连接器地址，限制源站端口仅对内网开放，不要信任共享 NAT 网关。如果隧道先连接普通反代，需改为直接连接中继后再使用此设置。
- **Workers** 直接使用 `request.cf.country`。在查询 D1 和访问 Durable Object 之前检查，不需要设置转发头。
- **范围** 包含管理控制台、API、公开健康检查和 WebSocket 握手。来源未知或不在名单内返回 HTTP 403。Docker 的本机健康检查保留。启用前确认管理员、电脑、手机和外部监控所用出口均在名单中。已有连接和不经过中继的直连流量不受这项检查影响。

也可在 [Cloudflare WAF 自定义规则](https://developers.cloudflare.com/waf/custom-rules/use-cases/allow-traffic-from-specific-countries/) 选择 Block，提前拦截其他地区的流量。把示例域名替换成实际中继域名，避免影响其他子域。

```text
(http.host eq "relay.example.com" and not ip.src.country in {"CN" "US"})
```

### ICE 与 TURN

管理员可在控制台配置 STUN 地址，以及自建 coturn 的共享密钥或静态 TURN 凭据。TURN 服务需另行部署；共享密钥仅用于中继签发短期凭据，不下发给设备。配置的共享密钥和静态密码以明文保存在中继数据库，备份时应一并保护。

工作电脑显式配置的 ICE 服务器优先；未配置时使用中继设置。中继默认提供 Cloudflare 和 Google 的公用 STUN，也可禁用。中继明确返回空列表时不会添加公用 STUN；获取配置失败时工作电脑会回退到默认公用 STUN。路由签名对设备时钟有约 30 秒的偏差限制，应保持设备时间准确。

## 配置项

| 环境变量 | 作用 |
| --- | --- |
| `TOKENFLY_RELAY_ALLOWED_COUNTRIES` | 可选，允许的出口国家和地区代码，如 `CN,US`。VPS 需要 Cloudflare CDN |
| `TOKENFLY_RELAY_HOST` / `TOKENFLY_RELAY_PORT` | 监听地址与端口；CLI 默认 `127.0.0.1:8789` |
| `TOKENFLY_RELAY_PUBLIC_URL` | 公网 HTTPS 地址和 Host/Origin 校验基准 |
| `TOKENFLY_RELAY_DATA_DIR` | 包含 `relay.sqlite` 的持久化目录；不设置则使用内存 |
| `TOKENFLY_RELAY_ADMIN_ACCOUNT` / `TOKENFLY_RELAY_ADMIN_PASSWORD` | 初始化管理员邮箱和密码 |
| `TOKENFLY_RELAY_ADMIN_TOKEN` | 服务端 64 位十六进制管理注册令牌 |
| `TOKENFLY_RELAY_TRUSTED_PROXY_IPS` | 可信直接代理 IP，逗号分隔 |
| `TOKENFLY_RELAY_MAX_CLIENTS` | 并发 WebSocket 客户端上限 |
| `TOKENFLY_RELAY_MAX_CHALLENGES` | 同时保留的认证挑战上限 |

完整启动参数见 [authenticated-cli.ts](../apps/relay/src/authenticated-cli.ts)。`npm run relay` 启动的是仅供开发的另一种中继，不是本指南的账号认证服务。

## 备份与升级

中继 SQLite 使用 WAL。为获得一致的文件备份，先停止写入，再复制整个数据目录（包括可能存在的 WAL 文件）。下面的示例在 `deploy/` 目录执行，会短暂中断中继连接：

```sh
umask 077
backup_dir=$(mktemp -d "${TMPDIR:-/tmp}/tokenfly-relay-backup.XXXXXXXX")
docker compose stop relay
docker compose cp relay:/data/relay "$backup_dir/data"
cp -p .env "$backup_dir/env"
chmod 600 "$backup_dir/env"
docker compose start relay
```

确认备份完整后，将其存放到受保护的持久位置；临时目录可能被系统清理。`env` 包含密码和令牌。若复制失败，应先恢复原服务并检查备份。Caddy 的证书和配置卷如需迁移，应另外按部署环境备份。

升级前保留旧镜像和数据备份，然后在新代码的 `deploy/` 目录执行：

```sh
docker compose up -d --build --no-deps relay
docker compose ps
curl --fail --show-error https://relay.example.com/healthz
```

再验证管理员与普通账号登录、原设备列表和工作电脑连接。数据库会按当前程序迁移；旧镜像不一定能读取新版本数据库。若必须回滚，请评估迁移后的新增数据，再配套恢复升级前的数据备份；恢复旧备份会丢失备份之后的变更。

## HTTP 与 WebSocket 接口

控制台使用 Cookie 或 Bearer 会话；账号和管理员接口受角色及归属校验。下表列出当前路由，具体请求字段以实现为准：

| 方法和路径 | 用途 |
| --- | --- |
| `GET /healthz`、`/health`、`/ready` | 健康检查 |
| `GET /`、`/app.js`、`/app.css`、`/favicon.svg`、`/favicon.ico` | 管理控制台与静态资源（与桌面端保持一致的应用图标） |
| `POST /api/v1/auth/login`、`POST /api/v1/auth/logout`、`POST /api/v1/auth/password`；`GET /api/v1/auth/me` | 登录、退出、修改密码和当前账号 |
| `GET /api/v1/account/endpoints` | 查看本账号设备 |
| `POST /api/v1/account/enrollment-tokens` | 签发有有效期和使用次数限制的账号级注册令牌 |
| `POST /api/v1/account/endpoints/:id/revoke` | 撤销本账号设备 |
| `GET/POST /api/v1/admin/accounts`；`PATCH/DELETE /api/v1/admin/accounts/:id` | 管理员管理账号、角色、密码和禁用状态 |
| `GET /api/v1/admin/endpoints`；`POST /api/v1/admin/endpoints/:id/revoke` | 管理员查看和撤销设备；列表还返回活跃房间数 |
| `GET/PUT /api/v1/admin/ice-config`；`GET /v1/ice-servers` | 管理员配置 ICE；已登记设备凭签名获取服务器及短期 TURN 凭据 |
| `POST /v1/pairing-enrollments` | 由已登录账号或服务端管理员令牌申请短期扫码注册凭据 |
| `POST /v1/registrations/challenge`、`/v1/registrations/complete` | 使用账号会话、注册令牌或扫码凭据登记 P-256 路由身份 |
| `POST /v1/connections/challenge` | 获取绑定端点、房间与角色的连接挑战（兼容旧挑战握手） |
| `GET /v1/rooms/:roomId/:role` | 经挑战签名或 0-RTT 时间戳+随机数签名验证后升级为 WebSocket，转发二进制密文 |
| `GET /v1/host/multiplex` | 工作电脑通过单个经 0-RTT 签名验证的 WebSocket 复用多个房间（`join`/`leave` 控制帧 + 16 字节房间 ID 前缀二进制帧） |
| `POST /v1/endpoints/:id/revoke` | 服务端管理员或设备所属账号撤销端点 |

中继在优雅停机时以关闭码 `4012`（`SERVER_SHUTDOWN`）通知客户端跳过退避立即重连；对写入缓冲溢出的慢速连接使用关闭码 `4008`（`SLOW_CONSUMER`）断开。

## 安全边界

中继保存账号、密码哈希、设备公钥与路由元数据，不保存端到端私钥，也不持久化业务消息队列。路由证明使用 P-256 签名；工作电脑与手机另行通过 Noise XX 协商端到端密钥。中继仍可观察账号、设备、连接时间、流量大小等元数据，也可能拒绝或中断服务。更多限制见 [安全与数据](security.md)。
