# 需求文档：DSH 树状会话上下文管理（Session Tree）与压缩增强

| 项       | 内容                                                                                       |
| -------- | ------------------------------------------------------------------------------------------ |
| 文档版本 | v0.1（草案）                                                                               |
| 状态     | 待评审                                                                                     |
| 日期     | 2026-12-02                                                                                 |
| DSH 基线 | `@deepseek-ai/dsh` 0.2.2-rc.5（`DSH_PROFILE=web`）                                         |
| 关联文档 | [REPORT.md](./REPORT.md)（调研报告）、[PLUGIN-SPLIT.md](./PLUGIN-SPLIT.md)（插件职能拆分） |
| 变更记录 | v0.1 首版：由调研报告推导需求与边界                                                        |

---

## 1. 背景与问题陈述

DSH 的会话是仅追加的事件日志，模型历史由日志派生。当前已经能够在**任意事件位置**切出一个独立的子会话（`ctx.sessions.fork(source, boundary)` / `@Remote('fork') { sessionId, atSeq }`），但：

1. 普通 fork **不记录来源**（v0.2.1-rc.3 起「普通 fork 是独立 Session」，`SessionHeader.parentSession` 不再写入），分支之间没有可导航的树。
2. 从某个位置分叉时，**被放弃的尾部上下文不会以摘要形式带入新分支**，模型失去这部分知识。
3. 没有书签、时间线一类的"我在哪儿、压缩过几次、哪些区间被遮蔽"的导航手段。
4. 自动压缩只有"到达阈值后摘要"一档；缺少低压力下的"只剪不摘"、按语义淘汰过期工具结果、按批次摘要等更便宜的手段；没有找回被遮蔽原文的模型侧入口。
5. 没有对多个 agent（含子代理树）批量压缩的途径。
6. 没有面向用户的回溯手势（撤回上一条提示词、从某条消息分叉）与树形视图。

参考实现（pi coding agent 的会话树、`pi-context`/`pi-context-prune`/`pi-wtf` 等扩展）证明了这类能力的价值，但其数据模型（单文件 `parentId` 条目树、运行时 leaf 指针）与 DSH 的 `seq = log.length`、surface `replace` 不变量不兼容。本需求以 **DSH 原语**（fork + surface replace + storage domain + projection）实现等价能力。

## 2. 目标与非目标

### 2.1 目标

- G1 **谱系树**：把"树"定义在 Session 之间，记录每个分支的 `{parentSessionId, atSeq, reason}`，可在 UI 与 agent 工具中查询与导航。
- G2 **任意回溯**：用户能从任意轮次/消息分叉，能"撤回上一条提示词并回填编辑器"，父会话原样保留。
- G3 **分支摘要**：分叉时可选地对被放弃的尾部生成结构化摘要并注入新分支；模型也能自写摘要开新分支。
- G4 **标签与时间线**：会话内书签；按 turn/压缩/摘要/工具结果体积渲染的时间线。
- G5 **压缩增强**：低压力"只剪不摘"阶梯；按语义淘汰过期工具结果；轮次级批次摘要；找回被遮蔽原文的入口。
- G6 **批量压缩**：对所有空闲的活跃 agent（含子代理树）执行一次压缩。
- G7 **可维护的交付形态**：按 DSH 能力 seam 拆分为多个小包与两个 bundle（见 PLUGIN-SPLIT）。

### 2.2 非目标（本期明确不做）

- N1 **会话内条目树**（pi 式 `parentId` / 就地切换 leaf）：需要新增 `SurfaceOp` 与会话格式升级，另立需求。
- N2 **文件改动回滚**（`/undo` 文件）：`dsh-workspace-changes` 的快照目前随 Session 释放而删除；持久化与 revert 另立需求。
- N3 **删除型回退**（删除某分支的事件）：违反 append-only 与 `seq` 连续性；替代为归档。
- N4 **冷会话批量压缩**（`resume → compact → dispose`）：评估后另立需求。
- N5 **不改变 `SessionHeader.parentSession` 的判定语义**：子代理仍只由 `origin === 'subagent'` 判定；本功能只是把该既有字段用于普通 fork 的谱系（PROJECT-PLAN §9），不新增字段、不依赖上游。

## 3. 术语

| 术语                          | 定义                                                                       |
| ----------------------------- | -------------------------------------------------------------------------- |
| 分支（branch）                | 由 fork 创建的子 Session；节点即 Session                                   |
| 切点（atSeq）                 | 父会话中被继承的最后一个事件 seq（含）                                     |
| 被放弃区间（abandoned range） | 父会话 surface 中位于切点之后的节点                                        |
| 分支摘要（branch summary）    | 对被放弃区间生成/自写的结构化摘要，作为子会话首条注入消息                  |
| 标签（label / checkpoint）    | 绑定到 `(sessionId, seq)` 的命名书签                                       |
| 时间线（timeline）            | 由日志派生的分段视图（turn / 压缩 / 摘要 / 工具体积 / 标签）               |
| 只剪不摘（prune-only）        | 仅替换工具结果为更短文本、不生成 LLM 摘要                                  |
| superseded                    | 某工具结果因后续操作失去价值（read 后被 edit、失败后被成功替代、同参重复） |
| 批次摘要                      | 对一个轮次内全部工具调用结果生成一条摘要，替换原结果                       |
| 活跃 agent / 空闲 agent       | 已 resume 或 create 的 agent / 无运行中轮次且无待处理输入                  |

## 4. 角色与用户故事

- **US-1（探索式开发）**：我发了一条提示词，模型走偏了；我想"撤回这条提示词"，编辑后重发，而旧尝试仍可在树里找到。→ `/rewind`、消息行「重做这一轮」
- **US-2（方案对比）**：我想从第 3 轮之后同时尝试两种方案，并在它们之间切换。→ 「从这里继续」+ 树面板
- **US-3（保留教训）**：分叉时我希望新分支知道旧分支做了什么、改了哪些文件，但不要全部原文。→ 分支摘要（ask/yes）
- **US-4（长任务导航）**：会话已经压缩过三次，我想知道当前上下文里哪些是摘要、哪些是原文、工具结果占了多少。→ 时间线视图、`session_timeline`
- **US-5（上下文经济）**：还没到压缩阈值，但旧的 `read` 结果已经没用了，希望自动瘦身且不打断前缀缓存。→ 只剪不摘阶梯、superseded 剪枝
- **US-6（多代理治理）**：我开了 6 个子代理，任务收尾时想一次性压缩它们。→ `/compact-all`
- **US-7（agent 自主管理）**：作为模型，我想在阶段切换时给当前位置打 checkpoint，并从一个早期 checkpoint 开一条"摘要续接分支"。→ `session_checkpoint`、`session_compact`
- **US-8（找回原文）**：工具结果被剪枝/压缩后，我需要其中的某个命令输出。→ `session_event_read` / `session_recall`

## 5. 功能需求

优先级：P0 = 首个可用版本必须；P1 = 第二阶段；P2 = 可选/后续。每条给出验收标准（AC）。

### 5.1 T — 谱系与树

| ID    | 需求                                                                                                                                                                                                                                                                                         | 优先级 | 验收标准                                                                                                                                                     |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-T1 | 每次经树服务创建分支时：父 id 写入子会话 **header**（`ctx.agents.create({ meta: { parentSession } })`，复用既有字段，不新增格式）；切点由既有 `inheritedEventCount − 1` 推导；`reason: 'user-fork' \| 'user-rewind' \| 'agent-compact'`、`label?`、`createdAt` 与切点缓存写入 storage domain | P0     | Host 重启后 `tree(root)` 不变；`origin` 仍非 `subagent`；客户端列表不缩进该行；`traceSession` 返回该边；`lineageCarrier: 'storage'` 时不写 header 且树仍可读 |
| FR-T2 | 提供 `tree(rootId)`、`lineage(sessionId)`（根→叶）、`children(sessionId)`；每条边解析出切点所在 turn 编号                                                                                                                                                                                    | P0     | 热路径不读取冷会话日志（turn 编号来自父会话投影或缓存）                                                                                                      |
| FR-T3 | 冷会话与活跃会话均可作为 fork 源                                                                                                                                                                                                                                                             | P0     | 冷源走 `ctx.sessionQuery.observeSession` + `buildForkSeed`；活跃源等价                                                                                       |
| FR-T4 | 源会话需要格式迁移时沿用现有 `allowMigration` 语义与错误码                                                                                                                                                                                                                                   | P0     | 与 `session.fork` 行为一致                                                                                                                                   |
| FR-T5 | 归档/删除父会话不影响子会话；父被删除后子节点标记 `orphan`（保留 `parentSessionId`）                                                                                                                                                                                                         | P1     | 树面板显示 orphan 标记；导航仍可用                                                                                                                           |
| FR-T6 | 树的补充信息可重建：`reason`/标签丢失时从 storage 备份恢复；对未经树服务创建的分支（有 `isSeeded` 无 `parentSession`）提供前缀匹配启发式恢复父 id                                                                                                                                            | P2     | 提供 `/tree rebuild`，结果与重建前一致                                                                                                                       |

### 5.2 R — 任意回溯

| ID    | 需求                                                                                                                              | 优先级 | 验收标准                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------- |
| FR-R1 | 允许从任意存在的 seq 分叉，含开放轮次中间（自动补合成结果与 `forked` closers）                                                    | P0     | 与 `ctx.sessions.fork` 的 closers 行为逐字节一致            |
| FR-R2 | 两种默认边界：「重做这一轮」= 该轮 `turn/start` 的前一个 seq；「从这里继续」= 该 assistant 消息的 seq                             | P0     | 边界计算由同一纯函数提供，UI 与命令共用                     |
| FR-R3 | `/rewind [n]`：定位最近第 n 条 `source` 为用户的 `user/message` → 以其轮次开头为切点创建子会话 → 导航 → 把原提示词回填到 composer | P0     | 父会话事件不变；子会话首条草稿 = 原提示词；n 越界有明确提示 |
| FR-R4 | 不提供删除型回退；UI 提供"归档父会话"作为替代并说明差异                                                                           | P0     | 无任何代码路径删除/截断日志                                 |

### 5.3 S — 分支摘要

| ID    | 需求                                                                                                                                                                                                                                                                                                                                     | 优先级                                         | 验收标准                                                                                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-S1 | 分叉时用户选择对**被放弃区间**（父会话切点之后的后续内容）的处理方式：`summarize`（压缩为结构化摘要带入新分支）或 `discard`（完全放弃，不带任何内容）；UI 默认每次询问（`ask`），可在 Config 改为固定 `summarize`/`discard`；命令与工具以参数显式给出；被放弃区间为空则无动作                                                            | P0                                             | 三种策略行为可配置；`discard` 不发起 LLM 调用、子会话无注入消息；`summarize` 空区间不发起 LLM 调用；父会话在两种模式下均不改变                             |
| FR-S2 | LLM 摘要：`GenerateOptions.purpose = 'branch-summary'`；结构化提示词（Goal / Constraints & Preferences / Progress / Key Decisions / Next Steps）；`maxTokens` 可配；复用被放弃区间消息 + 当前系统提示词以利用热前缀                                                                                                                      | P0                                             | 摘要失败不阻塞 fork（降级为无摘要并提示）；usage 计入会话统计                                                                                              |
| FR-S6 | **摘要模型可配置**：`summarizer.mode = 'session'`（默认，使用与当前源会话最新路由一致的 provider/model）或 `'fixed'`（从已配置可路由的模型中选择 `provider`/`model`）；分叉对话框可在默认之上**逐次覆盖**；所选模型上下文窗口容纳不下"系统提示词 + 被放弃区间"时，默认回退到 `session` 模式并提示，`hierarchical`（分段摘要再合并）为 P2 | P0（session/fixed + 回退）/ P2（hierarchical） | 模型选择器数据来自 `session.modelCatalog()`；`fixed` 模型在 provider/model 不可路由时按回退规则处理并有日志；选择与结果记录在 `session-tree/forked` 事件中 |
| FR-S3 | 注入：在子会话 `setup` 内追加一条 `user/message`（`surfaceOp: 'append'`），`source` 为类型化 `branchSummarySource({ fromSessionId, fromSeq, toSeq })`，正文以 `<branch-summary>` 包裹；成为普通历史，可被后续压缩遮蔽                                                                                                                    | P0                                             | 派生历史第 N 条为该消息；`deriveMessages()` 可见；压缩后可被 replace                                                                                       |
| FR-S4 | 模型自写摘要（`session_compact`）走 FR-S3 同一注入路径，不调用 LLM 摘要器                                                                                                                                                                                                                                                                | P1                                             | 两条路径产生同构的消息来源类型                                                                                                                             |
| FR-S5 | `backup_checkpoint`：分叉前给当前末尾打标签（可选）                                                                                                                                                                                                                                                                                      | P1                                             | 标签出现在树面板与时间线                                                                                                                                   |

### 5.4 L — 标签与时间线

| ID    | 需求                                                                                                                                                                                           | 优先级 | 验收标准                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------- |
| FR-L1 | `setLabel(sessionId, seq, name)`；名称在会话内唯一；`undefined` 清除；持久化于 storage domain                                                                                                  | P1     | 重启后标签仍在；重名拒绝                            |
| FR-L2 | `session_checkpoint` 省略 `seq` 时定位到"最近一个非内部工具的 `tool/result` 或 `assistant/message`"                                                                                            | P1     | 与文档描述规则一致，有单测                          |
| FR-L3 | 时间线投影 `sessionTimeline`：按序分段 `{ kind: 'turn' \| 'compaction' \| 'branch-summary', fromSeq, toSeq, toolResultChars, estimatedTokens?, label? }` + `headSeq`；增量 fold，状态为纯 JSON | P1     | `stateVersion` 有定义；`apply` 对无关事件返回同引用 |
| FR-L4 | UI 时间线视图与工具 `session_timeline` 消费**同一** wire 值                                                                                                                                    | P1     | Client 不自行 fold 事件                             |

### 5.5 C — 压缩增强

| ID    | 需求                                                                                                                                                                                                                                                                                           | 优先级 | 验收标准                                                                                 |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| FR-C1 | 低压力只剪不摘：`pruneThresholdRatio`（默认 0.6）；pre-step 时压力 ∈ [prune 阈值, 压缩阈值) 则调用 `ctx.toolResultPruner.pruneSession(session)`，不生成摘要；剪枝标记包含 `session_event_read seq=<原事件>` 指针                                                                               | P1     | 压力低于阈值绝不触碰；与 compaction-basic 同触发时不重复剪枝                             |
| FR-C2 | superseded 剪枝（替代型 `ToolResultPruner`）：`read(P)` 后同 surface 出现 `write/edit(P)`；失败调用后出现成功调用；同参重复调用 → 替换为占位 `[superseded: …]`；保持 call/result 配对；前置 `compaction/prune` 影子价事件                                                                      | P1     | 回放后 surface 一致；`toolPairingBalanced*` 通过                                         |
| FR-C3 | 批次摘要：轮次结束（`agent/turn-stopping`）时，若该轮工具结果总字符数 > `batchSummaryChars`（默认 8000）→ `ctx.compaction.compactRegion(该轮平衡范围)`；尊重压缩锁与 `busy`；摘要模型沿用 `dsh-compaction-basic` 的 `summarizationProvider/Model`（空 = 当前会话路由模型），本包不另设模型配置 | P1     | 不越过 `compaction/start` 锁；摘要失败保留原 surface；子代理默认关闭                     |
| FR-C4 | cache-aware 保守策略：默认仅在新请求序列、压缩触发或空闲时新增剪枝；提供 `aggressive` 配置关闭该限制                                                                                                                                                                                           | P1     | 默认配置下不会在同一请求序列中间改写前缀                                                 |
| FR-C5 | 找回原文：剪枝标记同时给出 `session_timeline expand=<seq>` 与 `session_event_read seq=<n>` 两种指针；原文找回由 `session_timeline` 工具承担（FR-A6）                                                                                                                                           | P1     | 仅安装 compaction-plus 时，`dsh-tool-session-query` 的 `session_event_read` 仍可取回原文 |

### 5.6 B — 批量压缩

| ID    | 需求                                                                                                                                                                                       | 优先级 | 验收标准                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------ |
| FR-B1 | `compactAll({ scope: 'sessions' \| 'subagents' \| 'all', concurrency })`：枚举活跃 agent，仅对空闲者调用 `ctx.compaction.compactNow(agent)`；`busy`/`cancelled`/`changed` 记录为跳过并汇总 | P1     | 子代理经 `ctx.subagents.listDescendants(rootSessionId)` 枚举；并发默认 2 |
| FR-B2 | `/compact-all [scope]`：输出每会话「压缩 N 项 / 跳过（原因）/ 失败（原因）」                                                                                                               | P1     | 无 LLM 可用时整体失败并提示，不部分静默                                  |
| FR-B3 | 冷会话不在范围                                                                                                                                                                             | —      | 文档明示                                                                 |

### 5.7 U — 用户界面

| ID    | 需求                                                                                                                                             | 优先级 | 验收标准                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------- |
| FR-U1 | 会话头部面包屑「根 › #turn › … › 当前」，可点击跳转；无谱系时不显示                                                                              | P0     | 导航不丢失当前会话草稿                                                                                              |
| FR-U2 | 右侧栏「会话树」面板：按工作区分组；节点显示标题、turn 数、最后活动、是否已压缩、标签；点击打开会话                                              | P0     | 使用 slots 与 theme tokens；不 import client 原语包                                                                 |
| FR-U3 | 消息行动作「从此分支…」：选择「重做这一轮」/「从这里继续」，再选择后续内容处理（压缩为摘要 / 完全放弃）及摘要模型（默认值来自 Config，可逐次改） | P0     | 边界与 FR-R2 一致；`Config.tailPolicy ≠ 'ask'` 时跳过处理方式选择；模型选择器只列出 `modelCatalog()` 中可路由的模型 |
| FR-U4 | rewind 流程：确认 → 进度（含摘要生成）→ 导航到子会话 → 草稿回填 → toast                                                                          | P0     | 失败时停留在父会话并提示                                                                                            |
| FR-U5 | 时间线视图（conversation View）：折叠区间、压缩/摘要标记、标签编辑                                                                               | P1     | 与 `sessionTimeline` wire 值一致                                                                                    |
| FR-U6 | 所有文案走 locale（zh/en）                                                                                                                       | P0     | 无硬编码文案                                                                                                        |

### 5.8 A — Agent 工具

| ID    | 需求                                                                                                                                                                                                                                                                                                                                                                                               | 优先级 | 验收标准                                                                                                                           |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| FR-A1 | `session_tree()`：返回当前会话的祖先链与直接子代（含 turn 编号、标签）                                                                                                                                                                                                                                                                                                                             | P1     | 只读                                                                                                                               |
| FR-A2 | `session_checkpoint(name, seq?)`：打标签                                                                                                                                                                                                                                                                                                                                                           | P1     | 受 FR-L1 约束                                                                                                                      |
| FR-A3 | `session_compact(target, summary, backup_checkpoint?)`：以 `target`（标签名 / seq / `root`）为切点创建子会话，注入模型自写摘要；返回 `childSessionId`；可选 `start` + `prompt` 启动子会话（P2）；可选 `tail: 'discard'` 跳过摘要                                                                                                                                                                   | P1     | agent **不能**切换自己所在会话；文档明示"创建分支而非导航"                                                                         |
| FR-A4 | 授权：工具仅作用于调用方自身会话及其谱系（`cwd` 校验沿用 `dsh-tool-session-query` 规则）                                                                                                                                                                                                                                                                                                           | P1     | 跨工作区拒绝                                                                                                                       |
| FR-A5 | 可选挂载 skill 文本（compact gate 指引）                                                                                                                                                                                                                                                                                                                                                           | P2     | 作为 skill 资源，不写死在系统提示词                                                                                                |
| FR-A6 | `session_timeline({ verbose?, expand?: { seq? \| callId? }, scope?: 'lineage' \| 'tree', limit? })`：返回当前会话的紧凑时间线图（turn 边界、压缩/分支摘要标记、标签、被剪枝/遮蔽节点及其指针、各段体积与可选 token 估算、当前压力）；`expand` 展开某段/某 seq/某 callId 的**原文**（找回被剪枝或压缩遮蔽的内容）；`scope: 'tree'` 把兄弟分支的切点与摘要一并纳入。模型用它"一眼看到整个会话的结构" | P1     | 不自行 fold 事件：结构来自 `sessionTimeline` wire/projection 与 `ctx.sessionQuery`；`expand` 返回完整原文（由 spill 策略控制体积） |

### 5.9 K — 命令

| ID    | 需求                                            | 优先级                               | 验收标准 |
| ----- | ----------------------------------------------- | ------------------------------------ | -------- |
| FR-K1 | `/tree`：有 UI 时打开树面板；无 UI 时输出文本树 | P0                                   | —        |
| FR-K2 | `/rewind [n] [summarize                         | discard] [model <provider>/<model>]` | P0       | 同 FR-R3；省略参数时沿用 Config 默认，`ask` 模式下由 UI 弹窗 |
| FR-K3 | `/checkpoint <name> [seq]`                      | P1                                   | 同 FR-L1 |
| FR-K4 | `/compact-all [scope]`                          | P1                                   | 同 FR-B2 |

## 6. 非功能需求

| ID               | 需求                                                                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-1 格式       | 零会话格式变更：不新增 `SessionEventMap` 事件类型、不新增 `SurfaceOp`、不新增 header 字段（父 id 复用既有 `parentSession`，见 PROJECT-PLAN §9）；插件自有状态放 storage domain（遵循 dsh-doc practices「不要追加新 type 的事件」） |
| NFR-2 KV cache   | fork 子会话继承字节相同前缀；分支摘要在前缀之后追加；默认策略不在同一请求序列中间改写前缀                                                                                                                                          |
| NFR-3 持久与恢复 | 谱系/标签随 Host 存储持久化；存储丢失不损坏任何会话；重建为 P2                                                                                                                                                                     |
| NFR-4 性能       | 树查询 O(节点数) 且不读冷日志；时间线投影增量 fold；剪枝/摘要均为异步且可取消                                                                                                                                                      |
| NFR-5 安全       | 不执行文件系统写操作；Remote/工具沿用现有授权；工具参数做 schema 校验                                                                                                                                                              |
| NFR-6 可配置     | 阈值、策略、并发、提示词、maxTokens 均在 `Config`，可经 `cordis.patch.yml` 覆盖                                                                                                                                                    |
| NFR-7 可观测     | 发出 `session-tree/forked`、`session-tree/labelled` 等事件；失败降级有 logger 警告；批量操作有汇总                                                                                                                                 |
| NFR-8 卸载安全   | 所有注册为 effect；卸载后 Remote/工具/面板消失，已创建的子会话与持久化数据不受影响                                                                                                                                                 |
| NFR-9 子代理兼容 | 不改变 `origin === 'subagent'` 判定与 `ArchivedSessionGate` 的现有行为；`traceSession` 会把插件创建的普通 fork 计入祖先链（预期行为，官方消费方按 `origin` 判定子代理）                                                            |
| NFR-10 i18n      | zh/en locale 资源                                                                                                                                                                                                                  |
| NFR-11 可选依赖  | 缺少 `ctx.branchSummary`、`ctx.toolResultPruner`、`ctx.sessionQuery` 等可选服务时插件保持不激活或降级，不抛错                                                                                                                      |

## 7. 约束与依赖

- 依赖 DSH 0.2.2-rc.5 的：`ctx.sessions.fork` / `buildForkSeed`、`ctx.sessionQuery.observeSession`、`ctx.agents.create({ seed, inheritedEventCount, meta, setup })`、`ctx.workspace.attachSession`、`ctx.compaction.{compactNow, compactRegion}`、`ctx.toolResultPruner.pruneSession`、`ctx.tokenMeter`、`ctx.sessionProjections.register`、`ctx.storageDomain.open(defineDomain(...))`、`ctx.subagents.listDescendants`、`ctx.uiWorkspace.openSession`、slots / `ctx.uiConversation`。
- 上游耦合点：`dsh-api-session-controller` 的 `commands.fork` 为内部实现；本期复制其编排并额外传 `meta.parentSession`。**不依赖任何上游改动**；若未来官方提供 `api-session/forked` 事件或 `setup` 透传，可简化编排（见 PLUGIN-SPLIT §6）。
- `compactRegion` 要求存在开放轮次；`compactNow` 要求空闲活跃 agent。
- `ToolResultPruner` 与 `CompactionEngine` 均为单例 seam：替代型实现与随附实现二选一。

## 8. 风险与缓解

| 风险                                  | 影响           | 缓解                                                            |
| ------------------------------------- | -------------- | --------------------------------------------------------------- |
| 上游 fork 路径变更                    | 谱系记录失效   | 推动上游 `api-session/forked` 事件；本期复制路径并加契约测试    |
| 分支导致磁盘放大                      | 存储增长       | JSONL 已 zstd 压缩；树面板显示分支数；P2 评估前缀引用           |
| 批次摘要与压缩锁竞态                  | surface 损坏   | 只经 `ctx.compaction` seam；尊重 `busy`                         |
| agent 滥用 `session_compact` 创建会话 | 会话膨胀       | 速率限制 + `start` 默认关闭 + UI 标记 `reason: 'agent-compact'` |
| 时间线 token 估算成本                 | pre-step 变慢  | 默认仅字符数；token 估算可选                                    |
| 缓存信号缺失导致剪枝时机不佳          | cache 命中下降 | 默认保守策略（FR-C4）                                           |

## 9. 里程碑

| 里程碑               | 范围                                                                       | 对应 PLUGIN-SPLIT 阶段 |
| -------------------- | -------------------------------------------------------------------------- | ---------------------- |
| M0 验证              | 用现有 `fork({atSeq})` 与 `compactNow()` 做 spike，记录 KV/持久化/标题行为 | Phase 0                |
| M1 回溯可用          | FR-T1~T4、R1~R4、S1~S3、S6（Config 级）、U1~U4、U6、K1~K2                  | Phase 1                |
| M2 导航与 agent 工具 | FR-T5、S4~S5、S6（逐次覆盖）、L1~L4、U5、A1~A4、A6、K3                     | Phase 2                |
| M3 压缩增强与批量    | FR-C1~C4、B1~B2、K4                                                        | Phase 3                |
| M4 可选              | FR-T6、A3 `start`、A5、S6 P2                                               | Phase 4                |

## 10. 开放问题与决策

| #   | 问题                                                      | 决策（2026-12-03）                                                                                                                                                                                                                                  |
| --- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 谱系是否应最终进入 `SessionHeader`                        | **是，且不需要上游合入**（修正：官方仓库不收非成员 PR）。复用既有 `parentSession` 字段：插件经 `meta.parentSession` 写入，核心只校验其为字符串；`atSeq = inheritedEventCount − 1`。storage domain 只存 `reason`/标签/切点缓存。详见 PROJECT-PLAN §9 |
| 2   | `/compact-all` 独立命令还是上游并入 `dsh-command-compact` | **独立命令** `dsh-command-compact-all`                                                                                                                                                                                                              |
| 3   | `session_recall` 是否单独成工具                           | **合并为 `session_timeline` 工具**（FR-A6）：模型先看结构，再按需 `expand` 找回原文；不再有独立 `session_recall`                                                                                                                                    |
| 4   | 包 scope 与交付形态                                       | **两个独立 repo、两个 npm 发布单元组**（session-tree 组 / compaction 组），CI/CD 自动发版并保证可安装；scope 不用 `@deepseek-ai`（见 PROJECT-PLAN §1）                                                                                              |
| 5   | 时间线 token 估算                                         | 默认关闭（仅字符数），`estimateTokens: true` 开启                                                                                                                                                                                                   |
| 6   | 分叉时被放弃的后续内容如何处理                            | **由用户选择**：`summarize`（压缩为摘要带入）或 `discard`（完全放弃）；UI 默认每次询问，Config 可固定（FR-S1，D5）                                                                                                                                  |
| 7   | 摘要模型                                                  | **可配置**：`session`（与当前会话一致，默认）或 `fixed`（从已配置模型中选择）；对话框可逐次覆盖；窗口不足回退 `session`（FR-S6，D6）                                                                                                                |

未决（不阻塞 M1）：agent 创建的子会话是否在列表中以特殊标记显示——建议以 `reason: 'agent-compact'` 字段而非 `origin` 区分，UI 决定样式。

## 11. 端到端验收场景

1. **撤回重发**：会话 S 有 3 轮；`/rewind` → 新会话 S'（谱系 parent=S, atSeq=第 3 轮 turn/start−1）打开，composer 预填第 3 轮提示词；S 不变；面包屑显示「S › #2 › S'」。
2. **带摘要分叉**：在第 5 轮 assistant 消息上「从这里继续」+ 选择「摘要」→ S'' 的首条历史为 `<branch-summary>`，内容覆盖第 5 轮之后的进度；`session_timeline` 显示 branch-summary 段。
3. **压缩后找回**：`/compact` 后，模型用 `session_event_read seq=<被遮蔽的 tool/result>` 取回原始输出。
4. **批量压缩**：1 个顶层 + 3 个空闲子代理 → `/compact-all` 输出 4 行结果；正在运行的 1 个被标记跳过。
5. **重启不丢**：重启 Host 后树面板、标签与面包屑与重启前一致。
