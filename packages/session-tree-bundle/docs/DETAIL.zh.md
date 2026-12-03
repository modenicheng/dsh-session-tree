<picture>
  <source media="(prefers-color-scheme: dark)" srcset="icon.svg">
  <img src="icon.svg" alt="用树形分叉表示一段对话" width="72" height="72" align="right">
</picture>

# 树状会话

把一段对话变成一棵树。每个分支都从原文的某个精确位置出发，原来的分支永远不被修改，随时可以回去。

## 增加了什么

| 位置     | 内容                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------- |
| 消息操作 | **从此分支…**：选择*重做这一轮*或*从这里继续*，再选择对被放弃的后续内容*压缩为摘要*或*直接丢弃* |
| 会话头部 | 面包屑：根会话 › 切点 › 当前会话，每一步可点击                                                  |
| 右侧栏   | **会话树**面板：根、分支、最近活动、标签                                                        |
| 命令     | `/tree`、`/rewind [n] [summarize\|discard]`、`/checkpoint <名称>`                               |

## 分叉

两个边界都由你操作的那条消息推出：

- **重做这一轮**：切点在包含该消息的那一轮开始之前，新分支的第一件事就是重新发送那条
  产生该回答的提示词。用于"这个回答不对，我要换个问法"。
- **从这里继续**：切点在该消息之后，保留该消息及之前的一切。

两者都是精确切点：新会话按切点原样继承父会话的事件前缀，模型看到前面部分与原来逐字节相同，提示词缓存可以直接复用。

## 被放弃的后续内容

切点之后父会话做过的事都留在原分支。由你决定新分支是否知道这些：

- **压缩为摘要**：在前缀之后注入一条 `<branch-summary>` 消息，列出目标、决策、进度，以及被放弃分支改动过的文件。新分支知道试过什么，但不必背着整段对话。
- **直接丢弃**：什么也不注入，不发起模型调用。

默认每次询问（`tailPolicy: ask`），也可以固定为 `summarize` 或 `discard`。

摘要模型同样可配：`summarizer.mode = 'session'`（默认）沿用源会话的 provider/model；
`summarizer.mode = 'fixed'` 指定某个已配置的模型。分叉对话框可以在默认值之上为这一次单独改。
若指定模型的上下文窗口放不下"系统提示词 + 被放弃的后续内容"，会自动回退到源会话模型，并在结果里说明。

## 回溯

`/rewind` 找到最近一条提示词，从它之前切出新分支，打开该分支，并把这条提示词填回输入框供你修改后重发。
`/rewind 2` 回到上上条提示词。省略参数时沿用会话的 `tailPolicy`；加上 `summarize` 或 `discard` 可对这一次单独决定。

## 检查点与标签

`/checkpoint <名称>` 给当前位置打标签。标签保存在会话日志之外，重启后仍在，并显示在树面板里，可作为以后的分叉点。

## 配置

每个字段都属于 bundle 插入的插件行。

| 插件行               | 配置字段          | 默认值                | 含义                                                                           |
| -------------------- | ----------------- | --------------------- | ------------------------------------------------------------------------------ |
| `session-tree`       | `lineageCarrier`  | `header`              | `header` 把父会话 id 写进子会话 header；`storage` 只让插件自己的存储域保存谱系 |
| `session-tree-fork`  | `tailPolicy`      | `ask`                 | 每次询问，或固定 `summarize` / `discard`                                       |
| `session-tree-fork`  | `defaultReason`   | `user-fork`           | 界面未分类的分支记录的原因                                                     |
| `branch-summary-llm` | `summarizer`      | `{ mode: 'session' }` | `session` 或 `fixed`（`provider`、`model`）                                    |
| `branch-summary-llm` | `maxTokens`       | `8192`                | 单次摘要的输出上限                                                             |
| `branch-summary-llm` | `includeFileList` | `true`                | 摘要中列出被放弃分支改动过的文件                                               |

```yaml
- id: session-tree-fork
  name: '@modenicheng/dsh-session-tree-fork'
  config:
    tailPolicy: summarize
- id: branch-summary-llm
  name: '@modenicheng/dsh-branch-summary-llm'
  config:
    summarizer:
      mode: fixed
      provider: bifrost
      model: deepseek-flash
```

## 限制（如实说明）

- **分支是彼此独立的会话，而不是同一份日志里的树。** 这是 harness 的会话模型决定的，也是分叉便宜、安全的原因；面板根据分支记录的父会话 id 画出树。
- **其他工具创建的分支没有名字。** 内置客户端的 fork 动作，以及任何未传父会话 id 的分叉，会在树中显示为"来源未记录"，会话本身不受影响。
- **不回滚文件。** 撤销磁盘上的改动是另一件事。
- **删除父会话不会删除分支**：分支继续可用，在面板中标为孤立节点。
- **摘要要花 token。** 丢弃不花。
