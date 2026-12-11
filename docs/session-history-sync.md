# TokenFly 历史会话同步方案（v0.1 设计稿）

> 状态：方案设计稿（尚未修改现有历史存储格式或 ACP 导入行为）。  
> 适用范围：`packages/core/src/sessions.ts`、`packages/storage/src/encrypted-store.ts`、`packages/protocol/src/remote-rpc.ts`、`apps/tokenfly/src/relay-bridge.ts` 及 Android 客户端。

---

## 1. 背景与当前基线

当前 TokenFly 的会话历史具备以下基础能力：
- **Daemon 投影存储**：`EncryptedStore` 以应用层 AES-256-GCM 密文保存会话快照（`StoredSession`），重启后将中断的非终态回合标记为 `unknown`，已停止的旧会话标记为 `canAttemptResume`（配合 ACP `session/load`）。
- **单调投影修订号**：`SessionView.revision` 在每次快照更新时递增；Android `TokenFlyViewModel.refresh()` 以 `revision` 判断是否需要重新拉取完整 `sessions.get`。
- **能力边界**：首版中继（`apps/relay/src/authenticated.ts`）只转发不透明二进制帧，**不持久化消息或历史队列**；原生 Agent 历史（Codex CLI、OpenCode CLI、Pi Agent）各自保留在工作设备本机。

随着多设备重连、桌面端直接在 CLI 创建会话、以及长对话产生数百 MiB 历史日志，现有“全量返回 `SessionView` + 内存缓存”的模式会在以下场景遇到瓶颈：
1. **桌面原生历史未感知**：用户在电脑本地终端通过 `codex` / `opencode` / `pi` 启动或继续的会话，无法从手机端发现与导入。
2. **大历史全量拉取与 OOM 风险**：单次 `sessions.get` 返回完整 `timeline`，长会话容易突破 60 KiB Noise 帧拆分重组延迟或导致移动端列表卡顿。
3. **跨端同步缺口与僵尸会话**：手机离线期间会话发生更新、归档或删除时，缺少增量水位（cursor）和 tombstone 对账机制。

---

## 2. 核心设计原则

1. **写入权威分离**：
   - **Daemon** 是 TokenFly 会话投影、审批记录、操作幂等表与同步水位的唯一写入权威。
   - **Agent（ACP Server）** 是工作设备原生执行与原生历史的权威；TokenFly **只通过标准 ACP v1 接口（`session/list`、`session/load`、`session/resume`）按需读取与导入，不直接扫描或修改 Agent 私有数据库/内部文件**。
2. **中继零业务留存**：所有历史同步、分页和增量补齐请求均在端到端加密通道（WebRTC Direct 或认证中继）内直达 Daemon 本机，中继不参与历史补齐。
3. **草稿与阅读进度隔离**：重取快照、重建投影或换页加载时，Android 本地分表保存的草稿（`drafts`）、阅读锚点（`readingAnchors`）、置顶（`SessionPinStore`）和展开状态不得被覆盖。
4. **可诊断与有界降载**：保留最近可见窗口及待确认操作审计；当游标超出保留窗口时显式触发新代次（`projectionEpoch`）快照重置，不静默丢消息。

---

## 3. 原生历史发现与按需导入（ACP 侧）

针对工作设备本机已存在的 Agent 会话，Daemon 按 ACP 初始化握手返回的 `agentCapabilities.sessionCapabilities` 协商能力（不假设所有 Agent 行为一致）：

| 阶段 | ACP 能力依赖 | Daemon 动作 | 失败与降级策略 |
| --- | --- | --- | --- |
| **列举（Discover）** | `sessionCapabilities.list` | 调用 `session/list`（可按已注册 `workspace` 过滤），分页拉取远端会话摘要（`agentSessionId`、标题、更新时间、cwd） | Agent 未声明 `list` 时仅展示 TokenFly 已记录的会话，提示“该 Agent 暂不支持列出本机外部历史” |
| **校验（Filter）** | Daemon 已注册工作区白名单 | 仅展示位于已注册工作目录（`SessionManager.resolveWorkspace`）下的原生会话；路径逃逸或未注册目录拒绝导入 | 不向手机端暴露未注册目录路径细节 |
| **导入（Import / Load）** | `sessionCapabilities.load` 或 `resume` | 用户点击“导入到 TokenFly”或“恢复”时，在 Daemon 事务创建对应 `SessionView`，绑定 `nativeSessionId` 与 `projectionEpoch = 1`，回放 ACP `session/load` 更新块填充历史 | 回放期间只读展示“正在同步原生历史”；若加载中断标记 `historyTruncated = true` 并可重试 |
| **隔离（Safety）** | 不自动接管终端中正在运行的其他进程 | 对未知外部进程只做只读历史导入；仅在用户显式发送新提示时启动受控 ACP 会话 | 避免破坏用户桌面终端正在交互的进程 |

---

## 4. 增量同步与分页数据模型

### 4.1 Daemon SQLite 同步存储演进（`packages/storage`）

在当前加密快照基础上，将单条大 JSON 拆分为按修订号索引的加密记录（敏感正文、工具参数与附件索引均在 SQL 参数绑定前以主密钥 AES-GCM 加密，保留最小路由/排序元数据）：

- **`session_projections`**：`session_id`、`agent`、`workspace`、`native_session_id`、`title`、`status`、`archived`、`projection_epoch`（投影代次）、`revision`（当前水位）、`deleted_at`（tombstone 时间戳）。
- **`timeline_items`**：`(session_id, projection_epoch, sequence)` 联合主键，稳定 `item_id`、`kind`、`payload_ciphertext`、`byte_size`、`is_final`。
  - 稳定 ID 规则：优先保留 ACP 提供的 `itemId`；若 ACP 流式分片未提供稳定 ID，则由 Daemon 基于 `(agentSessionId, turnIndex, kind, localCounter)` 持久化映射生成，不随重连或重排改变。
- **`sync_events`（有界增量日志）**：`(session_id, projection_epoch, revision)`、`event_id`、`event_type`（`item.upsert` / `session.status` / `approval.updated` / `session.deleted`）、`ciphertext`、`created_at`。
  - 保留边界（`retained_from_revision`）：单会话保留最近 $N$ 条增量事件（默认 2,000 条或 16 MiB），超出后推进 `retained_from_revision` 并保留最新快照兜底。

### 4.2 远程 RPC 契约扩展（`packages/protocol/src/remote-rpc.ts`）

所有数值序列与游标在跨 Kotlin / TypeScript / SQLite 传输时统一使用**十进制字符串**（如 `"1042"`）避免精度截断：

1. **`sessions.list`（增强）**
   - 请求：`{ includeDeleted?: boolean, sinceRevision?: string, limit?: number }`
   - 响应：`{ sessions: SessionSummary[], tombstones: Array<{ id: string, deletedAt: number }> }`
   - 作用：重连后完成全清单对账，清除已在 Daemon 删除或清理的僵尸会话。
2. **`sessions.sync`（快照 + 增量入口）**
   - 请求：`{ sessionId: string, knownEpoch?: string, afterRevision?: string, pageSize?: number }`
   - 逻辑：
     - 若客户端未传 `afterRevision`、或 `knownEpoch !== currentEpoch`、或 `afterRevision < retainedFromRevision`：返回最新一页摘要快照（最多 **50 条** `timeline_items`，且单响应明文载荷受控在 **256 KiB** 以内）及 `hasMoreOlder: true`、`cursorBefore`、`projectionEpoch`、`revision`。
     - 若游标在保留窗口内：仅返回 `(afterRevision, currentRevision]` 的增量事件，与本地订阅建立原子衔接，不丢不重。
3. **`sessions.historyPage`（按需向上翻页）**
   - 请求：`{ sessionId: string, projectionEpoch: string, beforeSequence: string, limit?: number }`
   - 响应：`{ items: TimelineItem[], hasMore: boolean, nextBeforeSequence?: string }`
   - 作用：用户向上滚动阅读历史时按页（默认每页 50 条）加密分块拉取，避免大历史一次性载入内存。
4. **`agents.nativeSessions` & `sessions.importNative`**
   - 分别封装 ACP `session/list`（仅限已注册工作区）和 `session/load` 按需导入。

---

## 5. Android 客户端缓存与同步策略

1. **本地 Room 持久化分层**：
   - **远端投影表**（`CachedSessionEntity`、`CachedTimelineItemEntity`、`SyncCursorEntity`）：按 `(deviceId, sessionId)` 隔离存储；其中正文与工具详情以 `E2eeKeyStore` 包裹的数据密钥加密落盘，`allowBackup="false"` 禁止云备份。
   - **本地状态表**（草稿、阅读锚点、`SessionPinStore` 置顶集合、条目折叠状态）：独立于投影代次，收到 `ResetToSnapshot`（`projectionEpoch` 变更）时只重建投影表而不清空用户草稿。
2. **前后台恢复流程（对应需求场景与验收 R01/R09/R14）**：
   - App 回到前台或重新上线（WebRTC Direct / Encrypted Relay）后：
     1. 先建立订阅 / 事件流并记录当前待同步游标；
     2. 调用 `sessions.list(includeDeleted = true)` 核对列表与 tombstone；
     3. 对当前打开的会话优先同步未处理审批与最新增量 `sessions.sync`；
     4. 用户上滑到达顶部占位提示时才触发 `sessions.historyPage`，并在内存列表保持窗口化渲染，避免 Compose 长列表 OOM。
3. **多手机并发写入控制配合**：
   - 多台已配对手机可同时只读同步同一会话的历史快照与增量事件；写操作（发送提示、审批、取消、恢复原生历史）仍受 Daemon `controllerEpoch` 单控制者租约保护，避免多端同时导入或重复回复。

---

## 6. 分阶段实施路线与验收标准

| 阶段 | 交付内容 | 验收标准（对应发布清单） |
| --- | --- | --- |
| **Phase 1：增量游标与分页落库** | `EncryptedStore` 拆表迁移（SQLite WAL）、`sessions.sync`、`sessions.historyPage`、Android Room 缓存表与 50 条/页翻页 | **R07**（570 MiB 大历史不 OOM、仅按页加载）、**R14**（切换快照与事件衔接不丢不错） |
| **Phase 2：删除对账与恢复** | `tombstones` 清单对账、`projectionEpoch` 代次切换、Android 草稿/锚点与置顶状态保留 | **R01**（强杀进程/断网重连后草稿与位置完整恢复）、**R09**（远端删除后无僵尸会话与闪退） |
| **Phase 3：ACP 原生历史发现与导入** | `agents.nativeSessions` + `sessions.importNative`、工作区白名单过滤、OpenCode / Codex / Pi 真实适配矩阵验证 | 工作区外原生历史不可见；导入不打断其他终端正在运行的进程；断线后状态可诊断 |
