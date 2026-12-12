# TokenFly

TokenFly 是一个 Android 优先的远程 Coding Agent 控制台。用户在本机或服务器运行后台 Daemon，在手机上通过端到端加密通道创建与管理会话、查看流式输出、处理权限审批、上传文件，以及浏览工作区与 Git 变更。

- **Android 客户端**：Kotlin、Jetpack Compose、Material 3（支持动态主题、自由浏览 PC 工作目录、CameraX 扫码配对与 WebRTC 直连）
- **本机 Daemon 与中继服务**：TypeScript、Node.js（>= 24）
- **Agent 接入**：统一基于 [Agent Client Protocol (ACP v1)](https://agentclientprotocol.com/)，支持：
  - **Codex CLI**（随依赖 `@agentclientprotocol/codex-acp` 自动解析启动）
  - **OpenCode CLI**（通过本机 `opencode acp`）
  - **Pi Agent**（随依赖 `@openma/pi-acp` 与 `@earendil-works/pi-coding-agent` 启动）

## 核心能力

- **端到端加密与扫码配对**：控制与业务载荷采用 `Noise_XX_25519_ChaChaPoly_SHA256` 加密，扫码即可完成配对，自动校验二维码中的设备密钥指纹，并支持公钥固定与设备撤销。
- **中继转发与 WebRTC 直连升级**：通过认证中继（支持自托管域名配置与多账号 Admin 管理控制台）建立连接，并在条件允许时自动升级为加密 WebRTC DataChannel（支持 LAN / P2P / 自托管 coturn TURN）；直连断开时自动回退至在线中继。
- **自由选择 PC 工作目录**：可在手机端新建会话、工作区文件浏览器和设置页中直接浏览工作设备目录树（支持 `~` 路径、父目录导航、切换显示隐藏目录与持久化增删），无需为新增目录重启 Daemon。
- **多 Agent 会话与实时配置**：支持按 `Agent → 目录` 或目录/Agent 分组、会话置顶与归档；新建会话实时读取运行时模型、思考深度、模式等配置，支持多权限模式预设、图片与文件附件上传（工作区 `.tokenfly-uploads/`），以及空闲会话自动让位。
- **历史同步与可靠交付**：Daemon 本地持久化支持 AES-256-GCM 加密 SQLite 快照、近 30 天活跃原生会话发现与一键导入、增量事件同步、分页历史加载与操作幂等去重；断线不会自动取消正在运行的任务。

## 工程结构

```text
TokenFly/
├── apps/
│   ├── tokenfly/     # TokenFly 执行核心 CLI、config.toml 配置与本地/中继桥接
│   └── relay/        # 轻量控制面、Web 控制台、WSS 密文中继与多账号管理
├── packages/
│   ├── acp-client/   # 官方 ACP SDK 封装与子进程生命周期管理
│   ├── core/         # 会话状态机、并发槽位、配置协商与同步投影
│   ├── crypto/       # Noise XX 握手、帧分片重组与本机密钥管理
│   ├── platform/     # 独立跨平台适配接口（macOS / Windows / Linux）
│   ├── protocol/     # Agent 定义、远程 RPC 运行时校验与中继签名格式
│   ├── relay-client/ # P-256 路由身份与认证中继客户端
│   ├── storage/      # AES-256-GCM 加密 SQLite 会话与工作区存储
│   ├── transport/    # WebRTC ICE / coturn HMAC-SHA1 动态凭证与 DataChannel 封装
│   └── workspace/    # 只读文件预览、Git Diff 与 PC 目录树浏览
├── android/          # 原生 Android 工程
├── deploy/           # Docker / Compose / Caddy 自托管部署模板
├── docs/             # 协议、同步设计及部署说明
├── scripts/          # ACP 冒烟与真实会话验证脚本
└── tests/            # 单元测试、E2EE 互操作及故障边界测试
```

## 环境依赖

- **Node.js 24+** 与 npm（`package.json` 声明 `engines.node >= 24.0.0`）
- **Codex / Pi 适配器**：通过 `npm ci` 随项目依赖自动安装；Codex 与 OpenCode 的登录态及模型配置保留在工作设备本机
- **Android 构建**：Android Studio / JDK 17+（兼容 JBR）、Android SDK 35、`minSdk = 26`

## 快速开始

### 1. 启动认证中继（自托管 / 本机）

```sh
npm ci
export TOKENFLY_RELAY_ADMIN_ACCOUNT=admin@tokenfly.local
export TOKENFLY_RELAY_ADMIN_PASSWORD='<至少 12 位管理员密码>'
export TOKENFLY_RELAY_ADMIN_TOKEN='<64 位十六进制全局注册令牌>'

npm run relay:authenticated -- \
  --host 127.0.0.1 \
  --port 8789 \
  --data-dir /path/to/relay-data
```

自托管 Docker 部署请使用 [deploy/compose.yaml](deploy/compose.yaml) 与 [deploy/.env.example](deploy/.env.example)，详细协议、公网反代与账号体系见 [认证中继与部署说明](docs/relay-development.md)。

### 2. 初始化配置并启动 TokenFly 执行核心

默认配置与持久化数据统一保存在 `~/.tokenfly/`（含 `config.toml`、`storage.key`、`tokenfly.sqlite` 等）：

```sh
# 首次初始化 ~/.tokenfly/config.toml（默认填入当前目录）
npm run tokenfly -- init

# 诊断本机环境与 ACP Agent 可用性
npm run tokenfly -- doctor

# 保存中继账号，之后启动时自动连接
npm run tokenfly -- relay login https://relay.example.com \
  --username '<邮箱>' --password '<密码>'

# 启动本地核心并生成手机配对二维码
npm run tokenfly -- start --workspace /path/to/default/workspace --pair
```

常用子命令与参数：
- `tokenfly [start]` / `init` / `config [show|path|validate]` / `doctor` / `clients [list|revoke]` / `workspaces [list|add|remove]` / `relay [status|login|logout]`。
- 中继默认按需连接；保存的账号密码存放在 `~/.tokenfly/relay-credentials.json`，文件权限为 `0600`。执行 `tokenfly relay logout` 可清除保存的凭据。
- `--port 0 --json-ready --no-interactive`：供 Electron 桌面端拉起执行核心并读取一行 JSON 握手信息。
- `--workspaces /p1,/p2`：启动时预置多个默认工作目录（后续也可直接在手机端自由浏览并添加 PC 目录）。
- `--max-sessions <n>`：最大同时活跃 ACP 进程数，默认 `8`（超出时自动挂起最久未使用的空闲会话，不影响已保留历史）。
- 运行期间可在交互终端输入 `help`、`status`、`sessions`、`relay connect <url> <user> <pass> [--save]`、`relay disconnect [--clear]`、`pair`、`clients`、`revoke <clientId>`、`workspaces`、`add-workspace <dir>`、`quit`。
- 单独执行 `tokenfly clients revoke <clientId>` 会标记设备已撤销；已有连接在下一次收发时关闭。如需主动断开，可在运行中的 TokenFly 交互终端使用 `revoke <clientId>`。
- 环境变量过滤默认仅传递常见工具与 Agent 变量，可通过 `TOKENFLY_FORWARD_ENV=VAR1,VAR2` 显式追加（`TOKENFLY_*` 前缀变量绝不会透传给 Agent 子进程）。

可选 WebRTC TURN（跨 NAT 直连场景）环境变量：

```sh
export TOKENFLY_STUN_URLS='stun:stun.example.com:3478'
export TOKENFLY_TURN_URLS='turns:turn.example.com:5349?transport=tcp,turn:turn.example.com:3478?transport=udp'
export TOKENFLY_TURN_SECRET='<coturn static-auth-secret>'
export TOKENFLY_TURN_TTL_SECONDS=300
```

### 桌面客户端（macOS）

```sh
npm ci
npm --prefix apps/desktop ci
npm --prefix apps/desktop run dist:mac
npm --prefix apps/desktop run test:mac-package
```

macOS 打包需要在目标架构机器上使用 Node.js 24 或更新版本，并安装包含可选依赖的根目录依赖。安装包包含构建时使用的 Node.js、核心依赖、Codex 和 Pi；OpenCode 仍需用户自行安装或设置 `OPENCODE_BIN`。未配置 Apple 开发者证书与公证时，生成的应用仅适合本机验证。

### 3. 构建并安装 Android 客户端

```sh
cd android

# Debug 版（包含“本机开发”与“远程配对”入口）
./gradlew :app:assembleDebug

# Release 版（默认仅开放端到端加密远程配对；未配置正式签名时自动回退本地 debug 签名）
./gradlew :app:assembleRelease
```

如需使用正式发布签名证书构建 Release 包，在执行 `:app:assembleRelease` 前设置环境变量：

```sh
export TOKENFLY_RELEASE_STORE_FILE=/path/to/release.jks
export TOKENFLY_RELEASE_STORE_PASSWORD='<keystore-password>'
export TOKENFLY_RELEASE_KEY_ALIAS='<key-alias>'
export TOKENFLY_RELEASE_KEY_PASSWORD='<key-password>'
```

安装完成后，在手机端扫描终端二维码或从相册选择二维码图片即可完成配对；如需连接自定义中继，可在配对页填写中继地址。新二维码包含短期、单次有效的中继注册凭据，扫码时自动注册并校验工作设备身份，不包含管理员令牌。二维码持有者可在有效期内配对，请仅在可信环境中展示。已连接过的工作设备会在应用回到前台或网络恢复后自动重连；主动断开后不会自动连接。连接状态、手动检测和近期会话同步位于设备的「配对详情」中。

Debug 版的本机开发连接在当前应用进程中自动恢复，连接令牌不会为重启而保存。

## 测试与验证

Android 界面图标使用固定版本的 [Lucide](https://lucide.dev/icons/)。需要新增或更新图标时，在 `scripts/generate-lucide-icons.mjs` 的映射中维护语义名称，然后执行 `npm install` 和 `npm run icons:generate`；生成的 `AppIcons.kt` 与 Android 矢量资源需要一并提交。常用图标尺寸和状态映射集中在 `AppGlyphs.kt`。图标资源随应用打包，不需要运行时联网。

应用图标的飞翼路径与主题色集中在 `scripts/generate-app-icon.mjs`；执行 `npm run app-icon:generate` 会同步生成 SVG、Android 自适应图标前景和单色图标。

```sh
# Node / TypeScript 类型检查与全部测试
npm run typecheck
npm test

# 隔离配置下的 ACP 适配器初始化冒烟验证
node scripts/smoke-acp.ts opencode
node scripts/smoke-acp.ts codex
node scripts/smoke-acp.ts pi

# Android Compose UI 真机/模拟器仪器测试
cd android
./gradlew :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.tokenfly.app.UiRenderingTest
```

需要验证真实中继重连时，先在另一个终端运行 `node tests/fixtures/relay-daemon-android.ts`，再运行 `./gradlew :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.tokenfly.app.ConnectionRecoveryTest`。

## 安全与隐私边界

- **工作设备权限**：Agent 运行在 Daemon 所在系统用户权限下；工作区文件浏览器和 PC 目录选择用于限定 TokenFly 会话上下文，不构成操作系统级沙箱隔离。
- **中继零业务权限**：中继仅保存端点路由公钥、账号元数据与加密通道所需的最小路由状态，不持有 E2EE 私钥或模型 API Key，也不解密业务载荷、终端输出或文件。
- **仓库与配置隐私**：切勿提交任何包含真实域名、公网 IP、口令、注册令牌、`.env`、SQLite 数据文件（`*.sqlite*`）、密钥库（`*.jks` / `*.keystore`）或运行附件目录（`.tokenfly/`、`.tokenfly-uploads/`、`.codex-attachments/`）的内容到版本库。
