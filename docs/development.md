# 开发、构建与测试

## 环境与依赖

| 组件 | 要求或位置 |
| --- | --- |
| 执行核心和中继 | Node.js 24+；依赖定义在仓库根目录 |
| 桌面端 | Electron、React、electron-vite；依赖独立定义在 `apps/desktop` |
| Android | JDK 17+、Android SDK Platform 37、项目 Gradle Wrapper；`minSdk` 26，`targetSdk` 35 |
| Agent | Codex 和 Pi 的 ACP 适配器由根目录依赖提供。OpenCode 和 OMP 分别调用本机的 `opencode acp` 和 `omp acp`。 |
| 真实 Agent 请求 | 需要对应服务商登录或密钥，可能产生网络请求和费用 |

从仓库根目录安装依赖（可使用快捷脚本 `npm run setup`）：

```sh
npm run setup
# 等价于：
# npm ci && npm --prefix apps/desktop ci
```

## 统一工程脚本速查

仓库根目录 `package.json` 与 `scripts/` 目录封装了日常研发、测试、打包、部署与发布入口：

| 命令 | 说明 |
| --- | --- |
| `npm run setup` | 安装根目录与 `apps/desktop` 依赖 |
| `npm run verify` | 运行 `scripts/verify.sh`：`git diff --check` + 核心/中继/桌面端 `typecheck` 与测试；支持 `--skip-desktop`、`--with-mac-package`、`--with-android` |
| `npm run typecheck:all` | 并行/依次检查核心、中继与桌面端 TypeScript 类型 |
| `npm run test:all` | 运行核心、中继测试与桌面端冒烟测试 |
| `npm run test:relay` | 仅运行中继相关测试（`tests/relay-*.test.ts`） |
| `npm run test:desktop` | 运行桌面端冒烟测试 |
| `npm run test:mac-package` | 验证已打包的 macOS DMG |
| `npm run build:desktop` | 构建桌面端渲染与主进程产物 |
| `npm run package:mac` / `package:win` / `package:linux` | 打包桌面客户端安装包 |
| `npm run package:android` / `package:android:debug` | 调用 `scripts/build-android.sh` 构建 Android Release / Debug APK（macOS 下未设 `JAVA_HOME` 时自动探测 Android Studio JBR） |
| `npm run package:relay:docker` | 构建中继生产 Docker 镜像（`deploy/Dockerfile`） |
| `npm run relay:cf:dev` | 使用 Wrangler 启动本地 Cloudflare Workers + D1 + DO 中继开发环境 |
| `npm run relay:cf:migrate:local` / `relay:cf:migrate:remote` | 执行 `deploy/cloudflare/migrations/` 中的 D1 数据库迁移 |
| `npm run deploy:relay:vps` | 调用 `scripts/deploy-relay-vps.sh` 校验 `deploy/.env`、执行 Docker Compose 构建部署并探测 `/healthz`（支持 `--build-only`、`--no-deps`、`--skip-health`、`--dry-run`） |
| `npm run deploy:relay:cf` | 调用 `scripts/deploy-relay-cf.sh` 检查 `database_id`、执行 D1 迁移并部署到 Cloudflare Workers（支持 `--skip-migrate`、`--local`、`--dry-run`） |
| `npm run release -- --target <target>` | 调用 `scripts/release.sh` 执行发布前校验、构建目标（`mac`、`android`、`relay-docker`、`relay-cf`、`all`）、归集产物到 `dist-release/` 并生成 `SHA256SUMS.txt`（支持 `--out-dir`、`--skip-tests`、`--dry-run`） |

媒体缩略图由 `sharp` 在工作电脑上生成。安装包测试会用随包提供的 Node 运行时实际编码、解码 WebP。打包 macOS 时，根目录依赖必须包含当前架构的可选原生依赖，不要使用 `--omit=optional`。锁文件分别是根目录和 `apps/desktop` 下的 `package-lock.json`。

## 执行核心与中继

```sh
npm run typecheck
npm test
npm run tokenfly -- --help
npm run tokenfly -- doctor
```

需要测试可丢弃的本地核心时，可在临时工作目录中使用 `--ephemeral --port 0`。默认运行的本地 API 只监听回环地址；`--json-ready --no-interactive` 供桌面进程集成，并会输出含本地控制令牌的就绪事件，不应公开日志。

隔离配置下的真实 ACP 初始化测试不会发送提示，但需要对应 Agent 可执行文件：

```sh
node scripts/smoke-acp.ts codex
node scripts/smoke-acp.ts opencode
node scripts/smoke-acp.ts pi
node scripts/smoke-acp.ts omp
```

该脚本在临时目录中启动 Agent；隔离配置缺少登录状态时可能只完成初始化。执行核心和测试脚本支持通过 `OPENCODE_BIN` 和 `OMP_BIN` 指定 CLI 路径。测试脚本还会优先读取 `TOKENFLY_OPENCODE_BIN`。涉及真实会话或模型请求的 [test-real-session.ts](../scripts/test-real-session.ts) 会访问实际 Agent，应先检查其参数、登录状态和费用。

## 桌面端

```sh
npm --prefix apps/desktop run dev
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run build
npm --prefix apps/desktop run test:smoke
```

桌面应用启动独立的本地执行核心，默认使用 `~/.tokenfly`。未找到配置文件时，桌面启动会使用当前用户目录作为初始工作区。它也支持 `TOKENFLY_CONFIG`、`TOKENFLY_DATA_DIR`、`TOKENFLY_CORE_ENTRY` 和 `TOKENFLY_NODE_BIN` 覆盖；排查时请注意是否与 CLI 指向同一份数据，以及 [桌面和 CLI 的密钥来源差异](user-guide.md#cli-初始化与配对)。

### macOS 安装包

在目标架构的 macOS 机器上，使用相同架构的 Node.js 24+ 执行：

```sh
npm run typecheck
npm --prefix apps/desktop run dist:mac
npm --prefix apps/desktop run test:mac-package
```

默认产物在 `apps/desktop/dist/`，包括 DMG、ZIP 和解包后的 `mac-<arch>/TokenFly.app`。`test:mac-package` 默认验证当前架构的 DMG；要验证其他输出目录，可传入 DMG 路径：

```sh
npm --prefix apps/desktop run test:mac-package -- /absolute/path/to/TokenFly.dmg
```

打包脚本会检查架构，复制精简后的核心生产依赖、Codex/Pi 适配器和本平台原生依赖，并复用 Electron 内置的 Node.js 运行时。安装包不包含 Codex、OpenCode 或 OMP 可执行文件，使用时需在工作电脑自行安装。Electron 的加密实现缺少 ChaCha20-Poly1305 时，Noise 协议使用兼容实现，保持手机协议不变。安装包测试在隔离目录验证内置运行时、本地会话、中继登录、扫码加密配对及核心重启恢复。没有配置 Apple 签名和公证时，不应将产物视为已完成正式分发。

### Windows 安装包

在 Windows x64 上使用 x64 版 Node.js 24+，按上文安装依赖后，在仓库根目录运行 `npm run package:win`。保留 npm 可选依赖，打包脚本会检查并复制本平台的 Sharp 和 WebRTC 原生模块。

安装程序位于 `apps/desktop/dist/TokenFly Setup <版本>.exe`。也可直接运行 `apps/desktop/dist/win-unpacked/TokenFly.exe`，移动时需保留整个 `win-unpacked` 目录。应用复用 Electron 内置的 Node.js，使用 Codex、OpenCode 或 OMP 时仍需单独安装相应的命令行工具。

Linux 的 `dist:linux` 入口尚未包含上述核心依赖打包步骤。

## Android

在 `android/` 目录执行；Android Studio 自带 JBR 时也可将 `JAVA_HOME` 指向该 JBR：

```sh
cd android
./gradlew :app:assembleDebug :app:assembleRelease
./gradlew :app:assembleDebugAndroidTest
```

产物分别位于 `app/build/outputs/apk/debug/` 和 `app/build/outputs/apk/release/`。Debug 包提供本机开发连接；Release 包不提供该入口。Debug 网络安全配置只对 `127.0.0.1` 和模拟器宿主地址 `10.0.2.2` 放行明文测试连接。

安装到已授权的 USB 设备或模拟器：

```sh
adb devices -l
adb -s DEVICE_SERIAL install -r app/build/outputs/apk/release/app-release.apk
```

`-r` 尝试保留已安装应用的数据；如果签名不一致，Android 会拒绝覆盖安装。不要为了安装而直接卸载旧应用：卸载会清除其本地数据和配对信息。

Release 未配置正式签名时回退到本机 debug 签名。需要发行签名时，在构建前通过安全方式设置 `TOKENFLY_RELEASE_STORE_FILE`、`TOKENFLY_RELEASE_STORE_PASSWORD`、`TOKENFLY_RELEASE_KEY_ALIAS` 和 `TOKENFLY_RELEASE_KEY_PASSWORD`。不要提交或分享密钥库及密码；不同签名的包不能直接覆盖更新。

### Android 仪器测试

先启动并解锁模拟器，或连接已授权的测试手机。仅运行不依赖外部夹具的界面与紧凑布局测试：

```sh
cd android
./gradlew :app:connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=com.tokenfly.app.UiRenderingTest,com.tokenfly.app.CompactLocalizationTest
```

也可以先构建测试包，再通过 ADB 执行单个测试类：

```sh
./gradlew :app:assembleDebug :app:assembleDebugAndroidTest
adb -s DEVICE_SERIAL install -r app/build/outputs/apk/debug/app-debug.apk
adb -s DEVICE_SERIAL install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s DEVICE_SERIAL shell am instrument -w -r \
  -e class com.tokenfly.app.UiRenderingTest \
  com.tokenfly.app.test/androidx.test.runner.AndroidJUnitRunner
```

以仪器输出中的 `OK (... tests)` 或测试报告为准；仅看到 ADB 进程退出并不代表全部测试通过。执行完整 Android 仪器测试前，需要为下列测试分别启动对应的**本机测试夹具**：

| 测试 | 在仓库根目录启动 | 默认本机端口 |
| --- | --- | --- |
| `MediaRenderingTest` | `node tests/fixtures/android-demo.ts` | 8787 |
| `ConnectionRecoveryTest`、`RelayE2eeEndToEndTest` | `node tests/fixtures/relay-daemon-android.ts` | 8792、8793 |
| `RelayIdentityInteropTest` | `node tests/fixtures/relay-android.ts` | 8789 |
| `E2eePairingInteropTest` | `node tests/fixtures/e2ee-pairing-android.ts` | 18790、18791 |
| `NoiseInteropTest` | 见 [Noise 实验](../experiments/noise-interop/README.md) | 18789 |

这些夹具使用公开测试数据，只用于开发。表中大部分测试通过模拟器的 `10.0.2.2` 访问宿主机，不应将其当作公网服务；真机连接与端口转发需要按测试类的实际地址另行配置。`ConnectionRecoveryTest` 中的本机开发连接测试自行启动临时健康检查服务，不需要 `android-demo.ts`。该演示夹具可单独用于手动界面验证，默认监听本机 8787 端口。测试完成后停止夹具进程。

## 图标与资源

Agent 品牌图标来自 [Magpie](https://github.com/yetone/magpie/tree/main/site/public/icons)。桌面端使用 `apps/desktop/src/renderer/assets/agents/` 中的 SVG，Android 使用 `res/drawable/agent_*.xml` 中的对应矢量资源。更换图标时同步更新两端，保留 Codex 的渐变、Claude 的品牌色（`#D97757`）和其他图标的主题色适配。

Android 通用控件使用固定版本的 [Lucide 图标](https://lucide.dev/icons/)。在 [generate-lucide-icons.mjs](../scripts/generate-lucide-icons.mjs) 中维护语义映射后，执行：

```sh
npm run icons:generate
npm run app-icon:generate
```

前者生成 Android 图标代码及矢量资源；后者从统一路径和主题色生成应用图标资源。中继 Web 控制台（`apps/relay/src/console-ui.ts`）的头部图标和 `/favicon.svg`、`/favicon.ico` 与桌面端图标保持一致。修改图标后检查生成文件并将相关源文件与资源一并提交，应用运行时不需要联网下载图标。

## 本地化与提交

Android 的默认字符串位于 `android/app/src/main/res/values/`，中文、日文和韩文分别位于 `values-zh/`、`values-ja/`、`values-ko/`；桌面翻译集中在 [i18n.ts](../apps/desktop/src/renderer/i18n.ts)。新增或修改文案时，请同步检查各语言资源、格式参数与界面空间。翻译以语义准确、自然易读为准，不必逐字对应；按钮和窄屏文本可以适当精简。

涉及界面文本或排版时，运行 `UiRenderingTest`、`CompactLocalizationTest` 和相应的 `LocalizationTest`。提交前检查 `git diff --check`、生成资源和测试结果；不要把个人配置、密码、令牌、密钥库、数据库或构建产物加入提交。
