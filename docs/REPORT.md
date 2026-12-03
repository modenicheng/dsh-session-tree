# DSH 支持 pi-agent 式树状会话上下文管理 —— 调研与设计报告

- 调研日期：2026-12-02
- DSH 基线：`@deepseek-ai/dsh` **0.2.2-rc.5**（npm 安装，`DSH_PROFILE=web`），所有 DSH 结论来自该安装的 `docs/`、各包 `README.zh.md` 与 `src/`
- pi 基线：`earendil-works/pi`（原 `badlogic/pi-mono`）`main`，CHANGELOG 最新 1.7.0；会话树与结构化压缩自 **0.31.0** 引入
- 方法：只读调研（DSH 本地源码/文档 + pi 官方源码/npm registry），**未安装、未修改任何东西**

---

## 0. 结论（先看这里）

1. **DSH 已经具备树状回溯 80% 的底层原语**：`ctx.sessions.fork(source, boundary?)` 与 `@Remote('fork') { sessionId, atSeq }` 可以在**任意事件 seq**（含开放轮次中间）切出一个独立子会话，子会话继承字节相同的前缀（KV cache 友好）、独立的持久化/投影/压缩生命周期；UI 已有会话行内 Fork 动作。**缺的不是"能否回溯"，而是"树"的三个要素**：(a) 谱系（v0.2.1-rc.3 起普通 fork **刻意不记录** `parentSession`）；(b) 回溯时的**分支摘要**；(c) 导航/标签/时间线的 UX 与 agent 工具。
2. **DSH 维护者已明确把 pi 式条目树列为"暂缓"**：`dsh-session/README.zh.md` L209「fork 之外没有会话树：基于分支会话的 pi 风格条目树被推迟，除非消费方需要超越基于边界的 forking 的能力」。本报告认为：用户需求（任意回溯 + 摘要 + 自动压缩）**不需要**突破这条线即可满足。
3. **推荐路线：方案 A「fork 谱系叠加层」**——把"树"定义在 _Session 之间_（节点 = Session，边 = fork 记录 `{parentSessionId, atSeq}`），而不是在单个日志内部引入 `parentId` 条目树（方案 B）。方案 A 零核心格式变更，可用一个实验性插件 bundle 落地；方案 B 需要新增 `SurfaceOp` 变体、`SESSION_FORMAT_VERSION` 升级并波及 ≥10 个核心包。
4. **三个 pi 插件的功能拆解后，DSH 对应关系**：
   - 「回溯总结」= pi 的 `BranchSummaryEntry` + `pi-context`(ttttmr) 的 `context_compact` → DSH：fork 时对**被放弃的尾部区间**做一次摘要，以带类型来源的 `user/message` 注入子会话。
   - 「自动压缩」= pi 内建 compaction + `@timmyjl12/pi-context` 的 shake 阶梯 → DSH：`dsh-compaction-basic` 已有压力/溢出/切模型/`/compact`/工具结果剪枝；缺的是低阈值「只剪不摘」阶梯、superseded 剪枝、以及 recall 工具。
   - 「context-checkpoint」在 pi 生态里有 **四种互不相同**的含义（节点 label / 剪枝触发 / 文件快照 / 导航锚点），DSH 自己还有第五种（持久化 durability checkpoint 与 projection cache checkpoint）。设计前必须先消歧（§4.5）。
   - 「agent 批量压缩」**在三个插件里都不存在**（子代理逐包核实）；最接近的是 `pi-context-prune` 的"按批次摘要工具调用"。DSH 侧可做的是 `compact --all`：对所有空闲的活跃 agent（含子代理树）调用 `compactNow()`。
5. **三个需要纠正的前提**（来自插件源码核实）：`pi-wtf` **不回滚文件**（README 两次大写声明）；`pi-wtf` **没有**批量压缩与 checkpoint；`@timmyjl12/pi-context` 的 GitHub 仓库 **404**（npm 包内含 TS 源码可读）。

---

## 1. DSH 现状（0.2.2-rc.5）

### 1.1 会话模型（`packages/core/session`）

| 事实                                                                                                                                  | 出处                                |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `Session` 是**仅追加**的类型化 `SessionEvent` 日志，`seq = log.length` 连续；LLM 消息历史由日志**派生**，从不单独存储                 | `docs/subsystems/session.zh.md`     |
| 模型可见的「surface」由 `surfaceOp` 决定：`'append'` 或 `{op:'replace', startSeq, endSeq}`（闭区间遮蔽，端点必须是当前 surface 节点） | 同上 §SurfaceOp                     |
| 压缩 = 用一条带 `replace` 的 `user/message`（`<compacted-summary>`）遮蔽一段 surface 区间；原始事件永不删除                           | `docs/subsystems/compaction.zh.md`  |
| 插件可声明合并新事件类型；实验性包可用 `appendPluginRecord()` 写 `plugin:` 命名空间、`ignorable: true` 的仅日志记录                   | `session.zh.md` §插件记录           |
| `SessionHeader`：`cwd / parentSession / isSeeded / origin:'subagent' / delegationDepth / agentPreset`，存于日志之外                   | `docs/subsystems/persistence.zh.md` |

### 1.2 已有的"回溯"原语

| 能力                                                     | 现状                                                                                                                                                                                                                                                      | 出处                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `ctx.sessions.fork(source, boundary?, childSessionId?)`  | 复制 `[0..boundary]` 前缀 → 追加 `session/end-seed {inherited:true}` → 为开放尾部补合成 `tool/result`（`TOOL_NOT_STARTED`/`TOOL_OUTCOME_UNKNOWN`）与 `step/end`、`turn/end {kind:'forked'}`；`inheritedEventCount = boundary+1`；**不写 `parentSession`** | `dsh-session/src/index.ts` L1483-1535；`src/fork.ts`  |
| `@Remote('fork') { sessionId, atSeq?, allowMigration? }` | 冷会话也能 fork：`sessionQuery.observeSession` → `buildForkSeed` → `ctx.agents.create({ seed, inheritedEventCount, meta:{cwd,isSeeded,agentPreset} })` → 绑定同一 Workspace；省略 `atSeq` 时取「最近已结束轮次」前缀                                      | `dsh-api-session-controller/src/commands.ts` L230-312 |
| UI：会话行内 Fork                                        | `forkSession(id)`，在最近已完成轮次处建子会话，标题自动递增（"xxx fork 2"），**不导航**到子会话                                                                                                                                                           | `dsh-client-ui-workspace/README.zh.md` L64/L86        |
| 子代理 fork                                              | `dsh-subagent-fork-in-process`：以父级已完成轮次前缀作为子代理初始内容（一次性快照）                                                                                                                                                                      | 该包 README                                           |
| 关系追踪                                                 | `ctx.sessionQuery.traceSession(id)` → 已知祖先链与递归后代树（依赖 `parentSession`，现在只有子代理有）                                                                                                                                                    | `dsh-session-query/README.zh.md` L41                  |
| 持久化                                                   | 子会话是独立 JSONL（Zstandard 帧），有独立写句柄、投影缓存、标题、Workspace 归属                                                                                                                                                                          | `persistence.zh.md`                                   |

### 1.3 明确缺失的

| 缺失                                        | 依据                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 普通 fork 的谱系（父是谁、从哪个 seq 切的） | 升级指南 `v0.2.1-rc.3/independent-session-forks`：「普通 fork 复制选定历史并独立继续运行。它们省略 `SessionHeader.parentSession`……不写入替代来源字段」 |
| 会话内条目树 / 就地切换分支                 | `dsh-session/README.zh.md` L209「fork 之外没有会话树」                                                                                                 |
| 分支摘要（离开某分支时保留其知识）          | 全文检索 `rewind                                                                                                                                       | rollback | undo | 回溯 | 回滚` 仅命中事务性 rollback，无用户级回溯功能 |
| 书签 / label / 时间线视图                   | 无对应事件或 API                                                                                                                                       |
| recall（找回被压缩/剪枝遮蔽的原文）         | 原文仍在日志中，但没有面向模型/用户的读取工具                                                                                                          |
| 批量压缩多个 agent                          | `compactNow(agent)` 只针对单个 agent                                                                                                                   |
| 文件改动回滚                                | `dsh-workspace-changes` 每轮做 git 工作树快照到 Session 私有临时对象目录，但摘要与快照**随 Session 释放而删除**，无 revert（本次按用户要求不展开）     |

### 1.4 现有压缩与 "checkpoint" 词汇（DSH 语义）

- `dsh-compaction-basic`：`thresholdRatio 0.8` / `headroomTokens 65536` / `retainRatio 0.16`，触发 `floor(min(W×0.8, W−O−B))`；溢出恢复（`CONTEXT_WINDOW_EXCEEDED`）；切模型前压缩；`/compact`；`compaction/start|summary|end` 日志锁；结构化摘要提示词（Primary Request / Key Technical Concepts / Files and Code / Errors and Fixes / Pending Jobs / Current Work / Next Step / Critical Context）。
- `dsh-compaction-tool-result-pruner`：对超大工具结果做 head/middle/tail 确定性剪枝，通过 `tool/result` + `replace` 落盘，前置 `compaction/prune` 影子价事件；**只在压缩触发后才运行**。
- `dsh-compaction-image-offload`：图片省略。
- `dsh-session-checkpoint-policy`：**durability checkpoint**（模型请求前、顶层工具副作用前、pre-step 前 flush）。
- `dsh-session-projection-cache`：**projection checkpoint**（创建、`turn/end`、释放时写缓存行）。
- `ctx.subagents.listDescendants(rootSessionId)`：子代理子孙列表（批量压缩的枚举入口）。

---

## 2. pi 的树形会话模型（要点提炼，来源见 §8）

1. **日志即树**：单文件 JSONL，首行 header（`version 3`，`parentSession` 仅 `/fork`/`/clone` 产生），之后每行 entry `{id, parentId, type, timestamp, payload}`；**所有 append 都挂在当前 `leafId` 之下**。分支/回退 = 只改内存中的 leaf 指针，不改写、不删除任何行。
2. **leaf 是运行时状态**：加载时顺序扫描，`leafId` = 物理最后一行；resume 回到"最后追加的位置"而非"最后导航的位置"。
3. **当前分支 = leaf→root 的 `parentId` 链**（`getBranch()`）；上下文重建三级纯函数：`路径 → compaction 裁剪 → context_edit 覆盖 → messages`（`buildContextEntries / buildSessionProjection / buildSessionContext`）。
4. **Compaction 是树上的一个节点**（`firstKeptEntryId`、`systemMessage` 快照、`tokensBefore`、`details{readFiles,modifiedFiles}`），因此**可以 `/tree` 回到 compaction 之前**；切点绝不在 `toolResult`，split-turn 用双摘要。
5. **`BranchSummaryEntry`**：`/tree` 导航离开分支且用户选择 Summarize 时，在**目标位置**追加一条 LLM 摘要（`fromId` = 被放弃的旧 leaf），成为新分支的第一条上下文；被放弃的路径原样保留在文件里。摘要提示词：Goal / Constraints & Preferences / Progress / Key Decisions / Next Steps。
6. **`/tree`（就地）vs `/fork`（新文件，选中 user 消息之前）vs `/clone`（新文件，当前 leaf）**；`label`（书签）、`custom`（扩展状态，不进上下文）、`custom_message`（扩展注入，进上下文）、`context_edit`（对早先 entry 的追加式改写/省略，分支相对）。
7. **钩子**：`session_before_tree` / `session_tree` / `session_before_compact` / `session_compact` / `session_before_fork` / `turn_end` 与 `agent_before_settle`（可返回 `entries` 草稿：custom / custom_message / context_edit / compaction）/ `context`（每次 LLM 调用前改写消息）。
8. **核心 pi 不做文件级 checkpoint/undo**，只有 `examples/extensions/git-checkpoint.ts` 示例（`git stash`，仅内存）。

---

## 3. 三个插件的机制（源码核实）

> 消歧：npm 上叫 `pi-context` 的有 4 个包。与「回溯总结」直接对应的是 **无 scope 的 `pi-context`（ttttmr，v2.3.0）**；「自动压缩 + recall」对应 **`@timmyjl12/pi-context`（v0.3.4）**；`@deathbeam/pi-context`（superseded 剪枝 + 压缩模型覆盖）与 `@thanhpp/pi-context`（项目记忆）不对应本需求。版本修正：`pi-context-prune` 最新 **3.2.1**（非 1.4.0），`pi-wtf` 最新 **0.3.0**。

### 3.1 `pi-context`（ttttmr）—— "ACM / lossless time travel"

- 三个模型可调工具：`context_checkpoint(name, target?)`（给节点打 label，命名约定 `<scope>-<phase>`）、`context_timeline(limit?, verbose?)`（活动路径结构图 + 分叉点 + 折叠区间 token 估算）、`context_compact(target, summary, backupCheckpoint?)`（**从 target 建"摘要续接分支"**）。
- `context_compact` 流程：定位发起请求的 entry → 可选给当前 leaf 打 backup label → `turn_end` 时 `ctx.abort()` → `agent_end` 后若对话未前进：`branchWithSummary(target, "(handoff summary…)\n"+summary)` → `navigateTree(nid, {summarize:false})` → 注入 `custom_message`（display:false）驱动下一轮执行 Next Step。**摘要由模型自己写**（工具参数）。
- 写入条目：`label`、`branch_summary`、`custom_message`。钩子只用 3 个：`session_shutdown / turn_end / agent_end`。
- 内置 skill `context-management` 定义"compact gate"四条件。明确边界：不回滚文件/进程/外部系统。

### 3.2 `@timmyjl12/pi-context` —— shake + recall + JEV

- **shake**：60%/70%/80% 三阶梯，每梯每周期一次；对旧的、≥2000 字符的工具结果追加 `context_edit` 替换为标记 `[pi-context: shaken ~N chars from <tool>; head: <预览>; use pi_context_recall id=<entryId>]`；`maxRemovedPercent 20`；**cache-aware**：缓存热时按 break-even 判断，通常等缓存过期后的下一个 prompt 再改写；可 rollback（再追加 `context_edit` 填回原文）。
- **recall**：`pi_context_recall(query|id, scope lineage|all, expand, mode touched…)` 检索**原始条目**（含被 shake/压缩省略的原文）；`scope:all` 覆盖同一会话其他分支；摘要末尾附 ≤24 个 `pi_context_recall id=` 指针。
- **JEV**：TypeSafe 托管分类器给候选结果 0..1 "prunability"；无 judge 时确定性缩减。
- **compaction**：95% 触发；顺序 `structured-free → cheap-model → native`；通过 `turn_end`/`agent_before_settle` 草稿或 `session_before_compact` 返回 `{compaction}`；结构化分节 + 固定 pin + `maxSummaryChars 6000` 预算降级 + 文件列表跨压缩传递 + split-turn 单独成节。
- 15 个钩子；写入 `context_edit`、`compaction`、`custom pi-context-notes`、`custom_message`×3。

### 3.3 `pi-context-prune`（championswimmer，v3.2.1）—— 批次摘要 + 逃生口

- 在 `turn_end` 捕获完成的 tool-call 批次（`batchingMode: agent-message` 合并两条 user 消息间的所有 assistant turn），用可配 `summarizerModel` 摘要；`context` 事件里**移除已索引的 `toolResult` 消息**（仅改未来请求上下文，**不写会话文件**，assistant 的 tool-call 块保留）；摘要作为隐藏 `custom_message context-prune-summary`（steer）落盘；`context-prune-index`（完整原文）、`-frontier`、`-stats` 为 `custom` 条目。
- `context_tree_query(toolCallIds)`：按短 ref 或 id 取回原文（截断）。
- 五种 `pruneOn`：`every-turn`（最碎缓存）/ `on-context-tag`（监听 ttttmr 的 `context_checkpoint`）/ `on-demand` / `agent-message`（最稳）/ `agentic-auto`（默认，模型用 `context_prune` 工具决定）。
- oversized 守卫：摘要比原文长则跳过。cache-aware 指引：改写前缀会 bust provider prefix cache。

### 3.4 `pi-wtf`（v0.3.0）与 `pi-workspace-history`（v0.5.3）

- `pi-wtf`：`/fuck` = 找最近真实 user 消息 → `navigateTree(entry.id)`（把 leaf 移到该消息之前）→ `setEditorText(originalPrompt)`；`/fuck?` 修命令拼写；`/fuck!` **删除**子树并原子改写 JSONL 后 `switchSession` 重载。拒绝在 compaction 进行中运行。**README 两次大写：不撤销文件系统或外部副作用**；"undo file changes"仍在考虑中。
- `pi-workspace-history`：每条 prompt 前把工作区快照到 **会话专属私有 git 仓库**（项目外），`/undo`、`/redo`、`/checkpoint [label]`、`/diff`，并覆盖 `/tree` 加"文件和对话一起回退 / 只回退对话"选项。与 `pi-wtf` 源码零引用。

### 3.5 跨包依赖矩阵（移植参考）

| 包                      | 改上下文但不丢原文的原语                    | 是否持久化               | 摘要来源                         |
| ----------------------- | ------------------------------------------- | ------------------------ | -------------------------------- |
| ttttmr `pi-context`     | `branch_summary` 续接分支（旧路径留在树里） | 是                       | 模型自写                         |
| `@timmyjl12/pi-context` | `context_edit`（追加式、分支相对）          | 是                       | 规则 / 便宜模型 / 审稿 / handoff |
| `@deathbeam/pi-context` | `context` 事件内存过滤（superseded 占位）   | **否**（重启靠规则重算） | Pi `compact()` + 覆盖模型        |
| `pi-context-prune`      | `context` 事件内存过滤 + `custom` 索引      | 过滤否、索引是           | 可配摘要模型                     |
| `pi-wtf`                | `navigateTree`；`/fuck!` 直接改写文件       | 是                       | 无                               |

DSH 的对应原语只有一种且更强：**`surfaceOp: replace`**——持久化、可回放、原文永不丢失，天然等价于 `context_edit` + `branch_summary` 的超集。

---

## 4. 概念对照

### 4.1 功能对照表

| pi / 插件概念                              | DSH 现有对应物                                              | 差距                                         | 本报告建议                                                                      |
| ------------------------------------------ | ----------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------- |
| 单文件条目树（`id/parentId`，leaf 指针）   | 一个 Session = 一条线性日志；`fork(atSeq)` 生成兄弟 Session | 树在 Session 之间而非 Session 内部           | 方案 A：谱系叠加层（§5）                                                        |
| `/tree` 就地导航                           | 无；只能 `fork` + 打开子会话                                | 缺一键手势与树视图                           | `session.tree.fork` + UI「从此分支」+ 树面板                                    |
| `/fork`（新文件，user 消息前）             | `session.fork({atSeq})`，省略时取最近已完成轮次             | 基本等价；缺"回填编辑器"                     | rewind 命令：fork 后设置 composer 草稿                                          |
| `/clone`                                   | `fork` 于当前末尾                                           | 等价                                         | —                                                                               |
| `BranchSummaryEntry`                       | 无                                                          | 离开分支时知识丢失                           | fork 时对 `(atSeq..parentEnd]` 区间生成摘要，以类型化 `user/message` 注入子会话 |
| `compaction` 节点可回退                    | 压缩是 `replace`，原文在日志；fork 到压缩前的 seq 即可回退  | 等价（且更强：原文完整保留）                 | 无需改动；recall 工具补齐读取面                                                 |
| `label` / `context_checkpoint`             | 无                                                          | 缺书签                                       | `plugin:session-tree/label` 记录 + `session_checkpoint` 工具                    |
| `context_timeline`                         | `dsh-client-ui-trajectory`（轨迹视图）+ token meter         | 缺"路径结构图 + 折叠区间 token"              | host-only projection unit + 面板/工具                                           |
| `context_compact(target, summary)`         | `compactRegion`（同一会话内）                               | 缺"从任意点开新分支续写"                     | = fork(target) + 注入模型自写摘要                                               |
| `context_edit`（shake/rollback）           | `tool/result` + `replace`（pruner）                         | pruner 只在压缩触发后运行、只按大小          | 低阈值"只剪不摘"阶梯 + 标记含 recall 指针                                       |
| superseded 剪枝（deathbeam）               | 无                                                          | 缺 read-after-edit / 失败后成功 的确定性剪枝 | 新 `ToolResultPruner` 策略                                                      |
| `pi_context_recall` / `context_tree_query` | `ctx.sessionQuery.filterEvents/readEvent`（数据在）         | 缺面向模型的工具                             | `session_recall({query                                                          | seq | callId})` 工具 |
| pi-context-prune 批次摘要                  | pruner 逐条截断                                             | 缺"整轮工具调用摘要为一条"                   | pruner `batchSummary` 模式（保持 call/result 配对）                             |
| `pi-wtf /fuck`                             | 无                                                          | 缺"撤回上一条提示词并回填"                   | rewind 命令（§5.3 F2）                                                          |
| `pi-wtf /fuck!`（删子树）                  | append-only 禁止                                            | 不可等价                                     | 不做；替代 = 归档父会话                                                         |
| `pi-workspace-history /checkpoint`（文件） | `dsh-workspace-changes` 每轮 git 快照但临时                 | 快照不持久、无 revert                        | 本次不做；hook 点已存在（§6）                                                   |
| 批量压缩 agent                             | 无（三个插件也无）                                          | —                                            | `compact --all`（§5.3 F7）                                                      |

### 4.2 "checkpoint" 一词的五种含义（设计前必须消歧）

| 来源                                | 含义                                       | DSH 对应                                   |
| ----------------------------------- | ------------------------------------------ | ------------------------------------------ |
| pi 压缩                             | 上下文摘要节点（"checkpoint condensing…"） | `<compacted-summary>` 替换消息             |
| ttttmr `context_checkpoint`         | 给对话节点打 label，无状态快照             | 无 → 建议 label 记录                       |
| pi-context-prune `on-context-tag`   | 监听上面的工具作为剪枝触发点               | 无 → 可作为剪枝触发信号                    |
| pi-workspace-history `/checkpoint`  | 工作区文件快照到私有 git                   | `dsh-workspace-changes` 临时快照（不持久） |
| DSH `dsh-session-checkpoint-policy` | durability flush 屏障                      | 已有                                       |
| DSH `dsh-session-projection-cache`  | 投影状态检查点                             | 已有                                       |

---

## 5. 设计方案

### 5.1 核心取舍：树放在哪一层

|                    | 方案 A：fork 谱系叠加层（推荐）                                   | 方案 B：核心 in-log 条目树                                                                                                                                                                                 | 方案 C：A 的 UX 封装（即 A + 一键 rewind） |
| ------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 树的定义           | 节点 = Session；边 = `{parentSessionId, atSeq, reason}`           | 节点 = entry（`parentId`）；leaf 运行时指针                                                                                                                                                                | 同 A                                       |
| 核心格式变更       | **无**（plugin record）或 1 个可选 header 字段（V5）              | 新 `SurfaceOp`（如 `{op:'rewind'}`/`{op:'restore'}`）+ `SESSION_FORMAT_VERSION` 升级 + 迁移链                                                                                                              | 同 A                                       |
| 波及包             | 新插件 bundle；可选改 `session-controller` 发事件                 | `dsh-session`(surface/repair/fork)、`agent-loop`(resume/series)、`compaction-basic`(region)、`session-query`、`session-projection*`、`client-ui-trajectory/session/chat`、`session-format-v4-to-v5` ≥10 包 | 同 A                                       |
| 任意回溯           | ✅ `atSeq` 任意（含开放轮次）                                     | ✅                                                                                                                                                                                                         | ✅                                         |
| 分支切换           | 切换 Session（UI 已支持）                                         | 同一 Session 内移 leaf                                                                                                                                                                                     | 一键 fork + 导航                           |
| 被放弃的历史       | 留在父会话里（父会话本身仍是完整分支）                            | 留在同一文件、off-surface                                                                                                                                                                                  | 同 A                                       |
| 磁盘               | 每个分支复制一份前缀（zstd 压缩）                                 | 单文件                                                                                                                                                                                                     | 同 A                                       |
| KV cache           | 子会话前缀字节相同 ✅                                             | 移 leaf 后请求前缀变化，需重建                                                                                                                                                                             | ✅                                         |
| 与维护者决策的关系 | 顺应「普通 fork 是独立 Session」与「fork 之外没有会话树（暂缓）」 | 需要推翻上述暂缓决策并走 reader-compatibility 评审                                                                                                                                                         | 顺应                                       |
| 工作量（粗估）     | Phase 1 约 5–8 人日                                               | ≥ 30 人日 + 格式迁移                                                                                                                                                                                       | 在 A 上 +1–2 人日                          |

**结论**：选 **A/C**。理由：(1) 用户需求"任意回溯"由 `atSeq` 原语已满足；(2) DSH 的 `replace` 原语比 pi 的 `context_edit`/`branch_summary` 更强（持久、可回放、原文完整），压缩相关功能可以全部建在现有 seam 上；(3) 方案 B 与 DSH 的 `seq = log.length`、surface 不变量、崩溃修复（`interruptedTurnClosers`）、请求序列（`startsSeries`）等硬约束正面冲突，收益不足以支付成本。

### 5.2 推荐架构：实验性 bundle `dsh-experimental-session-tree`

```
packages/experimental/
  session-tree/                  # Host 服务 ctx.sessionTree（ Cordis Service）
    - 谱系记录：appendPluginRecord('session-tree/node', {...})  ← 子会话 setup 内写入
    - 谱系索引：ctx.storageDomain.open(defineDomain({ name: 'session_tree', … })) 的类型化 KV 域（sessionId → {parent, atSeq, children[]}），与 session-projection-cache 用 session_projcache 域同一模式
    - ctx.sessionTree.fork({sessionId, atSeq, summarize:'ask'|'yes'|'no', label?, open?})
        = observeSession → buildForkSeed → (可选) 生成被放弃区间摘要
        → ctx.agents.create({ seed, inheritedEventCount, meta:{cwd,isSeeded,agentPreset},
                              setup: 追加 plugin 记录 + 可选 branch-summary user/message })
        → workspace.attachSession(childId)
    - ctx.sessionTree.tree(rootId) / lineage(sessionId) / setLabel(session, seq, name)
    - @Remote 命名空间 session.tree.*（fork / tree / label / rewind）
  session-tree-projection/       # host-only projection unit：labels + turn 边界 + compaction/* + 工具结果大小 → timeline
  compaction-shake/              # 低阈值剪枝阶梯 + superseded 策略（实现 ToolResultPruner 或包装）
  tool-session-tree/             # 模型工具：session_tree / session_checkpoint / session_compact / session_recall
  command-session-tree/          # /rewind、/tree、/checkpoint、/compact --all
  client-ui-session-tree/        # 会话头部面包屑、树面板、消息行「从此分支」、rewind 后回填草稿
```

上游（核心）侧建议的最小改动（可选，但能省掉插件复制 `commands.fork` 的逻辑）：在 `dsh-api-session-controller` 的 `commands.fork` 成功后 emit `api-session/forked {sourceSessionId, atSeq, childSessionId}`，或给 `SessionController.fork` 增加可选 `setup` 透传。二者任一都能让 `session-tree` 插件在**不复制 fork 路径**的前提下记录谱系。

- > 修订（2026-12-03）：官方仓库不收非成员 PR，上述仅为"若官方愿意"的备选，**不是前提**。谱系进 header 不需要新字段：`CreateSessionOptions.meta.parentSession` 是公开选项，核心只校验其为字符串并原样写入 header（`dsh-session/src/index.ts` L123、L1277），V4 schema 已含该字段；字段文档明确"仅凭存在不判定为子代理"，官方消费方均按 `origin === 'subagent'` 判定。因此插件直接以 `meta.parentSession` 承载谱系，`atSeq = inheritedEventCount − 1`。详见 PROJECT-PLAN §9。

### 5.3 功能映射与实现要点

**F1 谱系记录与树读取**

- > 修订（见 PRD NFR-1 / PLUGIN-SPLIT P-C）：dsh-doc `practices.md` 规定第三方包**不要追加新 type 的会话事件**（`appendPluginRecord()` 保留给 DSH 实验性包，且格式迁移仅尽力保留）。因此不写日志：父 id 复用既有 header 字段 `parentSession`（经 `meta.parentSession` 写入，无需上游，见上文修订），`reason`/标签/切点缓存放 `ctx.storageDomain` 的 `session_tree` 域。以下两条保留为"若作为 DSH 实验性包上游化"的备选。
- 子会话第一条自有事件（紧随 `session/end-seed` + 合成 closers 之后）写入 `plugin:session-tree/node { parent: SessionId, atSeq: SessionSeq, reason: 'fork'|'rewind'|'compact', label?: string }`。`ignorable: true`，旧 reader 安全；进实验性持久化目录。
- 读取：热路径用 `ctx.storage` 索引；冷会话通过 `sessionQuery.observeSession(id)` 只读前 `inheritedEventCount + ~5` 个事件即可定位记录（不必全量读）。
- 与 `independent-session-forks` 决策兼容：**不写 `parentSession`**，子代理判定仍只看 `origin === 'subagent'`；`ArchivedSessionGate` 只对子代理读 `parentSession`，不受影响。
- 树视图：节点 = Session（标题、turn 数、最后活动、是否已压缩），边 = `atSeq` 对应的 turn 编号；点击节点 = `ctx.uiWorkspace.openSession(id)`。

**F2 任意回溯（rewind）手势**

- 消息行动作「从此分支」：默认边界 = 该消息所属 `turn/start` 的前一个 seq（"重做这一轮"，可改提示词），或 assistant 消息的精确 seq（"从这里继续"）。
- `/rewind [n]`（≈ `/fuck`）：定位最近第 n 条 `source === 用户` 的 `user/message` 所在轮次 → `fork(atSeq = turnStart-1)` → 打开子会话 → 客户端把原提示词写入 composer 草稿。父会话原样保留。
- 不提供 `/fuck!`（删除子树）：违反 append-only 与 `seq` 连续性，会破坏投影缓存与崩溃修复；替代动作 = 归档父会话（`ctx.workspace` 已支持 archive）。

**F3 分支摘要（`BranchSummaryEntry` 等价）**

- 被放弃区间 = 父会话 surface 中位于 `atSeq` 之后的节点（父会话 `(atSeq..parent.seq]`），而不是 pi 的"公共祖先到旧 leaf"——因为 DSH 的公共祖先就是切点本身。
- 生成：复用 `dsh-compaction-basic` 的摘要器模式——`ctx.llm.stream()`，`GenerateOptions.purpose: 'branch-summary'`（新增 purpose 键），回放 surface 节点 0 的系统提示词 + 区间消息 + 指令（Goal / Constraints & Preferences / Progress / Key Decisions / Next Steps，比压缩少一节 Critical Context）。
- 注入：子会话 `setup` 内追加一条 `user/message`，`surfaceOp: 'append'`，`source` 用类似 `compactCheckpointSource()` 的类型化构造 `branchSummarySource({ fromSession, fromSeq, toSeq })`，正文以 `<branch-summary>` 包裹。它成为子会话普通历史，后续可被压缩遮蔽；token 成本计入。
- 三种策略：`ask`（pi 默认弹窗）/ `yes` / `no`；父会话区间为空时跳过。
- KV cache：摘要在继承前缀之后追加，前缀复用不受影响。

**F4 标签 / checkpoint / 时间线**

- `setLabel(session, seq, name)` → `appendPluginRecord('session-tree/label', { seq, name })`；名称在会话内唯一（DFS 校验）；`undefined` 清除。模型工具 `session_checkpoint(name, seq?)` 省略 seq 时自动回溯到最近一个非内部工具的 `tool/result`/`assistant/message`（照搬 ttttmr 规则）。
- `context_timeline`：注册 host-only `ProjectionDefinition`（`init/apply` 折叠 `turn/*`、`compaction/*`、`workspace/changes`、label 记录、`tool/result` 字符数），`view` 输出结构图；token 估算走 `ctx.tokenMeter`。暴露为 Remote 流 + 面板 + 工具 `session_timeline`。

**F5 `context_compact(target, summary)`（从任意点开摘要续接分支）**

- = F2 的 `fork(atSeq = resolveTarget(target))` + 注入**模型自写**的摘要（不走 LLM 摘要器）；`backupCheckpoint` = fork 前给当前末尾打 label。`target` 支持 label 名 / seq / `root`（`root` → 空前缀，等于新会话）。
- 这是"agent 自主管理上下文"的入口：配合 skill 文本（compact gate 四条件）教模型何时使用。

**F6 自动压缩增强**

- (a) **shake 阶梯**：给 `dsh-compaction-basic` 或 pruner 增加 `pruneThresholdRatio`（如 0.6）：压力越过该值但未到摘要阈值时，只运行剪枝不生成摘要（pruner 已是确定性、无模型调用）；标记文本加入 `use session_recall seq=<原事件 seq>` 指针。
- (b) **superseded 剪枝**（deathbeam 思路，DSH 持久化版）：确定性规则——`read(P)` 之后同一 surface 上出现 `write/edit(P)` → 替换为 `[superseded: read <P> was followed by an edit]`；失败调用之后出现成功调用；同参重复调用。用 `tool/result` + `replace`（配对不变），前置 `compaction/prune` 影子价事件。**cache-aware 时序**：DSH 目前没有暴露 provider 缓存冷热信号（`usage` 是否携带 cacheRead 字段未核实）→ 先做"仅在压缩触发时/空闲 `compactNow` 时新增剪枝"的保守策略。
- (c) **recall**：工具 `session_recall({ query?|seq?|callId?, scope: 'lineage'|'tree' })` → `ctx.sessionQuery.filterEvents/readEvent`；`scope: 'tree'` 时沿谱系读兄弟分支（pi 的 `scope:all` 只到同一会话，DSH 可以更强）。原文从未删除，纯读取面。
- (d) **批次摘要**（pi-context-prune 思路）：pruner 增加 `batchSummary` 模式——轮次结束时把本轮所有工具结果摘要为一段紧凑文本，逐条 `replace` 为桩（保留 call/result 配对），批次摘要存于首条替换的 `meta` 或仅日志事件 `compaction/batch-summary`；`session_recall({callId})` 取回原文。
- (e) **便宜摘要模型 / structured-free 兜底**：`summarizationProvider/Model` 已存在；可加规则型 `structured-free` 摘要器作为无模型时的兜底（`summarize()` 是唯一的子类钩子）。

**F7 批量压缩 `compact --all`**

- 枚举：顶层 `ctx.sessions.list()` → 解析 agent → 仅对 **idle** 的调用 `ctx.compaction.compactNow(agent)`（已内建 busy/changed 处理、`turn: null` 标记对、flush）；子代理树用 `ctx.subagents.listDescendants(rootSessionId)`。串行或并发 ≤2（每次都是一次模型调用）。
- 冷会话：`compactNow` 需要活跃 agent，`compactRegion` 需要开放轮次 → 冷会话批量压缩需 `resume → compactNow → dispose`，建议作为 Phase 3 的 `dsh-jobs` 维护任务，并明确成本提示。
- 注意：三个 pi 插件都**没有**这个功能；这是按用户需求新增的 DSH 侧能力。

### 5.4 与 DSH 既有约束的冲突点（必须处理）

1. **`independent-session-forks` 决策（2026-10-23）**：谱系必须用独立字段/记录，绝不能复用 `parentSession`。
2. **append-only 与 `seq = log.length`**：不做删除型回退；"切回旧分支" = 切换 Session。
3. **surface 不变量**：任何 `replace` 必须覆盖完整 tool call/result 配对（`toolPairingBalancedBefore/After`）；批次摘要不能把 `tool/result` 替换成 user 消息。
4. **压缩锁**：`compaction/start` 未匹配时 `fork`/`compactNow` 报 `busy`；子会话的 `session/end-seed {inherited:true}` 之前的陈旧锁会被正确忽略（已设计）。
5. **`compactRegion` 要求开放轮次、`compactNow` 要求 idle agent**：`context_compact` 走 fork 路径而非 `compactRegion`，避免该限制。
6. **KV cache**：分支摘要是追加（安全）；shake/superseded 剪枝是替换（从该点起失效）——pi-context 的"缓存冷时再改写"在 DSH 暂无信号，先保守。
7. **会话格式**：plugin record 不进 released schema（安全）；header 新字段需 V5 + reader-compat 评审。
8. **磁盘**：每个分支复制前缀；长会话 × 多分支会放大（zstd 压缩缓解）。可在 Phase 4 评估"前缀引用 + 惰性物化"。

---

## 6. 分期建议

| 阶段                               | 内容                                                                                                                                                                                         | 产出                | 粗估     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------- |
| **Phase 0 验证**                   | 用现有 `session.fork({atSeq})` 在开放轮次中间 fork、在压缩后 fork、对多个 idle agent 连续调用 `compactNow()`；记录 KV cache/持久化/标题递增行为                                              | 验证笔记            | 1–2 人日 |
| **Phase 1 谱系 + 回溯 UX**         | `session-tree`（记录/索引/`fork` with summarize）、`/rewind`、消息行「从此分支」、会话头面包屑、树面板；可选上游 `api-session/forked` 事件                                                   | 可用 bundle         | 5–8 人日 |
| **Phase 2 标签/时间线/agent 工具** | label 记录、`session_checkpoint`/`session_tree`/`session_timeline`/`session_compact` 工具 + skill                                                                                            |                     | 3–5 人日 |
| **Phase 3 压缩增强 + 批量**        | `pruneThresholdRatio` 阶梯、superseded 策略、`session_recall`、批次摘要、`compact --all`（活跃 agent）                                                                                       |                     | 5–8 人日 |
| **Phase 4 可选核心化**             | ~~`SessionHeader.forkSource`（V5）~~ 已取消：谱系复用既有 `parentSession` 字段，无需上游；冷会话批量压缩维护任务；持久化 `workspace-changes` 快照以支持文件回滚（本次范围外，hook 点已存在） | 维护任务 / 另立需求 | 另估     |

---

## 7. 未核实清单

- DSH `usage` 是否携带 provider 缓存命中字段（决定 cache-aware 剪枝能否实现）。
- `plugin:` 记录在 `dsh-session-format-*` 迁移链中的保留策略（README 称"尽力而为保留"）。
- DSH 子代理会话是否可以安全 `compactNow()`（子代理 agent 的 idle 判定与父级通知 interplay）。
- pi：`/tree` 回到 compaction 之前后"完整回放并可能再次 compaction"为源码推导，未实际运行验证。
- `@timmyjl12/pi-context` GitHub 404，无法查看 issues/tests/schema 原文；`runtime/controller.ts`（113KB）仅读约 60%。
- `pi-workspace-history` 的钩子注册名与 `/tree` 覆盖方式（源码中段截断）。
- `pi-wtf` × `pi-workspace-history` 同装时 `navigateTree` 的交互。
- 各阶段人日为粗估，未做 spike 验证。

---

## 8. 来源

**DSH（本地安装 0.2.2-rc.5）**

- `docs/subsystems/session.zh.md`、`compaction.zh.md`、`session-projection.zh.md`、`persistence.zh.md`、`subagent.zh.md`、`storage.zh.md`
- `docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.zh.md`
- `node_modules/@deepseek-ai/dsh-session/README.zh.md`（L80-84 fork、L206-209 已知限制）、`src/index.ts` L1483-1535、`src/fork.ts`
- `dsh-api-session-controller/src/commands.ts` L230-312、`lib/types/types.d.ts` L301-312
- `dsh-compaction-basic/README.zh.md`、`dsh-session-checkpoint-policy/README.zh.md`、`dsh-subagent-fork-in-process/README.zh.md`、`dsh-session-query/README.zh.md`、`dsh-workspace-changes/README.zh.md`、`dsh-client-ui-workspace/README.zh.md`

**pi 核心**

- [session-manager.ts](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts) · [agent-session.ts](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/agent-session.ts) · [compaction.ts](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/compaction/compaction.ts) · [branch-summarization.ts](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/compaction/branch-summarization.ts) · [extensions/types.ts](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/extensions/types.ts)
- [session-format.md](https://docs.pi.dev/latest/session-format) · [compaction.md](https://docs.pi.dev/latest/compaction) · [sessions.md](https://docs.pi.dev/latest/sessions) · [extensions.md](https://docs.pi.dev/latest/extensions)
- [0.31.0 release notes](https://pi.dev/changelog/releases/0.31.0) · [CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)
- [examples/extensions/git-checkpoint.ts](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/extensions/git-checkpoint.ts)

**插件**

- `pi-context`（ttttmr）：[npm](https://www.npmjs.com/package/pi-context) · [repo](https://github.com/ttttmr/pi-context) · [src/index.ts](https://raw.githubusercontent.com/ttttmr/pi-context/1c0a43c3d73e9459bd8af8a5373c750fded3e97d/src/index.ts)
- `@timmyjl12/pi-context`：[npm](https://www.npmjs.com/package/@timmyjl12/pi-context) · [pi.dev](https://pi.dev/packages/@timmyjl12/pi-context) · [源码 via jsDelivr](https://cdn.jsdelivr.net/npm/@timmyjl12/pi-context@0.3.4/index.ts)
- `@deathbeam/pi-context`：[npm](https://www.npmjs.com/package/@deathbeam/pi-context) · [repo](https://github.com/deathbeam/pi-packages)
- `pi-context-prune`：[npm](https://www.npmjs.com/package/pi-context-prune) · [repo](https://github.com/championswimmer/pi-context-prune) · [README](https://raw.githubusercontent.com/championswimmer/pi-context-prune/3a9b6c81ec2d41afb1f95448450ede3315cae451/README.md)
- `pi-wtf`：[npm](https://www.npmjs.com/package/pi-wtf) · [repo](https://github.com/travisp/pi-wtf) · [README](https://raw.githubusercontent.com/travisp/pi-wtf/main/README.md)
- `pi-workspace-history`：[npm](https://www.npmjs.com/package/pi-workspace-history) · [repo](https://github.com/wcldyx/pi-workspace-history)
- [npm search pi-context](https://registry.npmjs.org/-/v1/search?text=pi-context&size=20)
