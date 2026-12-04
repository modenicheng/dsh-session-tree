# dsh-session-tree

[English](README.md)

把一段对话变成一棵树。从任意消息分叉，被放弃的后续内容可以压缩为摘要带入，也可以直接丢弃；分支在侧栏面板、会话头部面包屑、`/tree`、`/rewind` 与 `/checkpoint` 中可见可走。

DeepSeek Harness 把会话历史记录成仅追加的事件日志。这个 bundle 补上缺失的导航：一个分支就是一个新会话，在你选定的切点原样继承父会话的事件前缀，父会话永远不被修改。

## 安装

```sh
dsh plugin --profile web add @modenicheng/dsh-session-tree-bundle
```

在 Web 界面里，**插件 → 添加插件** 同样接受 npm 包名、本地目录或打包好的 `.tgz`。

前置条件：DSH 0.2.2-rc.5 或更新（bundle 的 `engines.dsh` 会拒绝更旧的版本）、Node 24；面板需要 Web profile。

## 使用

| 操作               | 位置                                |
| ------------------ | ----------------------------------- |
| 从某条消息分叉     | 消息操作 → **从此分支…**            |
| 回溯到上一条提示词 | `/rewind`（或 `/rewind 2 discard`） |
| 标记当前位置       | `/checkpoint auth-done`             |
| 打开会话树         | `/tree`，或侧栏的 **会话树** 面板   |

分叉时选择切点：**重做这一轮**（切在产生该消息的那一轮之前，同样的提示词会重跑）或 **从这里继续**（切在该消息之后）。然后选择被放弃的后续内容如何处理：**压缩为摘要**（得到一条由模型生成的 `<branch-summary>` 消息）或 **直接丢弃**（不发起任何模型调用）。

摘要模型默认与源会话一致；对话框可以为这一次单独指定，bundle 配置也可以为所有分支固定。

### 上下文管理

- `/context` 查看模型上下文的估计用量和构成。`/context timeline` 查看提示词、检查点和压缩记录。
- 默认由模型调用 `context_checkpoint` 标记阶段时批量摘要已完成的工具输出。`/pruner now` 手动剪枝，`/pruner status` 查看待处理批次和摘要用量。模型可用 `context_tree_query` 按 `t<seq>` 读取原文。
- `context_compact` 用模型提供的交接摘要替换检查点之后的活动上下文，并在同一个会话自动继续。目标也可用 `root`。`/compact` 调用 DSH 的原生摘要，`session_compact` 通过会话树创建子会话。
- 自动压缩由当前 Agent 预设的 DSH `compaction-basic` 负责，包含窗口压力触发和服务商返回窗口溢出时的压缩重试。阈值和近期保留量沿用 DSH 预设。

完整行为、配置与限制见
[packages/session-tree-bundle/docs/DETAIL.zh.md](packages/session-tree-bundle/docs/DETAIL.zh.md)。

## 仓库内容

| 包                                        | 角色                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| `@modenicheng/dsh-session-tree`           | 服务定义：树注册表、边界计算、`session_tree` 存储域，以及唯一的分叉流程 |
| `@modenicheng/dsh-session-tree-fork`      | 控制器：`sessionTree.*` Remote 方法、后续内容策略、配置                 |
| `@modenicheng/dsh-branch-summary-llm`     | 摘要 Provider（`ctx.branchSummary`）                                    |
| `@modenicheng/dsh-command-session-tree`   | `/tree`、`/rewind`、`/checkpoint`                                       |
| `@modenicheng/dsh-context-management`     | 上下文用量、检查点、批量剪枝、同会话交接及原文查询                      |
| `@modenicheng/dsh-client-ui-session-tree` | Web 面板、面包屑、分叉对话框                                            |
| `@modenicheng/dsh-session-tree-bundle`    | 用户唯一安装的配置层                                                    |

会话树的包划分见 [`docs/PACKAGE-MAP.md`](docs/PACKAGE-MAP.md)。

## 开发

```sh
pnpm install
pnpm run check        # lint + format + typecheck + build + coverage + pack-check
```

装进 DSH 并验证激活（本机，需要 DSH 0.2.2-rc.5 的安装路径）：

```sh
pnpm run build
DSH_ENTRY=<dsh>/lib/bin.js DSH_HOME=$PWD/.smoke-home pnpm run smoke:install
DSH_ENTRY=<dsh>/lib/bin.js DSH_HOME=$PWD/.smoke-home pnpm run smoke:activation
```

`docs/unverified.md` 列出了本仓库尚未证实的 harness 事实，动手前先读；已核实的项连同证据记录在 `docs/spikes/`。发布流程（含 npm 对全新包名要求的唯一一次手工 bootstrap）见 `docs/releasing.md`。

## 状态

**开发中，尚未发布。** 2026-12-03 在 Windows + DSH 0.2.2-rc.5 上完成了端到端验证：bundle 以 tarball 形式装进 web 模板 profile，profile 在进程内启动到就绪，`ctx.sessionTree` / `ctx.sessionTreeFork` / `ctx.branchSummary` 全部激活，`/tree` `/rewind` `/checkpoint` 注册成功，各行的 Config 默认值被 Loader 正确物化（见 [`docs/spikes/w0-2026-12-03.md`](docs/spikes/w0-2026-12-03.md)）。尚未验证的部分：Client 面板在浏览器中的实际渲染、三 OS 的 CI 矩阵、以及需要真实模型的摘要路径。[PRD.md](PRD.md) 是代码引用的需求编号来源，`docs/compat-matrix.md` 记录在哪些环境上验证过什么。

## 许可证

MIT。
