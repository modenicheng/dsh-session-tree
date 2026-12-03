# @modenicheng/dsh-tool-session-tree

会话树上的模型工具（PLUGIN-SPLIT T7，FR-A1–A4）：

- **`session_tree()`** — 当前会话的祖先链、直接子分支（切点、原因、孤儿
  标记）与命名检查点。
- **`session_checkpoint({ name, seq? })`** — 给当前会话的某个位置命名。位置
  默认取最近的 `tool/result` 或 `assistant/message` seq（FR-L2）。
- **`session_compact({ target, summary, backup_checkpoint?, tail?,
  start?, prompt? })`** — 压缩会话：经 `ctx.sessionTreeFork.fork` 在
  `target`（检查点名、数字 seq 或 `root`）处分叉出子会话（`tail: 'discard'`），
  再把模型自己写的 `summary` 以
  `branchSummarySource({..., generatedBy: 'model'})` 注入子会话的
  `<branch-summary>` 消息（FR-S4）——与 fork 自带摘要器走同一条消息路径
  （FR-S3）。`backup_checkpoint` 经 fork 自带的 label 选项给切点命名。
  `start` + `prompt` 会启动子会话，**仅当行的 `allowStart` 为 true**
  （默认 false）。

## 工具不能做的事

agent 只能**创建**分支，不能把自己的会话切换到另一条分支；三个工具都不接受
session-id 参数：每个工具只读调用方自己的会话及其谱系（FR-A4），compact 的
分叉目标固定为 `exec.agent.session.id`。

## 配置

| 字段               | 默认    | 作用                                                   |
| ------------------ | ------- | ------------------------------------------------------ |
| `allowStart`       | `false` | 是否允许 `session_compact` 用 `prompt` 启动子会话。    |
| `rateLimitPerTurn` | `3`     | 每轮允许的变更类调用（`checkpoint` + `compact`）次数。 |

工具的注册方式与 `dsh-tool-session-query` 相同：每个定义在 `ctx.tools` 上做
一次 profile 级注册，对所有 agent 作用域可见；调用方 agent 在每次调用时经
`exec.agent` 解析。
