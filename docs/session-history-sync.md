# 会话历史与同步

本文描述当前实现，适合排查会话导入、断线恢复与历史分页。代码入口包括 [sessions.ts](../packages/core/src/sessions.ts)、[encrypted-store.ts](../packages/storage/src/encrypted-store.ts)、[remote-rpc.ts](../packages/protocol/src/remote-rpc.ts) 和 Android 的 [SessionCacheStore.kt](../android/app/src/main/java/com/tokenfly/app/SessionCacheStore.kt)。

## 数据在哪里

工作电脑的执行核心是 TokenFly 会话投影的权威来源；Agent 自身的原生会话由各 Agent 管理。认证中继只转发端到端密文，不提供历史消息队列。

持久化模式下，执行核心将每个会话的完整投影、Agent 会话 ID 和操作记录序列化后，以 AES-256-GCM 加密为 SQLite 快照。数据库还保留会话 ID、更新时间、删除标记等索引元数据；加密不意味着整个 SQLite 文件的每个字段都被隐藏。重启后，无法确认结果的中断回合会被标为 `unknown`，不会自动重放提示。

当前实现使用加密快照和内存中的会话投影，**不是**按消息拆分的 SQLite 时间线表或持久化事件日志。长输出会受到上限约束：时间线最多保留约 2,000 项及约 1,048,576 个 JavaScript 字符长度单位，单项文本分片上限为 64 × 1024 个字符长度单位；发生截断时设置 `historyTruncated`。这些限制不是对超大原生历史无损导入的承诺。

## 回合状态和耗时

桌面与 Android 复用核心的会话状态和时间线。运行时根据最近的 Agent 事件显示思考、工具使用或一般处理状态，审批和停止状态优先。思考摘要仅来自 Agent 返回的事件。

核心在分发提示时开始计时，收到明确的结束原因后将 `runId`、`startedAt`、`endedAt` 和 `durationMs` 写入结束通知的 `params`。时间以毫秒计，包含等待审批的时间。这些参数沿用通知的字符串格式。客户端只将成功的 `turn.end` 显示为耗时，按 `promptSequence < sequence < answerSequence` 折叠中间步骤。最后一组连续的回复分片和附件保留在外，加载更早的历史页后按同一范围重新分组。取消、失败、没有计时信息的旧记录和导入历史保留原有提示。

## 列表、增量和历史页

手机与工作电脑之间使用端到端加密 RPC。主要方法如下：

| 方法 | 请求要点 | 当前行为 |
| --- | --- | --- |
| `sessions.list` | 可选 `sinceDeletedAt`，为毫秒时间戳数字 | 返回会话摘要、之后的删除标记、保留天数和服务器时间 |
| `sessions.sync` | `sessionId`，可选数字类型的 `knownEpoch`、`afterRevision`、`pageSize` | 条件满足时返回 `delta`，否则返回最新窗口 `snapshot`；同时返回会话摘要、配置和审批 |
| `sessions.historyPage` | `sessionId`、数字类型的 `projectionEpoch`、`beforeSequence`，可选 `limit` | 返回指定序号之前的一页；代次不一致时要求重新同步 |
| `sessions.get` | `sessionId` | 返回完整当前投影，调用方应考虑载荷大小 |

分页默认 50 项，允许 1–100 项。实现按文本 UTF-8 大小估算约 256 KiB 的页面上限，并允许至少返回一项；它不是对完整 JSON 序列化大小的严格上限。具体字段和参数校验以 [协议代码](../packages/protocol/src/remote-rpc.ts) 为准，版本号、修订号和游标当前都是 JSON 数字，而非十进制字符串。

增量同步检查投影代次、客户端水位和仍保留的历史范围，再筛选序号较新的时间线项；如果不满足条件或增量过大，回退为最新窗口快照。增量结果不是完整审计日志，也不保证恢复已被截断的内容。

默认保留最近 30 天活跃的会话。处于 `idle` 或 `failed`、无活跃回合且无待处理审批的旧会话会被清理并生成删除标记；正在运行、等待审批或结果未知的会话不会仅因时间过期而按同样条件清理。删除标记也有保留窗口，长期离线的客户端应以重新获取的会话列表和快照为准。

## 原生历史发现与导入

用户在桌面或手机请求同步近期会话时，执行核心会向 Agent 协商 ACP 能力：

1. 对支持 `session/list` 的 Agent，按已注册工作区查询并筛选近期活跃、带可解析更新时间的原生会话。
2. 忽略工作区之外、超过活跃窗口或缺少有效更新时间的结果；不可用的 Agent 会在发现结果中标记。
3. 按需通过 Agent 的 `session/load` 导入；已经导入过的原生会话会被识别，避免重复创建。
4. 批量导入每次最多尝试 30 个尚未导入的候选；批量导入的会话会停放，避免占满活跃进程槽位。

能否列出、加载或恢复原生历史取决于具体 Agent 的 ACP 能力和本机认证配置；不要假定所有版本行为一致。导入通过 Agent 的协议读取，不需要直接修改其私有历史数据库。

## Android 缓存与阅读位置

Android 按本机或远程主机作用域保存加密缓存，缓存文件位于应用的 `noBackupFilesDir`，密钥由 Android Keystore 管理。当前缓存最多保留 100 个会话，每个会话最多序列化最近 200 个时间线项；已保存的投影可能少于工作电脑保留的完整窗口，联网后按需同步。

客户端使用会话摘要和删除标记对账，对当前会话同步快照或增量，合并相同 ID 的时间线项，并在用户请求时加载更早一页。前台和网络恢复时会尝试重新连接及刷新。

手机置顶、分组方式和设备别名由本地偏好存储；草稿、阅读锚点和展开状态保存在当前应用状态中，并非本文所述的持久化消息表。返回同一会话时，停留在底部会跟随最新消息；主动向上阅读时会保留当前阅读位置。不要将这些内存状态视作强制结束应用后一定可恢复的数据。

设备详情中的「移除配对」保留对应主机的本地缓存和别名；「清空缓存」只清理手机上该主机的缓存、置顶与别名；「清空本机数据」重置所有本地配对、缓存和手机身份。它们不删除工作电脑上的原始会话。

## 验证与限制

- `npm test` 中的 [session-sync.test.ts](../tests/core/session-sync.test.ts) 覆盖保留窗口、增量、分页、删除标记和原生历史导入；其他核心测试覆盖操作去重与重启恢复。
- Android 的 [UiRenderingTest.kt](../android/app/src/androidTest/java/com/tokenfly/app/UiRenderingTest.kt) 覆盖底部跟随、返回会话和主动阅读历史；[ConnectionRecoveryTest.kt](../android/app/src/androidTest/java/com/tokenfly/app/ConnectionRecoveryTest.kt) 覆盖配对和连接恢复。运行方式见 [开发、构建与测试](development.md)。
- 大会话可能因上述内存和投影上限被截断；不同 Agent 的原生历史能力、网络状态和版本也会影响可恢复内容。同步机制不替代工作电脑的数据备份。
