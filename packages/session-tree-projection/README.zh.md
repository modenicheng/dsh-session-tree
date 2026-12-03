# @modenicheng/dsh-session-tree-projection

`sessionTimeline` 投影单元（PLUGIN-SPLIT T6，FR-L3）。它在 harness 的
`ctx.sessionProjections` 注册表上注册一个 `ProjectionDefinition`，把会话日志
折叠成纯 JSON 状态，其客户端视图是按 `fromSeq` 升序排列的分段列表：

- `turn` — 一轮对话：轮次号、提示词首行（`userMessageSeq` / `userTextHead`）、
  工具结果文本体量，以及被剪枝替换掉的 `tool/result` seq（expand 的目标）；
- `compaction` — 一条压缩标记，携带被遮蔽的 surface 节点数；
- `branch-summary` — 一条注入的分支摘要（来自 fork 或模型自己写的
  `session_compact`），带 `generatedBy` 标签。

框架负责驱动折叠；本包不持有任何订阅。所有读取 `sessionTimeline` 键的客户端
（模型侧 `session_timeline` 工具、浏览器时间线视图）都通过注册表的
snapshot/observation 读面取 wire 值，绝不自己折叠事件（FR-L4）。

## 配置

| 字段             | 默认    | 作用                                      |
| ---------------- | ------- | ----------------------------------------- |
| `estimateTokens` | `false` | 给每个 turn 分段附上固定的 chars/4 估算。 |

## 契约说明

- 对折叠不读取的事件，`apply` 返回**同一个状态引用**——投影驱动的零开销契约。
- 发生在开放轮次内部的压缩是嵌套的：turn 分段的 `[fromSeq, toSeq]` 日志区间
  包住压缩标记。分段列表始终按 `fromSeq` 升序。
- 投影状态是纯 JSON，`stateVersion: 1`；持久化投影缓存经 schema 校验后用它
  作为折叠种子。
