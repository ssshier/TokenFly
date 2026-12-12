# 接口与通信

TokenFly 有三个不同的接口边界：桌面应用使用本机控制 API，手机使用端到端加密 RPC，中继提供账号、端点登记和密文转发。本文是开发导航，字段校验和状态码以代码为准；中继接口另见 [认证中继与部署](relay-development.md)。

## 本机控制 API

执行核心默认只监听 `127.0.0.1`，端口默认为 8787；`--port 0` 可让系统分配端口。每次启动都会生成新的本地控制令牌，HTTP 请求使用 `Authorization: Bearer <token>`。本地 HTTP 的 Host、来源 IP 和 Origin 也会校验；桌面集成模式对允许的本地 Origin 开启 CORS。

桌面进程通过 `--json-ready --no-interactive` 读取一行包含端口和令牌的就绪事件。普通 CLI 启动也会输出控制令牌。它与中继账号会话、服务端管理员令牌和手机配对凭据不同，不要将其放到公开日志或作为远程认证方式。

常用路由见 [server.ts](../apps/tokenfly/src/server.ts)：

| 方法和路径 | 用途 |
| --- | --- |
| `GET /api/info` | 工作设备、工作区、Agent 与中继概览 |
| `GET /api/relay/status` | 中继与已连接设备状态 |
| `POST /api/relay/connect` | 使用 `url`、`username`、`password` 按需连接；可选 `publicUrl`、`save` |
| `POST /api/relay/disconnect` | 断开中继；`clearCredentials: true` 同时清除本机已保存凭据 |
| `POST /api/relay/reconnect` | 清除中继连接退避并检测当前连接，供唤醒等场景使用 |
| `POST /api/pairing/invite` | 生成配对 URI 和二维码数据；需先连接中继 |
| `GET /api/pairing/pending`；`POST /api/pairing/:id/accept`、`POST /api/pairing/:id/reject` | 查看及处理需要确认的配对请求 |
| `GET /api/clients`；`POST /api/clients/:id/revoke` | 列出或撤销已配对客户端 |
| `GET /api/workspaces`、`GET /api/workspaces/browse`；`POST /api/workspaces/register`、`POST /api/workspaces/remove` | 浏览和管理工作区 |
| `GET /api/agents/:agent/options` | 探测 Agent 的可用选项 |
| `GET /api/sessions`；`POST /api/sessions` | 会话列表与新建 |
| `GET /api/sessions/native`；`POST /api/sessions/import`、`POST /api/sessions/import-all` | 发现及导入原生会话 |
| `GET/PATCH/DELETE /api/sessions/:id` | 会话详情、元数据和删除 |
| `GET /api/sessions/:id/sync`、`GET /api/sessions/:id/history` | 当前投影增量/快照和更早历史页 |
| `POST /api/sessions/:id/prompt`、`POST /api/sessions/:id/cancel`、`POST /api/sessions/:id/force-stop`、`POST /api/sessions/:id/close`、`POST /api/sessions/:id/resume` | 提示、取消、终止、关闭和恢复 |
| `POST /api/sessions/:id/config`、`POST /api/sessions/:id/permission`、`POST /api/sessions/:id/approvals/:approvalId` | 运行配置、权限模式与审批 |
| `GET /api/workspace/files`、`GET /api/workspace/file`、`GET /api/workspace/diff` | 工作区目录、文件和 Git 差异 |

需要请求体的接口使用 JSON。`POST /api/sessions/:id/prompt` 需要 `operationId` 和 `text`，可带附件；创建会话也可提供 `operationId`。这些操作使用 ID 去重，结果未知时不应无条件使用新 ID 重试。桌面客户端示例见 [api.ts](../apps/desktop/src/renderer/api.ts)，本地 API 行为测试见 [server.test.ts](../tests/api/server.test.ts)。

`/api/events` 为本机 WebSocket 事件流，支持通过 Bearer 头或 `token` 查询参数认证，事件包括 `session.updated`、`pairing.pending` 和 `relay.updated`。查询参数可能出现在日志或诊断信息中，应像密码一样保护。

## 手机端到端 RPC

手机不会直接调用公网中继上的本机 HTTP API。配对和身份验证通过后，手机与工作电脑通过 Noise 加密通道交换 JSON RPC；中继或 WebRTC 只负责传输密文。协议版本和校验位于 [remote-rpc.ts](../packages/protocol/src/remote-rpc.ts)，分发逻辑位于 [relay-bridge.ts](../apps/tokenfly/src/relay-bridge.ts)。

请求结构示例：

```json
{
  "kind": "request",
  "requestId": "example_01",
  "method": "sessions.list",
  "params": { "sinceDeletedAt": 0 }
}
```

响应通过同一个 `requestId` 关联请求，包含 `ok` 和 `result`，失败时包含 `error.code`、`error.message`。服务端还可推送 `session.updated` 与 `transport.webrtcCandidate`（Trickle ICE 候选地址）事件。方法按功能分为：

- `system.hello`、`transport.webrtcConfig`、`transport.webrtcOffer`、`transport.webrtcCandidate`：设备信息与能力声明（如 `webrtc`、`trickleIce`）、ICE 服务器获取及直连协商（`webrtcOffer` 支持 `trickle` 与 `directOnly`）。
- `agents.options`、`workspaces.*`、`workspace.*`：Agent 配置、工作区与只读文件浏览。
- `sessions.*`：创建、删除、恢复、配置、原生历史导入和历史同步。
- `turns.prompt`、`turns.cancel`、`turns.forceStop`、`approvals.respond`：执行与审批。

并非所有方法的 HTTP 路径都与 RPC 方法名一一对应。历史分页字段、默认值及保留限制见 [会话历史与同步](session-history-sync.md)。这是一套项目内部协议；变更方法或字段时，应同时更新 Android、桌面调用方和对应测试。
