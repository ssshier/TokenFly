# TokenFly

TokenFly 让你在桌面或 Android 设备上使用工作电脑里的 Coding Agent。桌面应用和 `tokenfly` CLI 启动本机执行核心；手机通过中继完成配对，并在网络条件允许时升级到 WebRTC 直连。会话内容在设备之间端到端加密。

## 能做什么

- 在同一界面创建和管理 Codex CLI、OpenCode、Pi Agent 和 OMP（Oh My Pi）会话，查看流式回复、思考过程、工具调用和权限请求。
- 扫码连接 Android，浏览工作区与 Git 变更、发送附件、管理配对设备；支持 0-RTT 中继鉴权、主机单连接多房间复用、Trickle ICE 直连升级与休眠/断线快速恢复。
- 按 Agent 或目录分组会话，置顶、归档、同步近期原生会话，并按需加载较早的历史。
- 桌面端渲染 Markdown 和代码高亮，支持复制代码、查看工作区文件、深浅主题，以及与移动端对齐的 `+` 操作菜单和单行自适应输入工具栏。
- 自托管中继提供邮箱账号、设备管理、ICE/STUN/TURN 配置、健康检查和 Web 控制台；中继转发密文，不解密会话内容。

Agent 在工作电脑的系统用户权限下执行任务；TokenFly 的工作区限制不是操作系统沙箱。使用前请阅读 [安全与数据](docs/security.md)。

## 开始使用

### 桌面端连接手机

准备好一个可访问的认证中继地址和**普通账号**后：

1. 在工作电脑启动 TokenFly 桌面应用，打开「手机配对」。
2. 输入中继地址、邮箱和密码，选择是否记住账号，然后连接并生成二维码。
3. 在 Android 上扫码，或从相册选择二维码图片，即可完成配对。二维码短期有效，请只在可信环境展示。

桌面端首次启动会启动本机执行核心；没有保存中继账号时，本地使用不需要连接中继。中继管理员令牌属于服务端配置，工作电脑和手机不需要填写。配对、重连与故障排查见 [使用与配置](docs/user-guide.md)。

macOS 安装包不内置 Codex、OpenCode 或 OMP 可执行文件。使用前请在工作电脑安装相应 Agent 并完成登录或配置凭据。

### 从源码运行桌面端

需要 Node.js 24+ 和 npm：

```sh
git clone https://github.com/ssshier/TokenFly.git
cd TokenFly
npm ci
npm --prefix apps/desktop ci
npm --prefix apps/desktop run dev
```

Codex 和 Pi 的适配器由项目依赖提供。OpenCode 和 [OMP](https://github.com/can1357/oh-my-pi) 使用本机安装的 CLI。使用具体模型前，还需在工作电脑配置对应 Agent 的登录或服务商凭据。

### 使用 CLI

```sh
npm ci
npm run tokenfly -- init --workspace /path/to/workspace
npm run tokenfly -- doctor

# 登录中继后保存账号；先在当前 shell 安全地设置 RELAY_PASSWORD。
node apps/tokenfly/src/cli.ts relay login https://relay.example.com \
  --username you@example.com --password "$RELAY_PASSWORD"

# 启动执行核心，连接中继后生成配对二维码
npm run tokenfly -- start --pair
```

`relay login` 将凭据保存到本机；后续启动时会尝试自动连接。密码通过命令行参数传入时，可能被本机进程列表读取，请避免将明文密码写入 shell 历史。CLI 选项、交互命令和配置文件见 [使用与配置](docs/user-guide.md)。

## 构建与测试

```sh
# 执行核心与中继
npm run typecheck
npm test

# 桌面端
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run test:smoke

# Android：需要 JDK 17+、Android SDK 37 和 Gradle Wrapper
cd android
./gradlew :app:assembleDebug :app:assembleRelease
```

macOS 安装包、Android 签名、模拟器仪器测试及测试专用中继的完整步骤见 [开发、构建与测试](docs/development.md)。macOS 自包含打包目前仅针对构建机对应架构；未配置 Apple 签名和公证时，生成包适合本机验证。Android Release 未配置发行密钥时使用 debug 签名。

## 文档

| 文档 | 内容 |
| --- | --- |
| [使用与配置](docs/user-guide.md) | 桌面、CLI、手机配对、工作区、常见问题 |
| [桌面端设计规范](docs/design-guidelines.md) | 字体与主题、选择框留白、侧栏、输入区、弹出菜单和验收方法 |
| [开发、构建与测试](docs/development.md) | 环境要求、各平台构建、签名、自动化与图标 |
| [认证中继与部署](docs/relay-development.md) | 账号、接口、Docker Compose、反向代理和升级备份 |
| [会话历史与同步](docs/session-history-sync.md) | 当前同步协议、缓存、导入和实现边界 |
| [接口与通信](docs/api.md) | 本地控制 API、手机端到端 RPC 与接口边界 |
| [安全与数据](docs/security.md) | 密钥、凭据、权限、撤销与备份注意事项 |
| [Noise 互通实验](experiments/noise-interop/README.md) | 独立的跨语言研究实验 |

## 项目结构

```text
apps/desktop/       Electron 桌面应用
apps/tokenfly/      本机执行核心、CLI 与本地控制 API
apps/relay/         认证中继和 Web 管理控制台
android/            Kotlin / Jetpack Compose Android 客户端
packages/           ACP、会话、加密、协议、存储、传输和工作区模块
deploy/             中继 Docker Compose 与 Caddy 模板
docs/               使用、开发、部署和同步说明
tests/              Node 测试与 Android 互通测试夹具
```
