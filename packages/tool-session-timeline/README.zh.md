# @modenicheng/dsh-tool-session-timeline

一个模型工具 `session_timeline`（PLUGIN-SPLIT T11，FR-A6）：

```
session_timeline({ verbose?, expandSeq?, expandCallId?, scope?, limit? })
```

- **结构**来自 `sessionTimeline` 投影单元，经
  `ctx.sessionProjections.snapshot(agent.session, ['sessionTimeline'])` 读取——
  工具自己绝不折叠事件（FR-L4）。
- **原文**来自 `ctx.sessionQuery.readEvent`；压缩与剪枝只是遮蔽 surface 节点，
  日志里保留完整原事件，`expandSeq`（或 `expandCallId`）原样取回。
- **标签**来自 `ctx.sessionTree`（可选）。**`scope: 'tree'`** 额外给出兄弟分支
  的切点与标题；每个兄弟先过 `dsh-tool-session-query` 的授权规则（经
  `filterSessions` 校验调用方 cwd）再渲染；缺少 `ctx.sessionQuery` 或
  `ctx.sessionTree` 时降级为 `'lineage'`。
- **体积**不在本包截断——输出大小由 `dsh-spill-policy` 决定，与
  `dsh-tool-session-query` 一致。

输出是紧凑文本：

```
#turn N [user→assistant] ~12.3k chars of tool results · prompt: "…"
  ▸ pruned: seq 412 (use expandSeq=412)
▣ compaction @seq 380 (shadowed 24 nodes)
▤ branch-summary (model) @seq 512
● label: auth-done @seq 295
⇄ sibling: <标题> cut @seq 19
```

## 配置

| 字段             | 默认    | 作用                               |
| ---------------- | ------- | ---------------------------------- |
| `maxSegments`    | `80`    | 超出上限的最旧分段折叠成一条提示。 |
| `showToolNames`  | `true`  | 展开 `tool/result` 时解析工具名。  |
| `estimateTokens` | `false` | 透传投影行的估算开关。             |

## 授权（FR-A4）

时间线按构造只读调用方自己的会话；`scope: 'tree'` 新增的兄弟先过 cwd 规则，
未通过的一律省略。
