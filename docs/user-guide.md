# 使用与配置

本指南面向使用 TokenFly 的工作电脑和 Android 手机。自建中继时，先按 [认证中继与部署](relay-development.md) 创建服务和邮箱账号。

## 准备工作

- 工作电脑需要可运行相应 Agent，并已配置该 Agent 的登录状态或模型服务商凭据。Codex 和 Pi 的适配器随项目依赖或 macOS 安装包提供；macOS 安装包不包含 Codex 可执行文件，Codex、OpenCode 和 OMP 需在工作电脑自行安装。
- 手机需要 Android 8.0（API 26）或更新版本，以及能够访问中继的网络。
- 公网中继使用 HTTPS/WSS。普通用户使用中继**邮箱和密码**；服务端的管理员令牌不需要放在工作电脑或手机上。
- 工作电脑上的桌面应用或 CLI 必须保持运行，手机才能控制该电脑。系统休眠或网络中断时，连接可能暂时不可用。

## 桌面应用配对

1. 启动 TokenFly，打开「手机配对」。
2. 尚未连接中继时，填写中继地址、登录邮箱和密码；需要下次启动时自动连接可勾选「记住账号密码」。
3. 点击「连接中继并生成二维码」。如果已经连接，可直接生成新的二维码。
4. 在手机配对页使用相机扫码，或选择包含二维码的图片。新版一次扫码二维码会自动完成注册和配对。

二维码包含短期、一次性配对凭据，请勿发到公开群组；中继重启或二维码过期后重新生成。桌面配对窗口也可以查看已授权设备、断开中继或断开并清除已保存密码。已保存密码以明文 JSON 存放在本机受限权限文件中，详见 [安全与数据](security.md)。

## CLI 初始化与配对

在仓库根目录运行：

```sh
npm ci
npm run tokenfly -- init --workspace /absolute/path/to/workspace
npm run tokenfly -- config validate
npm run tokenfly -- doctor
```

默认配置文件是用户目录下的 `~/.tokenfly/config.toml`。已有配置时 `init` 不会覆盖；`--force` 会覆盖已有文件。工作目录必须存在，且应选择 Agent 可以访问的目录。

桌面与 CLI 默认指向同一个数据目录，但密钥来源可能不同：桌面首次初始化时可能使用系统加密保护的 `desktop-storage.key.enc`，CLI 不会自动解密该文件。如果 CLI 报存储密钥不匹配，不要删除原数据或生成新密钥覆盖它；可使用单独的 `--data-dir`，或在确认密钥来源后通过 `TOKENFLY_STORAGE_KEY` 指定正确密钥。若目录中已有 CLI 创建的 `storage.key`，桌面端会沿用该文件。

使用已有账号登录并保存中继凭据，例如在 bash 或 zsh 中：

```sh
printf 'Relay password: ' >&2
IFS= read -r -s RELAY_PASSWORD
printf '\n' >&2
node apps/tokenfly/src/cli.ts relay login https://relay.example.com \
  --username you@example.com --password "$RELAY_PASSWORD"
unset RELAY_PASSWORD

npm run tokenfly -- relay status
npm run tokenfly -- start --pair
```

读取密码时不回显，但当前实现仍将密码作为登录进程参数传递，其他有权限的本机用户可能在登录期间读取到它。这里直接运行 `node` 是为了避免 `npm run` 回显包含密码的完整命令；桌面登录界面也可以避免将密码写入 shell 命令历史。不要共享终端日志：执行核心会输出本地控制令牌，配对时也会显示二维码。

CLI 先启动本地服务，再在后台尝试中继登录；登录失败不会阻止本地服务启动。`--pair` 会在自动连接成功后生成二维码。运行期间可输入 `help`、`status`、`pair`、`sessions`、`clients`、`revoke <clientId>`、`workspaces`、`add-workspace <dir>` 或 `quit`。也可使用：

```text
relay connect <url> <email> <password> [--save]
relay disconnect [--clear]
```

交互式命令中的密码在终端可见，且不能包含空白；包含空格的密码请使用桌面登录或上面的 CLI 登录。`--save` 保存凭据，`--clear` 同时清除已保存凭据。`npm run tokenfly -- relay logout` 清除本机保存的中继凭据，不等同于撤销已经配对的手机或服务器上的设备。

不进入交互终端也可以管理设备与工作区：

```sh
npm run tokenfly -- clients list
npm run tokenfly -- clients revoke CLIENT_ID
npm run tokenfly -- workspaces list
npm run tokenfly -- workspaces add /absolute/path/to/another-workspace
npm run tokenfly -- workspaces remove /absolute/path/to/another-workspace
```

## 配置参考

可以先用 `npm run tokenfly -- config show` 查看脱敏后的配置。常用字段如下；示例只包含非秘密值：

```toml
workspace = "/absolute/path/to/workspace"
workspaces = []
port = 8787
max_sessions = 8
ephemeral = false

[relay]
url = "https://relay.example.com"
# public_url = "https://relay.example.com"

[webrtc]
# stun_urls = ["stun:stun.example.com:3478"]
# turn_urls = ["turns:turn.example.com:5349?transport=tcp"]
```

可用选项以 `npm run tokenfly -- --help` 和 [config.ts](../apps/tokenfly/src/config.ts) 为准。常用参数：

| 参数或变量 | 作用 |
| --- | --- |
| `--workspace <dir>` | 指定主工作区；重复传入可追加工作区 |
| `--workspaces <dir1,dir2>` | 追加工作区；也可在应用中浏览和注册 |
| `--port <0-65535>` | 本地回环 API 端口，默认 8787；0 表示自动分配 |
| `--max-sessions <1-32>` | 同时活跃的 Agent 进程上限，默认 8 |
| `--data-dir <dir>`、`TOKENFLY_DATA_DIR` | 指定持久化目录，默认 `~/.tokenfly` |
| `--ephemeral` | 仅在内存中运行，重启后不保留会话和身份 |
| `--relay <url>`、`TOKENFLY_RELAY_URL` | 中继地址；仅配置地址不会自动登录 |
| `--relay-username` / `--relay-password` | 随启动参数提供账号密码；也支持 `TOKENFLY_RELAY_USERNAME` / `TOKENFLY_RELAY_PASSWORD` |
| `--public-relay <url>`、`TOKENFLY_PUBLIC_RELAY_URL` | 当核心连接地址与手机访问地址不同时，指定二维码中公布的地址 |
| `TOKENFLY_CONFIG`、`--config <path>` | 指定配置文件；命令行参数优先 |
| `TOKENFLY_STORAGE_KEY` | 覆盖配置中的本地存储密钥；必须是 32 字节密钥的 Base64 编码 |

对于支持同一配置来源的选项，一般按命令行参数、环境变量、配置文件、内置默认值的顺序解析；并非每个选项都有对应环境变量。`--ephemeral` 适合临时测试，不适合需要保持配对或历史的日常使用。

### Agent 与网络

在新建会话时选择 **OMP**，TokenFly 将在工作电脑上运行 [`omp acp`](https://github.com/can1357/oh-my-pi/blob/main/docs/cli-reference.md)。OMP 和 Pi Agent 是独立选项。首次使用前运行 `omp` 并配置模型。手机端只需连接这台电脑。

OpenCode 默认通过 `opencode acp` 启动；如果桌面进程找不到可执行文件，可设置 `OPENCODE_BIN` 为绝对路径后重新启动桌面应用。执行核心会在常见用户 CLI 目录和 PATH 中查找 OpenCode。模型服务商的常用环境变量会传给 Agent；其他变量可通过 `TOKENFLY_FORWARD_ENV=VAR1,VAR2` 显式追加。`TOKENFLY_*` 变量不会透传给 Agent 子进程。

管理员可在中继控制台集中配置 STUN 和 TURN；工作电脑有本地 ICE 配置时优先使用本地配置。手机网络设置可选择自动、仅中继或仅直连（禁用 TURN，直连失败仍回退中继）。桌面应用监听系统休眠唤醒与锁屏解锁事件并主动探测恢复中继连接；手机在应用切回前台或网络切换时也会自动重连。

也可在工作电脑配置 `TOKENFLY_STUN_URLS` 和 `TOKENFLY_TURN_URLS`（多个地址用逗号分隔），或使用对应的 `[webrtc]` 字段。TURN 凭据选择下列一种，不可同时设置：

- `TOKENFLY_TURN_SECRET`：与 coturn 的共享密钥配合生成短期凭据；`TOKENFLY_TURN_TTL_SECONDS` 可设置有效期。
- `TOKENFLY_TURN_USERNAME` 和 `TOKENFLY_TURN_PASSWORD`：成对配置的静态凭据。

也可使用 `--ice-servers <json>` 或 `TOKENFLY_ICE_SERVERS` 提供静态 ICE 服务器列表。TURN 是另行部署的服务；直连失败时，在线的加密中继仍可用于转发。共享密钥和静态凭据都是敏感信息，不应提交到仓库。

### 桌面端输入栏与会话管理

**筛选会话**。侧栏顶部默认显示「全部 Agent」。点一个 Agent 可单独查看，再点其他 Agent 可多选。点「全部 Agent」或取消最后一项即可恢复。筛选同时作用于置顶、普通、归档会话和搜索结果，可与按目录分组一起使用。它不会改变当前会话或新建任务使用的 Agent。

**选择工作区**。点击输入栏的文件夹图标，可以从系统选择任意有权限访问的目录，也可以粘贴绝对路径或 `~/项目名` 后按回车。无需提前在设置中添加。已选择的目录自动记入工作区列表，可在「设置 → 工作区」移除。已有会话的目录保持不变，从中选择目录会用同一 Agent 打开新会话，发送时才创建任务。

**模型与思考**。点击发送按钮旁的模型胶囊，拖动滑块调整思考强度，松手生效。右上角的回转箭头可恢复打开菜单时的档位。点击模型名可换模型，模型较多时可以搜索。可选档位和快速模式取决于 Agent。任务运行中，发送按钮会变成方形停止按钮。

**设置**。点击侧栏底部的「设置」，或按 `⌘ ,`（Windows/Linux 为 `Ctrl ,`）。「通用」管理语言、开机启动和防休眠。主页右上角的月亮或太阳按钮可以一键切换深浅主题，并在本机记住选择。要恢复跟随系统，请打开「外观」并选择「跟随系统主题」。界面和代码分别使用系统字体和系统等宽字体，可在「外观」中单独调整字号。「工作区」管理目录和导入 CLI 会话。「诊断」可查看运行状态并复制诊断信息。按 Esc 返回会话。

手机配对入口位于右上角的二维码按钮。点击输入框的 `+` 可添加附件、浏览工作区、选择技能和调整其他 Agent 参数。窗口较窄时，部分选项也会移入此菜单。

**使用技能**。点击 `+ → 技能`，或输入 `/skills` 后按回车。在空白输入框开头键入 `$` 和关键词也可直接筛选。用方向键选择，按 Tab 或回车插入，再补充任务并发送。按 Esc 关闭列表。

列表来自当前工作区的 Agent 通过 ACP 上报的内容。Codex 使用 `$名称`，Pi 和 OMP 使用 `/skill:名称`，OpenCode 的技能和命令共用 `/名称`。安装技能后，可以在新会话的技能面板刷新。已打开的会话读取当前进程最近上报的列表。

**权限模式**。点击输入栏上的权限按钮查看说明并切换。默认模式逐次询问。自动批准要求工具提供操作详情并支持单次授权。只读模式阻止新任务并拒绝工具请求。完全访问会自动批准工具请求，优先选择始终允许。切换已打开会话的权限只影响该会话。

## 图片和文件

电脑和手机都要使用支持媒体传输的版本。配对方式和中继配置保持不变。

- 在输入框点 `+` 添加附件，桌面端也可以粘贴或拖放。每条消息最多 5 个文件，手机每个最多 20 MiB，桌面每个最多 100 MiB。大图片会保留原件，并在可解码时另生成适合 Agent 的预览。能否理解图片取决于 Agent 和模型。
- 在会话里点图片打开大图，点保存可取回原件。在电脑工作区生成图片后，可以让 Agent 在回复里写 `![架构图](docs/network.png)`。支持 PNG、JPEG、WebP、GIF 静态预览。路径以当前会话的工作区为准。外部网址不会自动加载。
- 在手机工作区选择图片，点开后双击或双指缩放。还原到初始倍率后可左右滑动切换同目录图片。可以复制路径，工作区与当前会话相同时也可以将路径加入草稿。Android 支持预览不超过 16 MiB 的 PDF，其他文档可保存后用本机应用打开。
- 手机上传因断网中断时，恢复连接后用原草稿和原附件重试。电脑核心仍在运行且暂存记录未过期时，已确认的前缀无需重传。取消上传会放弃当前未提交的暂存文件。已提交的附件保存在用户目录下的 `~/.tokenfly/uploads/<sessionId>/`，不会污染工作区目录。
- 工作电脑离线时，手机可显示已缓存的预览。未缓存的图片、原图和下载需要电脑在线。缺少结构化附件记录的旧会话仍显示原文件名。手动删除电脑上的附件会使原件无法下载。

## 手机设备与本地数据

「配对详情」显示连接状态、手机设备 ID、主机 ID、工作区，以及检测连接、浏览工作区和同步近期会话等操作。网络恢复或应用回到前台时，应用会尝试恢复合适的远程连接；主动断开后不会按同样方式自动连接。

- **移除配对**：从手机移除该电脑的配对，清除图片缓存，保留该主机的会话记录、置顶和别名，以便重新配对时恢复。
- **清空缓存**：清除该主机在手机上的会话与图片缓存、置顶和别名，不删除电脑上的原始会话。
- **清空本机数据**：断开连接、清除所有手机端配对与缓存并重置手机身份密钥。该操作不可恢复，且不会替代工作电脑或中继侧的设备撤销。

## 常见问题

| 现象 | 检查方式 |
| --- | --- |
| 扫码无法识别 | 在光线充足时放大二维码，或使用配对页的相册选择；必要时重新生成。终端模式还会生成清晰的二维码图片。 |
| 扫码后连接失败或提示 `Endpoint unavailable` | 确认工作电脑仍在线、中继地址可从手机访问、二维码未过期；检查中继账号下的设备是否已撤销。重新连接中继并生成新二维码后再试。 |
| 桌面显示无法连接中继 | 检查 HTTPS 地址、邮箱密码、服务器健康和 TLS 反向代理；中继暂不可用时，本机执行核心仍可启动。 |
| OMP 找不到或启动失败 | 在工作电脑运行 `omp --version` 和 `tokenfly doctor`。可用 `OMP_BIN` 指定 `omp` 的绝对路径。如果通过 Bun 安装，也要确保 `bun --version` 可用。桌面端会查找 `~/.bun/bin` 与 `~/.local/share/mise/installs/bun/latest/bin`。 |
| OpenCode 找不到或启动失败 | 检查工作电脑上的 `opencode`、登录状态和模型配置；GUI 环境可用 `OPENCODE_BIN` 指定绝对路径。 |
| 会话结果显示未知 | 可能在断线或进程退出时无法确认操作结果；先查看当前会话状态和已有输出，再决定是否重试，避免重复执行。 |
| 找不到原生会话 | 检查该 Agent 是否支持 ACP 历史列举和加载、工作区是否已注册，以及会话是否在近期活跃窗口内。 |

仍需定位问题时，可先执行 `npm run tokenfly -- doctor` 和 `npm run tokenfly -- config show`。分享输出前请检查并移除路径、账号信息、令牌、二维码和其他敏感数据。
