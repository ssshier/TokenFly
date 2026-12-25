<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/tokenfly-icon-dark.svg">
  <img src="assets/tokenfly-icon.svg" alt="TokenFly" width="84" height="84">
</picture>

# TokenFly

本地优先（Local-first）、端到端加密（E2EE）的多 Agent 编程工作台与移动端远程控制客户端。

[English](README.md) | **简体中文**

[许可证：MIT](LICENSE) · Node.js 24+ · TypeScript · Electron · Android · Noise_XX E2EE · WebRTC · macOS · Windows

</div>

## 概述

TokenFly 让你在桌面端或 Android 手机上统一驱动工作电脑中的本地 Coding Agent。桌面应用和 `tokenfly` CLI 负责运行本机执行核心；已配对手机通过自托管中继建立连接，并在网络条件允许时自动升级为 WebRTC DataChannel 直连。

工作电脑与手机之间的全部会话流量均采用 `Noise_XX_25519_ChaChaPoly_SHA256` 端到端加密——中继仅转发密文，不持有端到端私钥，也不保存业务消息队列。Agent 在工作电脑的系统用户权限下运行；工作区注册用于限定 TokenFly 的访问范围，**并非**操作系统级沙箱（详见 [安全与数据](docs/security.md)）。

| 维度 | 核心设计 |
| --- | --- |
| Coding Agent | 基于统一 ACP（`@agentclientprotocol/sdk`）协议适配 **Codex CLI**、**Claude Code**（`claude-agent-acp`）、**OpenCode**、**Pi Agent** 与 **OMP**（Oh My Pi） |
| 加密与信任 | `Noise_XX_25519_ChaChaPoly_SHA256` 端到端会话、P-256 签名路由与持久化随机数防重放、一次性二维码配对、按设备隔离的 `roomId` 与 `revocationEpoch` |
| 传输与中继 | 0-RTT 中继鉴权、主机单连接多房间复用、Trickle ICE WebRTC DataChannel 直连升级，以及休眠/切网快速恢复 |
| 本地存储 | SQLite WAL v2（`node:sqlite`）AES-256-GCM 加密会话快照与墓碑、Electron `safeStorage` / `0600` 密钥保护、Android Keystore 与按主机隔离的加密图片缓存 |
| 自托管中继 | **VPS**（Node + SQLite + Docker Compose + Caddy）与 **Cloudflare Workers + D1 + Durable Objects**（Free 计划可用）双模式部署，内置 Web 管理控制台 |

## 功能

| 领域 | 能力 |
| --- | --- |
| **多 Agent 工作台** | 在同一界面创建与管理 Codex CLI、Claude Code、OpenCode、Pi Agent 和 OMP 会话；实时查看流式回复、思考过程、工具调用、权限审批请求，以及模型与 Skill 选择器 |
| **移动端远程控制** | 一次性二维码扫码或相册选图配对、多设备管理与即时撤销、工作区文件浏览与 Git Diff 查看、图片/文件附件与 `sharp` WebP 缩略图、断线与休眠无感恢复 |
| **会话与历史同步** | 按 Agent 或工作区目录分组、置顶与归档、同步导入近期原生会话、按需分页加载较早历史、保持并发会话排序稳定 |
| **桌面客户端** | Electron + React 工作台，支持 Markdown 渲染、Shiki 代码与文件预览语法高亮及一键复制、内联 Diff 视图、工作区检视器、时间轴缩略图、深浅双主题、macOS 模板托盘图标、与移动端对齐的自适应单行输入工具栏，以及 4 种语言（中文 / English / 日本語 / 한국어） |
| **Android 客户端** | 原生 Kotlin + Jetpack Compose + Material 3 客户端，紧凑自适应排版、扫码配对、按主机隔离的 AES-GCM 图片磁盘缓存（每主机 `100 MiB` 上限）、`allowBackup=false` 与 4 语言支持 |
| **自托管中继** | 零知识密文转发、邮箱账号与设备管理、ICE/STUN/TURN 配置（支持 `TOKENFLY_RELAY_CONFIG_KEY` AES-256-GCM 加密落库）、健康检查、可选国家/地区访问白名单与内置 Web 管理控制台 |
| **CLI 与本地 API** | 提供 `tokenfly init`、`doctor`、`relay login`、`start --pair` 等命令；回环地址本地控制 API（令牌鉴权）、`--ephemeral` 纯内存模式及交互式设备撤销 |

## 平台支持

| 平台 | 技术栈 | 构建 / 打包方式 |
| --- | --- | --- |
| **macOS** | Electron + React + 复用内置 Node 运行时 | `npm run package:mac` → `apps/desktop/dist/TokenFly-*.dmg` / `.zip` / `mac-arm64/TokenFly.app` |
| **Windows** | Electron + React + 复用内置 Node 运行时 | `npm run package:win` → NSIS 安装包 `apps/desktop/dist/TokenFly Setup *.exe` |
| **Android** | Kotlin + Jetpack Compose + Material 3（`minSdk 26`） | `npm run package:android` → `android/app/build/outputs/apk/release/app-release.apk` |
| **CLI / 核心** | Node.js 24+（`node:sqlite`、`node-datachannel`、`sharp`） | `npm run tokenfly -- <command>` |
| **中继服务端** | Node + SQLite（VPS Docker）或 Cloudflare Workers + D1 + DO | `npm run deploy:relay:vps` / `npm run deploy:relay:cf` |

## 快速开始

### 桌面端连接手机

准备好一个可访问的认证中继地址和**普通用户账号**后：

1. 在工作电脑启动 TokenFly 桌面应用，打开「手机配对」。
2. 输入中继地址、邮箱和密码（可选记住账号），连接后生成配对二维码。
3. 在 Android 上扫码，或从相册选择二维码图片完成配对。二维码短期有效且一次性使用，请仅在可信环境展示。

桌面端启动时会自动拉起本机执行核心；仅在桌面本地使用时不需要配置中继账号。桌面安装包不内置 Codex、Claude Code、OpenCode 或 OMP 可执行文件，使用前请在工作电脑安装对应 Agent 并完成登录或凭据配置。详细配置与排查见 [使用与配置](docs/user-guide.md)。

### 从源码运行桌面端

需要 **Node.js 24+** 与 npm：

```bash
git clone https://github.com/ssshier/TokenFly.git
cd TokenFly
npm run setup
npm run desktop:dev
```

Codex、Claude Code 与 Pi 的适配器由项目依赖提供；OpenCode 和 [OMP](https://github.com/can1357/oh-my-pi) 调用本机安装的 CLI（`opencode acp` / `omp acp`）。

### 使用 CLI

```bash
npm ci
npm run tokenfly -- init --workspace /path/to/workspace
npm run tokenfly -- doctor

# 登录中继并加密保存账号（请先在当前 shell 中安全设置 RELAY_PASSWORD）
node apps/tokenfly/src/cli.ts relay login https://relay.example.com \
  --username you@example.com --password "$RELAY_PASSWORD"

# 启动执行核心，连接中继并输出配对二维码
npm run tokenfly -- start --pair
```

`relay login` 会将凭据加密保存至本机（`~/.tokenfly/relay-credentials.enc`），后续启动自动重连。请避免将明文密码直接写入命令行参数，以免留存在 shell 历史或进程列表中。

## 构建与部署

```bash
# 安装根目录与桌面端依赖
npm run setup

# 打包客户端
npm run package:mac              # macOS DMG / ZIP / .app（当前构建机架构）
npm run package:win              # Windows x64 NSIS 安装程序
npm run package:android          # Android Release APK（调试包用 package:android:debug）

# 部署自托管中继（双模式任选）
npm run deploy:relay:vps         # VPS Docker Compose + Caddy 构建并做 /healthz 探测
npm run deploy:relay:cf          # Cloudflare D1 迁移 + Workers/DO 部署
npm run relay:cf:dev             # 本地运行 Cloudflare Workers + D1 + DO 开发环境

# 统一发布流水线（校验 + 打包 + 产物汇总到 dist-release/ + 生成 SHA256SUMS.txt）
npm run release -- --target all
```

未配置 Apple 签名与公证时，macOS 产物采用本地临时签名（适合本机验证）；Android Release 未配置发行密钥库时自动回退至 debug 签名。完整参数与签名说明见 [开发、构建与测试](docs/development.md) 与 [认证中继与部署](docs/relay-development.md)。

## 开发与验证

```bash
# 一键全量校验（git diff --check + 核心/中继/桌面端类型检查与测试）
npm run verify

# 单项检查与测试
npm run typecheck:all            # 核心、中继与桌面端 TypeScript 类型检查
npm test                         # 核心与中继 Node 单元/集成测试
npm run test:relay               # 仅运行中继测试
npm run test:desktop             # 桌面端构建与 Electron 冒烟测试
npm run test:mac-package         # 端到端验证已打包的 macOS DMG

# 隔离配置下的 ACP 初始化冒烟测试（需要对应 Agent CLI/登录状态）
node scripts/smoke-acp.ts codex
node scripts/smoke-acp.ts opencode
node scripts/smoke-acp.ts pi
node scripts/smoke-acp.ts omp

# 重新生成 Android Lucide 图标与跨端应用图标 / 主题令牌
npm run icons:generate
npm run theme:generate
```

### 工作区结构

| 目录 / 包 | 职责 |
| --- | --- |
| `apps/desktop` | Electron + React 桌面工作台、工作区检视器、Diff / 文件预览与系统托盘 |
| `apps/tokenfly` | 本机执行核心、CLI（`init` / `doctor` / `relay` / `start`）与回环控制 API |
| `apps/relay` | 认证中继服务端与 Web 管理控制台（共享 `core/` + Node VPS 与 `cloudflare/` 适配层） |
| `android` | Kotlin + Jetpack Compose + Material 3 Android 客户端与仪器测试 |
| `packages/acp-client` | Agent Client Protocol（ACP）JSON-RPC 客户端传输层 |
| `packages/core` | 会话生命周期管理、Agent 适配器（`codex` / `claude` / `opencode` / `pi` / `omp`）、Skill 与媒体缩略图 |
| `packages/crypto` | `Noise_XX_25519_ChaChaPoly_SHA256` 握手、帧封装、密钥库与二维码配对授权 |
| `packages/protocol` | 共享 Agent 类型、历史分页协议、中继鉴权模型与端到端远程 RPC 协议 |
| `packages/relay-client` | P-256 签名中继客户端、0-RTT 鉴权、多房间复用与断线重连状态机 |
| `packages/storage` | SQLite WAL v2 AES-256-GCM 加密会话存储、墓碑记录与时间轴检索 |
| `packages/transport` | Trickle ICE WebRTC DataChannel 直连传输（`node-datachannel`） |
| `packages/workspace` | 安全工作区文件浏览、符号链接防护与 Git 状态/差异检查 |
| `packages/platform` | 跨平台系统适配（`darwin` / `win32` / `linux`）与桌面端更新器 |
| `packages/theme` | 统一设计令牌、配色体系与应用图标定义 |
| `deploy` | VPS（`Dockerfile`、`compose.yaml`、`Caddyfile`）与 Cloudflare（`wrangler.toml`、D1 迁移）部署模板 |
| `scripts` | 校验、打包、Android 构建、中继部署、发布、图标生成与冒烟测试脚本 |
| `tests` | Node 单元/集成测试与 Android 跨端互通测试夹具 |
| `experiments/noise-interop` | 独立的跨语言 Noise 协议互通研究实验 |

## 相关文档

- [docs/user-guide.md](docs/user-guide.md) — 桌面、CLI、手机配对、工作区与常见问题
- [docs/design-guidelines.md](docs/design-guidelines.md) — 字体与主题、侧栏、输入工具栏、弹出菜单与验收规范
- [docs/development.md](docs/development.md) — 环境要求、各平台构建、签名、Android 仪器测试与图标生成
- [docs/relay-development.md](docs/relay-development.md) — 中继账号、接口、VPS Docker 与 Cloudflare Workers/D1/DO 部署、升级与备份
- [docs/session-history-sync.md](docs/session-history-sync.md) — 会话历史同步协议、缓存、原生会话导入与实现边界
- [docs/api.md](docs/api.md) — 本地控制 API、手机端到端 RPC 协议与接口边界
- [docs/security.md](docs/security.md) — 密钥、凭据、权限边界、设备撤销与备份恢复
- [deploy/cloudflare/README.md](deploy/cloudflare/README.md) — Cloudflare Workers + D1 + Durable Objects 部署分步指南
- [experiments/noise-interop/README.md](experiments/noise-interop/README.md) — 独立的跨语言 Noise 互通实验

## 致谢

- 多 Agent 接入基于 **Agent Client Protocol（ACP）**。
- 代码与文件语法高亮基于 **Shiki**，界面图标基于 **Lucide**，Agent 品牌图标来自 **Magpie**。

## 许可证

TokenFly 采用 MIT 许可证授权，详见 [LICENSE](LICENSE)。
