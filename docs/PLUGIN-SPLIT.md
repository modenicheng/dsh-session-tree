# 插件职能拆分：Session Tree 与压缩增强

| 项                     | 内容                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文档版本               | v0.1（草案）                                                                                                                                                                                                                                                                                                                                                               |
| 关联需求               | [PRD.md](./PRD.md)（FR/NFR 编号在本文引用）                                                                                                                                                                                                                                                                                                                                |
| DSH 基线               | 0.2.2-rc.5；命名与放置遵循 dsh-doc `references/packages.md`、`practices.md`                                                                                                                                                                                                                                                                                                |
| 结论                   | **拆**。目标形态 16 个功能包 + 2 个 bundle；起步可合并为 6 个包（§7），拆分触发条件明确                                                                                                                                                                                                                                                                                    |
| 决策修订（2026-12-03） | ① `session_recall` 并入 `session_timeline` 工具（T11），C6 删除；② `/compact-all` 保持独立命令（C5）；③ 谱系进 SessionHeader **但不依赖上游**：复用既有 `parentSession` 字段（插件经 `meta.parentSession` 写入），storage domain 缩小为 `reason`/标签/切点缓存；④ 分叉时由用户选择后续内容「压缩为摘要 / 完全放弃」，摘要模型可配置（session 一致 / 指定模型，可逐次覆盖） |

---

## 1. 为什么要拆（以及怎么拆）

DSH 自身就是按**能力 seam** 组织的：`dsh-compaction`（Service Definition）→ `dsh-compaction-basic`（Provider）→ `dsh-command-compact`（Consumer）+ `dsh-compaction-tool-result-pruner` / `-image-offload`（Companion）；UI 单独成包 `dsh-client-ui-*`；模型工具单独成包 `dsh-tool-*`。本功能沿用同一套切法，拆分依据不是"文件多少"，而是：

| 原则                                    | 含义                                                                                                                    | 对应 DSH 约定                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| P-A **按变化原因切**                    | 数据模型、编排、LLM 提示词、投影、UI、工具各自因不同原因变化                                                            | seam 三分法                                                                                                                    |
| P-B **依赖只指向 Definition**           | Provider 之间互不依赖；Consumer 只依赖 Definition；可选依赖用 `inject`                                                  | "Put optional services in inject"                                                                                              |
| P-C **日志之外的状态进 storage domain** | 不新增 `SessionEventMap` 事件；父 id 复用既有 header 字段 `parentSession`，`reason`/标签/切点缓存放 `ctx.storageDomain` | practices「不要追加新 type 的事件」；`CreateSessionOptions.meta.parentSession` 为公开选项且核心只校验字符串（PROJECT-PLAN §9） |
| P-D **框架驱动、插件计算**              | 日志派生状态用 `ctx.sessionProjections` 单元；Client 只读 `wire.view`                                                   | practices「The framework drives; the plugin computes」                                                                         |
| P-E **UI 属于宿主 UI**                  | slots + theme tokens + locale；不 import client 原语包                                                                  | practices「Plugin UI is part of the Harness UI」                                                                               |
| P-F **零格式变更**                      | 不新增 `SurfaceOp`、不写 `parentSession`                                                                                | NFR-1 / independent-session-forks 决策                                                                                         |

---

## 2. 总览：两个功能组、两个 bundle

```mermaid
graph TD
  subgraph G1["session-tree 组 → dsh-session-tree-bundle"]
    direction TB
    T1["T1 dsh-session-tree<br/>def + registry: ctx.sessionTree"]
    T2["T2 dsh-session-tree-store<br/>storage domain session_tree"]
    T3["T3 dsh-session-tree-fork<br/>ctx.sessionTreeFork + Remote session.tree.*"]
    T4["T4 dsh-branch-summary<br/>def: ctx.branchSummary"]
    T5["T5 dsh-branch-summary-llm<br/>LLM 摘要 Provider"]
    T6["T6 dsh-session-tree-projection<br/>sessionTimeline (wire)"]
    T7["T7 dsh-tool-session-tree<br/>session_tree / session_checkpoint / session_compact"]
    T8["T8 dsh-command-session-tree"]
    T9["T9 dsh-client-ui-session-tree"]
    T10["T10 dsh-client-ui-session-timeline"]
    T11["T11 dsh-tool-session-timeline<br/>session_timeline（含 expand 找回原文）"]
    T2 --> T1
    T3 --> T1
    T3 -.-> T4
    T5 --> T4
    T7 --> T3
    T8 --> T3
    T9 -.->|Remote| T3
    T10 -.->|wire| T6
    T11 --> T6
    T11 -.-> T1
  end
  subgraph G2["compaction 组 → dsh-compaction-plus-bundle"]
    direction TB
    C1["C1 dsh-compaction-early-prune"]
    C2["C2 dsh-compaction-tool-result-pruner-superseded<br/>(与 basic pruner 二选一)"]
    C3["C3 dsh-compaction-batch-summary"]
    C4["C4 dsh-compaction-batch<br/>ctx.compactionBatch"]
    C5["C5 dsh-command-compact-all"]
    C5 --> C4
  end
  CORE["core: dsh-session / api-session-controller / session-query / compaction-basic / tool-result-pruner / token-meter / storage-domain / session-projection / subagents / client-ui-workspace / model-selection"]
  CORE --> G1
  CORE --> G2
```

两组之间**没有硬依赖**：没有 session-tree 也能用压缩增强；没有压缩增强也能用树。compaction 组的剪枝标记同时给出 `session_timeline expand=<seq>` 与 `session_event_read seq=<n>` 两种指针，因此不依赖 T11。

---

## 3. 包清单

### 3.1 session-tree 组（目录 `packages/session-tree/`）

| #   | 包名                                          | 角色                  | 一句话职责                                                                                              | 独立的原因                                                              |
| --- | --------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| T1  | `@deepseek-ai/dsh-session-tree`               | Service Definition    | `ctx.sessionTree`：谱系/标签数据模型、内存注册表、边界解析纯函数、`session-tree/*` 事件                 | 数据模型是最稳定的契约，所有包都依赖它                                  |
| T2  | `@deepseek-ai/dsh-session-tree-store`         | Provider              | `session_tree` storage domain 的读写、启动 hydrate、删除 GC                                             | 持久化介质/布局会变，不该牵动模型                                       |
| T3  | `@deepseek-ai/dsh-session-tree-fork`          | Consumer + Controller | `ctx.sessionTreeFork.fork()` 编排与 `session.tree.*` Remote                                             | 编排逻辑与上游 `commands.fork` 耦合，需要独立演进/替换                  |
| T4  | `@deepseek-ai/dsh-branch-summary`             | Service Definition    | `ctx.branchSummary` 接口、`branchSummarySource()` 类型化来源                                            | 摘要"是什么"与"怎么生成"分离                                            |
| T5  | `@deepseek-ai/dsh-branch-summary-llm`         | Provider              | LLM 摘要实现（purpose `branch-summary`、结构化提示词、配置）                                            | 提示词/模型路由是最常调参的部分                                         |
| T6  | `@deepseek-ai/dsh-session-tree-projection`    | Projection Provider   | `sessionTimeline` wire 单元（turn/压缩/摘要/工具体积）                                                  | 纯读模型，与编排无关；可单独加 wire key                                 |
| T7  | `@deepseek-ai/dsh-tool-session-tree`          | Consumer（模型工具）  | `session_tree` / `session_checkpoint` / `session_compact`                                               | 工具 schema 与授权层独立于 UI/命令                                      |
| T8  | `@deepseek-ai/dsh-command-session-tree`       | Consumer（命令）      | `/tree` `/rewind` `/checkpoint`                                                                         | 命令是 UI 的无界面镜像，独立发布                                        |
| T9  | `@deepseek-ai/dsh-client-ui-session-tree`     | Client UI             | 树面板、面包屑、消息行「从此分支」（含后续内容处理与摘要模型选择）、rewind 流程                         | 客户端包独立构建/HMR；按 UI 面切                                        |
| T10 | `@deepseek-ai/dsh-client-ui-session-timeline` | Client UI             | 时间线 conversation View + 标签编辑                                                                     | 与树面板不同 slot，可独立卸载                                           |
| T11 | `@deepseek-ai/dsh-tool-session-timeline`      | Consumer（模型工具）  | `session_timeline({ verbose?, expand?, scope? })`：一眼看全会话结构；`expand` 找回被剪枝/压缩遮蔽的原文 | 模型侧"时间线 + recall"合一；依赖投影与 session-query，不依赖 fork 编排 |
| B1  | `@deepseek-ai/dsh-session-tree-bundle`        | Bundle                | 组合 T1–T11 的 `cordis.patch.yml`                                                                       | 用户一键安装；可按需删行                                                |

### 3.2 compaction 组（目录 `packages/compaction/`）

| #   | 包名                                                        | 角色               | 一句话职责                                                                                               | 独立的原因                                        |
| --- | ----------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| C1  | `@deepseek-ai/dsh-compaction-early-prune`                   | Policy Consumer    | 低压力阶梯：pre-step 时压力 ∈ [prune 阈值, 压缩阈值) → `ctx.toolResultPruner.pruneSession()`，不生成摘要 | 独立于树；只依赖 pruner + token meter             |
| C2  | `@deepseek-ai/dsh-compaction-tool-result-pruner-superseded` | Provider（替代型） | 实现 `ToolResultPruner`：superseded 规则 + 复用大小规则；与 `dsh-compaction-tool-result-pruner` 二选一   | seam 单例，必须以独立 Provider 形态存在           |
| C3  | `@deepseek-ai/dsh-compaction-batch-summary`                 | Policy Consumer    | 轮次结束对超额工具结果批次调用 `ctx.compaction.compactRegion()`                                          | 触发策略独立；复用压缩 seam 不改 compaction-basic |
| C4  | `@deepseek-ai/dsh-compaction-batch`                         | Service            | `ctx.compactionBatch.compactAll({scope, concurrency})`：枚举空闲 agent（含子代理树）并 `compactNow()`    | 枚举逻辑被命令与（未来）工具/定时任务共用         |
| C5  | `@deepseek-ai/dsh-command-compact-all`                      | Consumer（命令）   | `/compact-all [scope]`（决策：保持独立命令）                                                             | 命令层独立；不改动随附的 `dsh-command-compact`    |
| B2  | `@deepseek-ai/dsh-compaction-plus-bundle`                   | Bundle             | 组合 C1–C5；标注 C2 与 basic pruner 互斥                                                                 | 一键安装                                          |

---

## 4. 包卡片

> 约定：「必须注入」用 `inject` 声明为必需；「可选注入」缺失时插件不激活或降级（NFR-11）。事件名、方法名以实现时 `cordis_inspect_query` / 包 README 为准。

### T1 `@deepseek-ai/dsh-session-tree` — 定义与注册表

- **负责**：类型；内存节点表与标签表；`record()` / `markOrphan()` / `tree()` / `lineage()` / `children()` / `labels()` / `setLabel()`；`resolveBoundary(events, hint)` 纯函数（FR-R2）；声明并发出事件。**节点表的真相来源是会话 header**：启动与 `api-session/added` 时从 `ctx.sessionPersistence.list()` / 活跃会话 header 读 `parentSession`、`isSeeded`、`inheritedEventCount`（有则用）；storage domain 仅补充 `reason`、标签与切点缓存。
- **不负责**：任何 IO（存储、LLM、agent 创建、UI）；写 header（由 T3 经 `meta.parentSession` 完成）。
- **公共 API**
  ```ts
  type ForkReason = 'user-fork' | 'user-rewind' | 'agent-compact' | 'unknown'
  interface SessionTreeNode {
    sessionId: SessionId
    parentSessionId: SessionId
    atSeq?: SessionSeq
    reason: ForkReason
    createdAt: number
    orphan: boolean
    sourceRecorded: boolean
  }
  // sourceRecorded=false：有 isSeeded 但无 parentSession（官方行内 Fork 等未经树服务创建的分支）
  interface SessionTreeLabel {
    sessionId: SessionId
    seq: SessionSeq
    name: string
    createdAt: number
  }
  interface SessionTree {
    roots: SessionTreeNode[]
    nodes: Map<SessionId, SessionTreeNode>
    edges: Array<{ parent: SessionId; child: SessionId; atSeq?: SessionSeq }>
  }
  declare class SessionTreeRegistry {
    record(node: { sessionId; parentSessionId; atSeq; reason; label? }): SessionTreeNode // 写内存 + 发事件；不写 header
    markOrphan(sessionId): void
    hydrate(records: readonly StoredRecord[], labels: readonly SessionTreeLabel[]): void
    tree(rootId: SessionId): SessionTree
    lineage(sessionId: SessionId): SessionTreeNode[] // root → leaf
    children(sessionId: SessionId): SessionTreeNode[]
    labels(sessionId: SessionId): readonly SessionTreeLabel[]
    setLabel(sessionId: SessionId, seq: SessionSeq, name: string | undefined): Promise<void> // 唯一性校验后发出事件
    resolveBoundary(
      events: readonly SessionEvent[],
      hint: { kind: 'redo-turn' | 'continue-at' | 'exact'; seq: SessionSeq },
    ): SessionSeq
  }
  ```
- **事件**：`session-tree/before-fork`（waterfall：`{ sourceSessionId, atSeq, summarize, label? }` → 可 `cancel` / 改 `summarize` / `label`，否则 `next()`）；`session-tree/forked`（emit：`{ ...node, childSessionId, summarySeq? }`）；`session-tree/recorded`（emit）；`session-tree/labelled`（emit：`{ sessionId, seq, name | undefined }`）。
- **依赖**：`@deepseek-ai/dsh-session`（类型）。
- **持久化**：无（由 T2 负责）。
- **配置**：无。
- **测试要点**：`resolveBoundary` 表驱动；标签唯一性；orphan 标记不删除子节点。

### T2 `@deepseek-ai/dsh-session-tree-store` — 持久化（缩小后的职责）

- **负责**：`ctx.storageDomain.open(defineDomain({ name: 'session_tree', version: 1, tables: { records: domainTable<SessionId, StoredRecord>(), labels: domainTable<string, SessionTreeLabel>() } }))`，`StoredRecord = { parentSessionId, atSeq, reason, createdAt, label? }`；激活时 hydrate 注册表；订阅 `session-tree/recorded` / `session-tree/labelled` / orphan 变化做 write-behind；会话删除时 GC。**header 才是谱系真相**，本域是 `reason`/切点缓存/标签的归属地；域丢失时树仍可从 header 重建（`reason` 退化为 `'unknown'`）。
- **不负责**：业务语义；写 header。
- **依赖**：`ctx.sessionTree`（必须）、`ctx.storageDomain`（必须）。
- **配置**：`writeBehindMs`（默认 500）。
- **未决**：会话删除的事件名（候选：Workspace 删除流程事件；实现时核实）。
- **测试要点**：重启后 hydrate 一致；损坏记录 `backup-and-skip`；域为空时 `tree()` 仍返回仅含 header 信息的节点。

### T3 `@deepseek-ai/dsh-session-tree-fork` — 编排与 Remote

- **负责**：`ctx.sessionTreeFork.fork(request)`：① `ctx.sessionQuery.observeSession(sourceId)` 取事件；② `resolveBoundary`；③ 发 `session-tree/before-fork`；④ 按 `request.tail` 处理被放弃区间：`'summarize'` → `ctx.branchSummary.summarize(...)`（FR-S1/S2，模型按 FR-S6 解析），`'discard'` → 无动作；⑤ `buildForkSeed(events, atSeq)`；⑥ `ctx.agents.create({ sessionId, seed, inheritedEventCount: atSeq+1, meta:{ cwd, isSeeded:true, agentPreset, parentSession: sourceId }, setup })`（`parentSession` 为既有 header 字段，核心只校验字符串；`origin` 不写），`setup` 内追加分支摘要 `user/message`（FR-S3）；⑦ `workspace.attachSession(childId)`；⑧ `ctx.sessionTree.record({ sessionId: childId, parentSessionId, atSeq, reason, label })`（写内存与 storage，不写 header）；⑨ 发 `session-tree/forked`（含 `tail`、`summarizer` 解析结果与 usage）。Remote 命名空间 `session.tree`：`fork` / `tree` / `lineage` / `labels` / `setLabel` / `observe`（stream，推 `forked`/`labelled`）/ `summarizerDefaults`（供 UI 读取 Config 默认与可用模型来源）。
- **请求形状**：`{ sessionId, atSeq?, boundary?: 'redo-turn'|'continue-at'|'exact', tail: 'summarize'|'discard', summarizer?: { mode: 'session' } | { mode: 'fixed', provider, model }, reason?: ForkReason, label?, customInstructions?, signal? }`。`ask` 只是 UI 行为，不进入 API：UI 在 Config 为 `ask` 时先弹窗再把结果作为 `tail` 传入。
- **不负责**：标题递增（沿用 `dsh-client-ui-session-controller` 客户端 fork 流程的 rename 逻辑）、导航与草稿（T9）。
- **依赖**：`ctx.sessionTree`、`ctx.sessionQuery`、`ctx.agents`（AgentRegistry）、`ctx.workspace`、`ctx.agentDefaultModel`；可选 `ctx.branchSummary`。
- **配置**：`tailPolicy`（`ask` | `summarize` | `discard`，默认 `ask`）、`lineageCarrier`（`header` | `storage`，默认 `header`；DSH 若拒绝写入 `parentSession` 时降级）。
- **错误码**：`session/fork-unavailable`、`session/not-found`、`session/migration-required`（沿用控制器词汇）、`session-tree/summary-failed`（降级而非失败）。
- **测试要点**：冷/热源一致；开放轮次切点 closers；摘要失败降级；header 含 `parentSession` 且 `origin` 为空；`lineageCarrier: 'storage'` 时不写 header。

### T4 `@deepseek-ai/dsh-branch-summary` — 定义

- **负责**：`ctx.branchSummary` 接口；`BranchSummarySource` 类型、`branchSummarySource({ fromSessionId, fromSeq, toSeq, generatedBy: 'llm' | 'model' })`、`isBranchSummarySource()`（client/wire 安全、无 Cordis 依赖的子路径导出，仿 `@deepseek-ai/dsh-compaction/checkpoint`）；`SummarizerSelection` 类型：`{ mode: 'session' } | { mode: 'fixed'; provider; model }`。
- **依赖**：`dsh-session` 类型。
- **注入方式**：T3 以可选注入消费；缺失时 `tail: 'summarize'` 降级为 `discard` 并提示（事件里记录 `summaryStatus: 'unavailable'`）。

### T5 `@deepseek-ai/dsh-branch-summary-llm` — LLM 摘要

- **负责**：实现 `summarize({ sourceSessionId, events, sourceEventSeqs, selection?: SummarizerSelection, instructions?, signal })`：解析摘要模型（FR-S6）——`session` 模式取源会话最新 `request/context` 的 provider/model，`fixed` 模式取指定对（经 `ctx.llm` 适配器注册表确认可路由与 `contextWindow`）；回放 surface 节点 0 系统提示词 + 被放弃区间消息 + 固定指令；`ctx.llm.stream()`，`purpose: 'branch-summary'`（本包通过声明合并把该键加入 `LlmRequestPurposeMap`）；返回 `ContentBlock[]` + usage + 实际使用的 `summarizer`。窗口容纳不下时：默认回退 `session` 模式并返回 `fallback: true`；`hierarchical`（分段摘要再合并）为 P2。
- **配置**：`summarizer`（默认 `{ mode: 'session' }`）、`maxTokens`（默认 8192）、`instructions`（追加到固定提示词）、`includeFileList`（从被放弃区间的 `workspace/changes` 事件提取路径列表）、`overflowPolicy`（`fallback-session` | `hierarchical`，P2）。
- **测试要点**：空区间不调用；`fixed` 不可路由时的回退与日志；`maxTokens` 截断检测；取消透传；窗口不足的回退。

### T6 `@deepseek-ai/dsh-session-tree-projection` — 时间线投影

- **负责**：注册 `ProjectionDefinition<'sessionTimeline', S>`（wire）：`init(header)`、`apply(state, event)` 折叠 `turn/start|end`、`compaction/start|summary|end`、带 `branchSummarySource` 的 `user/message`、`tool/result` 字符数；`view(state)` 输出分段数组 + `headSeq`；`stateVersion: 1`。
- **不负责**：标签（来自 Remote，客户端合并）；token 估算默认关闭（`estimateTokens: boolean` 配置，开启时在 `view` 内调用 `ctx.tokenMeter`）。
- **依赖**：`ctx.sessionProjections`（必须）；`ctx.tokenMeter`（可选）。
- **测试要点**：无关事件返回同引用；`replace` 后分段仍单调；冷读 restore 与实时一致。

### T7 `@deepseek-ai/dsh-tool-session-tree` — 模型工具

- **工具**：`session_tree()`（FR-A1）、`session_checkpoint({ name, seq? })`（FR-A2/L2）、`session_compact({ target, summary, backup_checkpoint?, tail?: 'discard', start?, prompt? })`（FR-A3/S4）。
- **授权**：仅自身会话及其谱系；跨工作区拒绝（沿用 `dsh-tool-session-query` 的 cwd 规则）。
- **依赖**：`ctx.sessionTreeFork`、`ctx.sessionTree`。
- **配置**：`allowStart`（默认 false）、`rateLimitPerTurn`（默认 3）。
- **注意**：agent 只能**创建**分支，不能切换自己所在的会话；工具描述必须说明这一点。

### T11 `@deepseek-ai/dsh-tool-session-timeline` — 模型侧时间线（含找回原文）

- **负责**：一个工具 `session_timeline({ verbose?, expand?: { seq? | callId? }, scope?: 'lineage' | 'tree', limit? })`（FR-A6）。**结构**来自 `ctx.sessionProjections.snapshot(session, ['sessionTimeline'])` 的 wire 值（T6）与 `ctx.sessionTree`（标签、兄弟分支切点）；**原文**来自 `ctx.sessionQuery.readEvent / filterEvents`（被剪枝/压缩遮蔽的 `tool/result` 原事件仍在日志中）。输出为紧凑文本：`#turn N  [user→assistant]  tool results ~12.3k chars  ▸ pruned: seq 412 (use expand=412)`、`▣ compaction @seq 380 (shadowed 24 nodes)`、`● label: auth-done @seq 295`、` ⇄ sibling: <title> cut @turn 4`，末尾给出当前压力（可选）。
- **设计要点**：工具本身不 fold 事件；`expand` 一次只展开一个目标；输出体积由 `dsh-spill-policy` 控制（本包不截断，与 `dsh-tool-session-query` 一致）；`scope: 'tree'` 只增加兄弟分支的切点与分支摘要头，不展开兄弟分支全文。
- **依赖**：`ctx.sessionProjections`（必须）、`ctx.sessionQuery`（必须）、`ctx.sessionTree`（可选，缺失时 `scope: 'tree'` 降级为 `lineage`）。
- **配置**：`maxSegments`（默认 80）、`showToolNames`（true）、`estimateTokens`（false）。
- **测试要点**：`expand` 对被 `replace` 遮蔽的节点返回原 `tool/result` 内容；`callId` 反查；`scope: 'tree'` 的授权（仅同 cwd 谱系）。

### T8 `@deepseek-ai/dsh-command-session-tree` — 命令

- **命令**：`/tree`（有 UI → 打开面板；否则文本树）、`/rewind [n]`、`/checkpoint <name> [seq]`。
- **依赖**：`ctx.sessionTreeFork`、`ctx.sessionTree`、`ctx.commands`；UI 打开动作通过 user-action / Remote 由 T9 监听（实现时按 `dsh-commands` 约定选择机制）。

### T9 `@deepseek-ai/dsh-client-ui-session-tree` — 客户端 UI

- **负责**：右侧栏「会话树」面板（FR-U2）；会话头部面包屑（FR-U1）；消息行动作「从此分支…」对话框：① 边界（重做这一轮 / 从这里继续）→ ② 后续内容处理（压缩为摘要 / 完全放弃；Config 非 `ask` 时跳过）→ ③ 摘要模型（默认来自 `session.tree.summarizerDefaults`，可逐次改；选择器数据来自 `session.modelCatalog()`）（FR-U3）；rewind 流程与 composer 回填（FR-U4）；监听 `session.tree.observe` 刷新。
- **机制**：`ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`；通过 Remote 客户端调用 `session.tree.*`；fork 后复用客户端既有 fork 标题递增流程；导航用 `ctx.uiWorkspace.openSession(childId, { beforeOpen })` 回填草稿（参照 `forkSession(id, onCreated?, options?)` 的同步准备回调模式）。
- **不做**：不 import `@deepseek-ai/dsh-client-ui-primitives`；不 fold 事件；主题 token + locale。

### T10 `@deepseek-ai/dsh-client-ui-session-timeline` — 时间线视图

- **负责**：以 conversation View（参照 `dsh-experimental-client-ui-stats` 的贡献方式）渲染 `sessionTimeline` wire 值（FR-U5）；折叠区间、压缩/摘要标记；标签编辑（调用 `session.tree.setLabel`）。
- **依赖**：`sessionTimeline` wire key（T6）；无 Host 侧逻辑。

### C1 `@deepseek-ai/dsh-compaction-early-prune`

- **负责**：串行 `agent/pre-step` 监听（不拥有决定时返回 `next()`，改写时展开 `{ ...decision }`）：用 `ctx.tokenMeter` 测量最新已记录请求 + 当前 surface；压力 ∈ [`pruneThresholdRatio`, 压缩阈值) 且 `surface.contentGeneration` 自上次未变 → `ctx.toolResultPruner.pruneSession(session)`；剪枝标记文本含 `use session_event_read seq=<n>`。
- **配置**：`pruneThresholdRatio`（0.6）、`oncePerRequestSeries`（true，对应 FR-C4）、`markerTemplate`。
- **依赖**：`ctx.tokenMeter`、`ctx.toolResultPruner`（均必须）；与 `dsh-compaction-basic` 的 pre-step 监听顺序需在 patch 中显式排列（早于压缩监听，压缩触发时跳过）。
- **测试要点**：低于阈值零写入；与压缩同触发不重复；配对平衡。

### C2 `@deepseek-ai/dsh-compaction-tool-result-pruner-superseded`

- **负责**：作为 `ctx.toolResultPruner` 的替代 Provider：在 basic 的大小规则之上增加 superseded 选择（read-after-edit / failed-then-succeeded / identical-repeat）；每条替换保留完整事件数据仅改 `content`，引用被遮蔽节点，前置 `compaction/prune` 影子价事件。
- **依赖**：`ctx.tokenMeter`（影子价）；`dsh-session` 的 `tool/call`、`tool/result`、`fs/write-intent` 等不可用——只读日志。
- **配置**：`strategies.{ readAfterEdit, failedThenSucceeded, identicalRepeat }`（默认 true）、`protectedRecentTurns`（1）、`placeholderTemplate`。
- **约束**：与 `dsh-compaction-tool-result-pruner` **二选一**（seam 单例）。
- **测试要点**：回放一致性；`toolPairingBalancedBefore/After`；不触碰 system 节点。

### C3 `@deepseek-ai/dsh-compaction-batch-summary`

- **负责**：`agent/turn-stopping` 监听：统计本 turn 的 `tool/result` 字符数；超过 `batchSummaryChars` → 以该 turn 的平衡 surface 范围调用 `ctx.compaction.compactRegion(start, end, agent, signal)`；捕获 `busy` 并跳过。
- **配置**：`enabled`、`batchSummaryChars`（8000）、`skipWhenPressureBelow`（0.3）。
- **依赖**：`ctx.compaction`、`ctx.tokenMeter`。
- **约束**：`compactRegion` 需要开放轮次 → 必须在 `turn-stopping`（而非 `turn/end`）触发；spike 验证。
- **测试要点**：不越过压缩锁；摘要失败保留原 surface；子代理默认关闭。

### C4 `@deepseek-ai/dsh-compaction-batch`

- **负责**：`ctx.compactionBatch.compactAll({ scope, concurrency, signal })`：顶层 `ctx.sessions.list()` → 解析 agent → 空闲判定；子代理 `ctx.subagents.listDescendants(rootSessionId)`；逐个 `ctx.compaction.compactNow(agent, signal)`；汇总 `{ compacted[], skipped[], failed[] }`。
- **配置**：`concurrency`（2）、`includeSubagents`（true）、`idleTimeoutMs`。
- **依赖**：`ctx.compaction`、`ctx.sessions`、`ctx.agents`、`ctx.subagents`（可选）。
- **测试要点**：运行中 agent 跳过；取消透传；无摘要模型时的整体失败语义。

### C5 `@deepseek-ai/dsh-command-compact-all`

- **负责**：`/compact-all [sessions|subagents|all]` → `ctx.compactionBatch.compactAll()` → 逐行输出结果。
- **依赖**：`ctx.compactionBatch`、`ctx.commands`。

---

## 5. Bundle 组合草案

### B1 `@deepseek-ai/dsh-session-tree-bundle/cordis.patch.yml`

```yaml
- insert:
    - id: session-tree
      name: '@deepseek-ai/dsh-session-tree'
    - id: session-tree-store
      name: '@deepseek-ai/dsh-session-tree-store'
      config:
        writeBehindMs: 500
    - id: branch-summary
      name: '@deepseek-ai/dsh-branch-summary'
    - id: branch-summary-llm
      name: '@deepseek-ai/dsh-branch-summary-llm'
      config:
        summarizer: { mode: session }
        maxTokens: 8192
    - id: session-tree-fork
      name: '@deepseek-ai/dsh-session-tree-fork'
      config:
        tailPolicy: ask
    - id: session-tree-projection
      name: '@deepseek-ai/dsh-session-tree-projection'
      config:
        estimateTokens: false
    - id: command-session-tree
      name: '@deepseek-ai/dsh-command-session-tree'
    - id: tool-session-tree
      name: '@deepseek-ai/dsh-tool-session-tree'
      config:
        allowStart: false
    - id: tool-session-timeline
      name: '@deepseek-ai/dsh-tool-session-timeline'
    - id: client-ui-session-tree
      name: '@deepseek-ai/dsh-client-ui-session-tree'
    - id: client-ui-session-timeline
      name: '@deepseek-ai/dsh-client-ui-session-timeline'
```

前置条件（由 `dsh-web-app` 已提供）：`dsh-session`、`dsh-api-session-controller`、`dsh-session-query-sqlite`、`dsh-storage-domain` + 后端、`dsh-session-projection`、`dsh-client-ui-sidebar-right`、`dsh-client-ui-workspace`。

### B2 `@deepseek-ai/dsh-compaction-plus-bundle/cordis.patch.yml`

```yaml
- insert:
    # 二选一：保留随附的 dsh-compaction-tool-result-pruner，或改用 superseded 版
    - id: compaction-tool-result-pruner
      name: '@deepseek-ai/dsh-compaction-tool-result-pruner-superseded'
      config:
        protectedRecentTurns: 1
    - id: compaction-early-prune
      name: '@deepseek-ai/dsh-compaction-early-prune'
      config:
        pruneThresholdRatio: 0.6
    - id: compaction-batch-summary
      name: '@deepseek-ai/dsh-compaction-batch-summary'
      config:
        batchSummaryChars: 8000
    - id: compaction-batch
      name: '@deepseek-ai/dsh-compaction-batch'
      config:
        concurrency: 2
    - id: command-compact-all
      name: '@deepseek-ai/dsh-command-compact-all'
```

前置条件：`dsh-compaction-basic`、`dsh-token-meter`、`dsh-subagent`（如需子代理范围）。

---

## 6. 与现有包的关系与上游建议

| 现有包                                                         | 关系                                                                                                                                                                    | 建议                                                                                                                                                                      |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dsh-api-session-controller`（`commands.fork`）                | T3 复制其编排（observe → seed → agents.create → workspace attach），并额外传 `meta.parentSession`                                                                       | 官方 fork 不写来源（2026-10-23 决策）；本插件作为可选增强写入既有字段。**不依赖上游改动**；若未来官方提供 `setup` 透传或 `api-session/forked` 事件，T3 可简化，但不是前提 |
| `dsh-client-ui-session-controller` / `dsh-client-ui-workspace` | 已有行内 Fork（最近已完成轮次、标题递增、不导航）                                                                                                                       | T9 复用其 fork+rename 流程；长期可把「从此分支」上游进行内动作                                                                                                            |
| `dsh-tool-session-query`                                       | `session_event_read` / `session_event_trace` 已能找回被遮蔽原文；`session_trace` 基于 `parentSession`——插件 fork 写入了该字段，因此**原生可见**树边；官方 fork 仍不可见 | T11 的 `session_timeline` 以结构化方式承载同一能力并补 `callId` 反查与 `scope: 'tree'`；仅安装 compaction 组时仍可用 `session_event_read`                                 |
| `dsh-compaction-basic`                                         | 不改动；C3 经 `compactRegion` 复用其锁/摘要/持久化                                                                                                                      | 无                                                                                                                                                                        |
| `dsh-compaction-tool-result-pruner`                            | C2 是替代 Provider；C1 对两者都兼容                                                                                                                                     | 若上游在 pruner 增加 strategy 注册点，C2 可改为组合而非替代                                                                                                               |
| `dsh-session-projection` / `-cache`                            | T6 按 `ProjectionDefinition` 注册，自动获得检查点与冷读                                                                                                                 | 无                                                                                                                                                                        |
| `dsh-experimental-client-ui-stats`                             | T10 的 conversation View 贡献方式参照                                                                                                                                   | 无                                                                                                                                                                        |
| `dsh-workspace-changes`                                        | 未来 N2（文件回滚）的 hook 点：持久化其快照                                                                                                                             | 另立需求                                                                                                                                                                  |
| `dsh-subagent-fork-in-process`                                 | 子代理 fork 不经树服务，不记录谱系（保持 `origin: 'subagent'` 语义）                                                                                                    | 可选：在树面板以不同样式显示子代理                                                                                                                                        |

---

## 7. 起步合并建议（避免一开始就 16 个包）

完整拆分是**目标形态**；第一个可用版本可按"变化原因尚未分叉"合并，等触发条件出现再拆：

| 起步包                                   | 合并了  | 拆出触发条件                                        |
| ---------------------------------------- | ------- | --------------------------------------------------- |
| `dsh-session-tree`（含存储）             | T1 + T2 | 需要第二种存储后端，或实现 `/tree rebuild`（FR-T6） |
| `dsh-session-tree-fork`                  | T3      | 不合并（与上游耦合点必须隔离）                      |
| `dsh-branch-summary-llm`（导出定义类型） | T4 + T5 | 出现第二种摘要器（规则型 / 便宜模型）时拆出 T4      |
| `dsh-command-session-tree`               | T8      | 不合并                                              |
| `dsh-client-ui-session-tree`             | T9      | 不合并                                              |
| `dsh-session-tree-bundle`                | B1      | —                                                   |

起步 6 个包即可交付 M1（FR-T1~T4、R、S1~S3、U1~U4/U6、K1~K2）。M2 再加入 T6、T7、T10 与 T3 的 `observe` 流；M3 加入 C 组。

---

## 8. 分期映射

| 阶段          | 包                                                                                     | 需求                                                                               |
| ------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Phase 0       | 无新包；spike 验证 `fork({atSeq})`、`compactNow()`、`compactRegion` 于 `turn-stopping` | —                                                                                  |
| Phase 1（M1） | 起步 6 包                                                                              | FR-T1~T4、R1~R4、S1~S3、S6（Config 级 session/fixed + 窗口回退）、U1~U4、U6、K1~K2 |
| Phase 2（M2） | +T6、T7、T11、T10、T8 的 `/checkpoint`、T3 `observe`                                   | FR-T5、S4~S5、S6（对话框逐次覆盖模型）、L1~L4、U5、A1~A4、A6、K3                   |
| Phase 3（M3） | C1~C5、B2                                                                              | FR-C1~C5、B1~B2、K4                                                                |
| Phase 4（M4） | T2 拆出、`hierarchical` 摘要、`/tree rebuild`                                          | FR-T6、A3 `start`、A5、S6 P2                                                       |

---

## 9. 命名与放置约定

- 目录：`packages/session-tree/<name>/`（新组，与 `packages/session-query/` 平级）、`packages/compaction/<name>/`（并入现有组）。
- 若作为实验性上游包：加前缀 `@deepseek-ai/dsh-experimental-*`（如 `dsh-experimental-session-tree`），稳定后去前缀；若仅本地使用：`@local/dsh-*` + 工作区 bundle，经 **Plugins › Add plugin** 安装。
- 每个包附 `README.md` / `README.zh.md` / `detail/DETAIL.md`（UI 包另附 `preview.svg`）、locale 资源；Config 字段全部进配置目录。
- 每个包一个 Cordis 入口；UI 包的 client 模块经 `dsh.client` 声明加载，不作为其他包的依赖。
