# 项目规划：dsh-session-tree 与 dsh-compaction-plus

| 项       | 内容                                                                                 |
| -------- | ------------------------------------------------------------------------------------ |
| 文档版本 | v0.1                                                                                 |
| 日期     | 2026-12-03                                                                           |
| 关联     | [PRD.md](./PRD.md) · [PLUGIN-SPLIT.md](./PLUGIN-SPLIT.md) · [REPORT.md](./REPORT.md) |
| 适用基线 | DSH 0.2.2-rc.5（`engines.dsh` 下限）；Node 24；pnpm                                  |
| 范围说明 | 本文只做规划；本会话不改动 DSH、profile 或任何包                                     |

---

## 当前上下文管理方案

`dsh-session-tree-bundle` 加载 `dsh-context-management`。后端以本机 Pi 1.7.0、`pi-context` 2.3.0 和 `pi-context-prune` 3.2.1 的工作流为参考。本文其余部分保留原先两个仓库的规划，Repo B 的提前剪枝阈值属于 `dsh-compaction-plus`。

- 上下文检查、里程碑和原文检索由 `/context`、`context_timeline`、`context_checkpoint` 和 `context_tree_query` 提供。
- 默认在 `context_checkpoint` 之后摘要同一用户轮次内已完成的工具输出。触发方式、批次、摘要路由、用量与因体积跳过的结果按会话保存。`/pruner` 和 `/context` 提供文本交互。
- `context_compact` 使用模型主动提供的交接摘要，在当前步骤全部结束后更新当前会话，并由正常的下一步模型请求续跑。事件日志保存原文，只有模型上下文采用替换节点。
- DSH 预设的原生 `compaction-basic` 提供 `/compact`、窗口压力压缩与溢出重试，沿用 DSH 的窗口预算和近期尾部保留策略。旧 `session_compact` 仍用于创建子会话。

## 0. 已确定的决策（输入）

| #   | 决策                                                                      | 对规划的影响                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | 谱系进 `SessionHeader`；**修正：不依赖上游合入**（官方仓库不收非成员 PR） | 复用**既有** header 字段 `parentSession`：插件经 `ctx.agents.create({ meta: { parentSession } })` 写入，核心只校验其为字符串（`dsh-session/src/index.ts` L123、L1277），V4 持久化 schema 已含该字段；切点 = 既有 `inheritedEventCount − 1`。storage domain 只存 `reason` / 标签 / 切点缓存 |
| D2  | `/compact-all` 独立命令                                                   | compaction 组保留 `dsh-command-compact-all`；不改动随附 `dsh-command-compact`                                                                                                                                                                                                              |
| D3  | 做成 `session_timeline` 工具（合并 recall）                               | session-tree 组新增 T11；compaction 组删除 C6；两组零交叉依赖                                                                                                                                                                                                                              |
| D4  | 两个独立 repo，CI/CD 自动发版 npm，确保可安装                             | 本文主体                                                                                                                                                                                                                                                                                   |
| D5  | 分叉时用户选择后续内容「压缩为摘要 / 完全放弃」                           | `fork` API 的 `tail` 字段；UI 对话框；Config 默认 `ask`                                                                                                                                                                                                                                    |
| D6  | 摘要模型可配置：指定已配置模型或与当前会话一致                            | T5 `summarizer.mode = 'session' \| 'fixed'`；对话框可逐次覆盖；窗口不足回退                                                                                                                                                                                                                |

---

## 1. 仓库与发布单元

|                         | Repo A：`dsh-session-tree`                                                                  | Repo B：`dsh-compaction-plus`                             |
| ----------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 工作名（GitHub）        | `dsh-session-tree`                                                                          | `dsh-compaction-plus`                                     |
| npm 发布单元            | 11 个功能包 + 1 个 bundle                                                                   | 5 个功能包 + 1 个 bundle                                  |
| 用户安装入口            | `@<scope>/dsh-session-tree-bundle`                                                          | `@<scope>/dsh-compaction-plus-bundle`                     |
| UI                      | 有（2 个 client 包）                                                                        | 无                                                        |
| 与 DSH 核心 seam 的关系 | session / session-query / storage-domain / session-projection / workspace / model-selection | compaction / tool-result-pruner / token-meter / subagents |
| 风险等级                | 中（新建会话、UI）                                                                          | 中高（改写 surface）                                      |
| 发版节奏                | 独立                                                                                        | 独立                                                      |

**为什么两个 repo（而非一个 monorepo 两组）**：两组之间没有依赖；有无 UI 导致构建链不同；风险与回滚粒度不同；DSH 升级时的兼容性破裂点不同。代价是两套 CI 模板——用一份共享的 `tooling` 模板仓库或在两仓库间复制同一份 workflow（见 §6.9）。

**scope（D4 补充）**：不使用 `@deepseek-ai`。需在 npm 创建并拥有一个 org scope（下文以 `@<scope>` 表示）；包名保留 `dsh-` 前缀以便识别：`@<scope>/dsh-session-tree`、`@<scope>/dsh-client-ui-session-tree`……DSH Loader 按**完整包名**引用行（`name: '@<scope>/dsh-session-tree'`），scope 不受限制（官方示例即 `@local/my-plugin`）。

---

## 2. 仓库结构

两个仓库同构：

```
<repo>/
├─ package.json                 # private: true; pnpm workspace root; 统一脚本
├─ pnpm-workspace.yaml          # packages/*; tooling/*
├─ tsconfig.base.json
├─ oxlint.jsonc  .editorconfig  .gitattributes  .gitignore
├─ LICENSE  README.md  README.zh.md  SECURITY.md  CONTRIBUTING.md  CODEOWNERS
├─ .changeset/
│   └─ config.json              # fixed 组（lockstep）; access: public; baseBranch: main
├─ .github/
│   ├─ workflows/ci.yml  smoke-install.yml  release.yml
│   ├─ ISSUE_TEMPLATE/  PULL_REQUEST_TEMPLATE.md  dependabot.yml(或 renovate.json)
│   └─ actions/setup-dsh/action.yml   # 复合 action：安装指定版本 DSH 到临时前缀
├─ docs/
│   ├─ PRD.md  PLUGIN-SPLIT.md  REPORT.md   # 从本调研目录同步（单一真源在此）
│   ├─ adr/0001-fork-lineage-in-storage-domain.md …
│   └─ compat-matrix.md
├─ tooling/
│   ├─ tsconfig/   (#internal, 各包 extends)
│   ├─ vitest/     (共享 preset + fixtures: 模拟 Session 日志、fork 种子)
│   └─ pack-check/ (发布物断言脚本，见 §6.3)
└─ packages/
    ├─ session-tree/                  ← T1
    ├─ session-tree-store/            ← T2（Phase 1 可并入 T1）
    ├─ session-tree-fork/             ← T3
    ├─ branch-summary/                ← T4（Phase 1 可并入 T5）
    ├─ branch-summary-llm/            ← T5
    ├─ session-tree-projection/       ← T6
    ├─ tool-session-tree/             ← T7
    ├─ tool-session-timeline/         ← T11
    ├─ command-session-tree/          ← T8
    ├─ client-ui-session-tree/        ← T9
    ├─ client-ui-session-timeline/    ← T10
    └─ session-tree-bundle/           ← B1
```

Repo B 的 `packages/` 为：`compaction-early-prune/`(C1)、`compaction-tool-result-pruner-superseded/`(C2)、`compaction-batch-summary/`(C3)、`compaction-batch/`(C4)、`command-compact-all/`(C5)、`compaction-plus-bundle/`(B2)。

每个包的内部布局（与 DSH 官方包一致，便于 `--dump-config` 与 Plugin Manager 识别）：

```
packages/<name>/
├─ package.json
├─ README.md  README.zh.md  README.i18n.yaml(可选)
├─ locale/en.json  locale/zh.json      # meta.title / meta.description / meta.detail
├─ icon.svg                              # bundle 必需；插件包可选
├─ docs/DETAIL.md                        # bundle 必需
├─ src/index.ts  src/types.ts  src/client/index.tsx(client 包) …
├─ tsdown.config.ts
└─ test/*.test.ts
```

---

## 3. 技术栈与工具链

| 关注点      | 选择                                                                            | 依据                                                              |
| ----------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 运行时      | Node 24                                                                         | 升级指南含 `v0.2.1-rc.2/node-24`；本机 DSH 运行于 Node 24.11.1    |
| 包管理      | pnpm 10（workspace）                                                            | DSH profile 本身用 pnpm；`dsh plugin --profile <p> add` 执行 pnpm |
| 语言        | TypeScript 5.x，`moduleResolution: bundler`，`verbatimModuleSyntax`             | 与 DSH 源码一致                                                   |
| 构建        | `tsdown`（产出 `lib/index.js`、`lib/client.js` + 懒加载 chunk、`lib/types/**`） | 官方 client 包 `scripts.bundle: tsdown`                           |
| 测试        | vitest（共享 preset、coverage 阈值 80% 行/分支）                                | —                                                                 |
| Lint/format | oxlint + oxfmt（或 prettier）；`tsc --noEmit` 独立 typecheck job                | DSH 源码使用 oxlint 指令                                          |
| 提交规范    | Conventional Commits + commitlint + husky                                       | 与 changesets 配合                                                |
| 版本/发版   | Changesets（fixed group，lockstep）                                             | 多包独立可发、自动 CHANGELOG                                      |
| 依赖更新    | Renovate（`@deepseek-ai/dsh-*` 分组更新 + 自动跑 smoke）                        | DSH rc 迭代快                                                     |
| 前端        | React 来自浏览器模块表（**不安装 react**）；`@types/react` 仅 devDep            | ui-plugin.md                                                      |
| CI/CD       | GitHub Actions；npm Trusted Publishing（OIDC provenance）                       | 免 token、可审计                                                  |

---

## 4. 四类包的 manifest 模板

> 以下依据本机 DSH 安装中 `dsh-experimental-terminal-bundle`、`dsh-experimental-worktree`、`dsh-experimental-tool-worktree`、`dsh-client-ui-sidebar-terminal` 的 `package.json` 实测字段整理。两条**硬规则**：
> ① `@deepseek-ai/*` 只出现在 `peerDependencies`，**绝不**出现在 `dependencies`（否则 pnpm 会把第二份 Cordis/服务装进 profile 的 node_modules，造成双实例）；
> ② `files` 必须覆盖运行所需全部文件（`lib/`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`docs/`），CI 的 pack-check 对 tarball 内容断言。

### 4.1 Host 插件（Service Definition / Provider / Consumer）

```jsonc
{
  "name": "@<scope>/dsh-session-tree",
  "version": "0.0.0", // changesets 维护
  "type": "module",
  "engines": { "dsh": ">=0.2.2-rc.5 <0.3.0", "node": ">=24" },
  "exports": {
    ".": { "types": "./lib/types/index.d.ts", "default": "./lib/index.js" },
    "./types": { "types": "./lib/types/types.d.ts", "default": "./lib/types/types.js" },
    "./package.json": "./package.json",
    "./locale/*.json": "./locale/*.json",
  },
  "files": ["lib", "locale/*.json", "src"],
  "peerDependencies": {
    "@deepseek-ai/cordis": "~4.1.0",
    "@deepseek-ai/dsh-session": ">=0.2.2-rc.5 <0.3.0",
  },
  "scripts": {
    "build": "tsdown",
    "test": "vitest run",
    "typecheck": "tsc -p tsconfig.json --noEmit",
  },
}
```

- 入口二选一：`export function apply(ctx, config)` + `export const inject` + `export const Config`；或 default export 一个 service class。
- 可选 seam 以 `peerDependenciesMeta.<pkg>.optional = true` 标注，并在代码中用 `ctx.inject([...])` 延迟激活。
- `engines.dsh` 的 semver 对 prerelease 的匹配规则（`>=0.2.2-rc.5` 是否接受 `0.2.3-rc.1`）**未核实**：CI 必须用 `node-semver` 对目标版本表实测，并据此决定范围写法。

### 4.2 Client 插件

```jsonc
{
  "name": "@<scope>/dsh-client-ui-session-tree",
  "type": "module",
  "engines": { "dsh": ">=0.2.2-rc.5 <0.3.0", "node": ">=24" },
  "dsh": {
    "client": {
      "platform": "web",
      "inject": [
        // 只排序激活，不是依赖
        "@deepseek-ai/dsh-api-session-controller",
        "@deepseek-ai/dsh-client-ui-sidebar-right",
        "@deepseek-ai/dsh-api-remotes",
        "@deepseek-ai/dsh-client-ui-theme",
        "@deepseek-ai/dsh-client-ui-workspace",
      ],
      // "external": [...]  仅非基线运行时导入
    },
  },
  "exports": {
    ".": { "types": "./lib/types/index.d.ts", "default": "./lib/index.js" },
    "./client": { "types": "./lib/types/client/index.d.ts", "default": "./lib/client.js" },
    "./locale/*.json": "./locale/*.json",
    "./package.json": "./package.json",
  },
  "files": ["lib", "locale/*.json", "src"],
  "peerDependencies": { "@deepseek-ai/cordis": "~4.1.0" },
  "scripts": { "build": "tsdown", "watch": "tsdown --watch" },
}
```

- `index.js` 仅 `export function apply() {}`；懒加载工厂 id = 包名；React 与宿主 UI 一律 external。
- 共享的 Remote 客户端类型来自 Host 包的 `./types` 子路径（`import type`），不把 Host 包加进 client bundle。

### 4.3 Bundle

```jsonc
{
  "name": "@<scope>/dsh-session-tree-bundle",
  "type": "module",
  "engines": { "dsh": ">=0.2.2-rc.5 <0.3.0", "node": ">=24" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "exports": {
    ".": "./index.js",
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./locale/*.json": "./locale/*.json",
    "./package.json": "./package.json",
  },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg"],
  "dependencies": {
    // 本仓库的插件包：随 bundle 装进 profile
    "@<scope>/dsh-session-tree": "workspace:*",
    "@<scope>/dsh-session-tree-fork": "workspace:*",
    "…": "workspace:*",
  },
  "peerDependencies": { "@deepseek-ai/cordis": "~4.1.0" },
}
```

- `workspace:*` 在 publish 时被 pnpm 改写为精确版本（lockstep 保证一致）。
- `locale/en.json`：`{ "meta": { "title": "Session tree", "description": "…", "detail": "docs/DETAIL.md" } }`，`zh.json` 同构；`icon.svg` ≤ 256 KiB。
- 官方 bundle 也用 `dependencies` 携带其插件包（`dsh-experimental-terminal-bundle` → `dsh-tool-terminal` 等），与本模板一致。

### 4.4 `cordis.patch.yml` 约定

- 行 `id` 全局唯一且稳定（用户 patch 以 id 覆盖）；`name` 为完整 npm 名；`config` 只写非默认值。
- 对 DSH 随附行（如 `compaction-tool-result-pruner`）的覆盖需 `override` 整个 `config`，并在 bundle 文档中写明"与随附 pruner 互斥"。
- 顺序敏感处（C1 的 pre-step 监听需早于 `dsh-compaction-basic`）在 patch 中显式排列并加注释。

---

## 5. 版本与兼容策略

| 项           | 策略                                                                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 仓库内版本   | Changesets fixed group：一个 repo 内所有包同版本发布（lockstep），减少 peer 解析歧义                                                                  |
| 跨仓库       | 独立版本；互不依赖                                                                                                                                    |
| 0.x 语义     | 破坏性变更升 minor；1.0 后按 semver                                                                                                                   |
| 预发布       | Changesets pre mode → `next` dist-tag；稳定后 `exit pre` 发 `latest`                                                                                  |
| DSH 兼容范围 | `engines.dsh` + peer 范围 `>=0.2.2-rc.5 <0.3.0`；每次 DSH 新 rc 发布，Renovate 开 PR 跑 smoke；通过则扩范围                                           |
| 兼容矩阵     | `docs/compat-matrix.md`：行 = 本包版本，列 = 已验证 DSH 版本（至少 rc.5 与最新 rc）                                                                   |
| 破裂处理     | `npm deprecate <ver> "<reason>; use x.y.z"`；README 顶部公告；matrix 标红                                                                             |
| 数据兼容     | `session_tree` storage domain 带 `version`；不兼容时 `backup-and-skip`；谱系真相在会话 header（`parentSession`），域丢失只影响 `reason`/标签/切点缓存 |

---

## 6. CI（`ci.yml`，PR 与 push to main）

### 6.1 触发与并发

`on: pull_request`、`on: push: branches: [main]`；`concurrency: ${{ github.workflow }}-${{ github.ref }}` 取消过期运行。

### 6.2 Job 矩阵

| Job                    | Runner                   | 内容                                                                                        | 必过                                    |
| ---------------------- | ------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------------- |
| `lint`                 | ubuntu                   | `oxlint`、`oxfmt --check`、`tsc --noEmit`（`pnpm -r typecheck`）                            | 是                                      |
| `unit`                 | ubuntu                   | `vitest run --coverage`；上传 coverage；阈值 80%                                            | 是                                      |
| `build`                | ubuntu                   | `pnpm -r build`；缓存 `lib/` 供后续 job                                                     | 是                                      |
| `pack-check`           | ubuntu                   | `pnpm -r pack` → 断言 tarball（§6.3）                                                       | 是                                      |
| `smoke-install`        | ubuntu / macos / windows | 对 **DSH rc.5** 与 **最新 rc** 两列（§6.4）                                                 | 是                                      |
| `e2e-ui`（Phase 2 起） | ubuntu                   | Playwright：GUI 打开、slot 注册、树面板渲染、rewind 流程（mock LLM）                        | 应过（可 `continue-on-error` 直到稳定） |
| `dry-run-publish`      | ubuntu                   | 仅当 `release.yml`/`.changeset/config.json` 变更：`changeset publish --dry-run`（无 token） | 是                                      |

### 6.3 `pack-check` 断言清单

对每个 tarball：

1. 解包后 `package.json` 的 `dependencies` 中**没有** `@deepseek-ai/*`；
2. 含 `package.json` 声明的每个 `exports` 目标文件；
3. bundle：含 `cordis.patch.yml`、`icon.svg`、`locale/en.json`、`locale/zh.json`、`docs/DETAIL.md`；`meta.title/description/detail` 存在且 `detail` 指向的文件存在、≤ 1 MiB；
4. client 包：含 `lib/client.js`，且 `dsh.client.platform === 'web'`；
5. 每个 `cordis.patch.yml` 中的 `name` 都能在本仓库 tarball 集合或 DSH 安装中解析到（YAML 解析 + 对照 `npm ls` 的 DSH 包列表）；
6. `engines.dsh` 用 `node-semver` 对目标版本表求值为 true。

### 6.4 `smoke-install` 步骤（每个 OS × 每个 DSH 版本）

1. `actions/setup-node@v4`（Node 24，`cache: pnpm`）+ `pnpm/action-setup`；
2. 安装 DSH 到**临时前缀**：`npm i -g --prefix "$RUNNER_TEMP/dsh" @deepseek-ai/dsh@<ver>`；npm 会在 `<prefix>/bin`（Unix）或 `<prefix>`（Windows，`dsh.cmd`）生成 shim，将其加入 `PATH`——具体路径在 W0 spike 固定；
3. `export DSH_HOME="$RUNNER_TEMP/dsh-home"`（隔离，不触碰 runner 家目录；`dsh --help` 与 dsh-doc 均以 `$DSH_HOME/profiles` 定位 profile，但自定义值的隔离效果在 W0 验证）；
4. 创建一次性 profile：`dsh ci-smoke --from-default-profile web --dump-config > /dev/null`；
5. 安装：`dsh plugin --profile ci-smoke add file:<repo>/packages/<bundle>`（本地目录）——对发布验证改用 `<bundle-tarball>.tgz` 或 `@<scope>/<bundle>@<ver>`；
6. 组合校验：`dsh --profile ci-smoke --dump-config` 必须包含 bundle 的每个行 `id` 与正确 `name`；
7. **激活校验**（Tier 2）：后台启动 `dsh --profile ci-smoke web`，轮询 GUI 端口返回 200（超时 90 s），抓取日志断言没有 `failed`/`activation` 错误且包含本插件 `applied`；随后 kill。端口与日志格式**未核实**，在 W0 spike 固定；
8. （Tier 3，可选）`dsh --profile ci-smoke headless "..."` 跑一条提示词，需 mock LLM——`dsh-sdk-minimal`/`dsh-headless` 是否自带 mock provider **未核实**；
9. 上传 `$DSH_HOME/logs` 与 `--dump-config` 输出为 artifact（失败时诊断）。

### 6.5 缓存

`actions/setup-node` 的 `pnpm` 缓存（`pnpm-lock.yaml` key）；DSH 安装缓存按 `<ver>` key 缓存 `RUNNER_TEMP/dsh`。

### 6.6 分支保护

main：PR 必过 `lint/unit/build/pack-check/smoke-install`；1 review；CONVENTIONAL COMMIT 强制；禁止 force push。

### 6.7 Renovate

`renovate.json`：`@deepseek-ai/dsh-*` 与 `@deepseek-ai/dsh@<ver>`（smoke 矩阵）分组；`schedule: weekly`；`automerge` 仅 patch 且 smoke 全绿；prerelease 版本单独规则（`rangeStrategy: pin`）。

### 6.8 可复用复合 action

`.github/actions/setup-dsh/action.yml`：输入 `dsh-version`，输出 `dsh` 可执行路径与 `DSH_HOME`；两仓库各放一份（或第三个极小的 `dsh-ci-actions` 仓库发布为 ASM action——建议 Phase 2 再抽）。

### 6.9 两仓库的 workflow 同步

以 Repo A 为真源，Repo B 用一个 `tooling/sync-ci.mjs` 脚本（或 Renovate 的 `local>...` 预设）比对 `.github/` 差异并在 PR 中提示漂移；不在 Phase 1 引入 git submodule。

---

## 7. CD（`release.yml`）

```yaml
# 两个触发点
on:
  push: { branches: [main] } # ① changesets/action：有待发 changeset → 开/更新 "Version Packages" PR
  pull_request: { types: [closed], branches: [main] } # ② "Version Packages" 合并 → 发布
```

发布流程：

1. `changesets/action@v1`：`publish: false`（仅版本 PR）或 `publish: true`（合并即发）——选 **`publish: true` + `id-token: write` + `environment: release`**，一步到位；
2. 前置：`pnpm -r build` → `pack-check` → **`changeset publish`** 自动带 `--provenance`（npm ≥ 10，`NODE_AUTH_TOKEN` 不再需要；用 npm Trusted Publishing 绑定 `environment`）；
3. 后置：`npm view <pkg>@<ver> --json` 断言 `dist.attestations.provenance` 存在；创建 GitHub Release（正文 = CHANGELOG 段）；更新 `docs/compat-matrix.md`；
4. **发布后验证 job**：在全新 runner 上对 3 OS 执行 `dsh plugin --profile ci-smoke add @<scope>/<bundle>@<ver>` + `--dump-config` 断言；失败 → 自动 `npm deprecate` 并开 issue；
5. 回滚：npm 不允许撤回超过 72 h 的版本；用 deprecate + 补丁版本；CHANGELOG 记录。

预发布：维护者在 main 上 `changeset pre enter next` → 之后发到 `next`；`changeset pre exit` 时自动升稳定版发 `latest`。

---

## 8. 安装与使用路径（面向用户）

| 场景                  | 操作                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| GUI 安装              | **Plugins › Add plugin**，粘贴 npm 包名或本地目录（按 DSH 当前版本的 Add plugin 支持范围）                  |
| CLI 安装              | `dsh plugin --profile web add @<scope>/dsh-session-tree-bundle`                                             |
| 升级                  | `dsh plugin --profile web add @<scope>/dsh-session-tree-bundle@latest`（或 `update`）                       |
| 仅 Host 子集（无 UI） | 自写 overlay：`dsh --profile headless --patch ./tree-host-only.yml`，patch 只含 T1/T2/T3/T4/T5/T7/T8/T11 行 |
| 前置条件              | DSH ≥ 0.2.2-rc.5；Node 24；pnpm 在 PATH；UI 需 web profile                                                  |
| 首次使用              | 新建会话后：消息行「从此分支…」、`/rewind`、右侧栏「会话树」；`/tree` 打开面板                              |
| 卸载                  | Plugins 中移除 bundle；已创建的分支会话与 storage domain 数据保留（文档明示清理方法）                       |

---

## 9. 谱系载体：复用 `meta.parentSession`（无需上游）

**结论：不需要 DSH 官方合入任何更改。** 之前设想的 `SessionHeader.forkSource` 上游 PR（原 Track C）取消，改为复用现有字段。

### 9.1 事实依据（本机 0.2.2-rc.5 源码）

- `CreateSessionOptions.meta.parentSession` 是公开选项；`SessionStore.create` 只校验 `parentSession` 为字符串（`dsh-session/src/index.ts` L123-124），并原样写入 header（L1277），**不要求** `origin: 'subagent'`。
- `docs/persistence-schema.json` 的当前 header 对象含可选 `parentSession`（string）→ 无格式变更、旧 reader 可读。
- `SessionHeader.parentSession` 的 JSDoc：「Presence alone does not classify a Session as a subagent; use `origin` for that distinction」；`independent-session-forks` 指南要求消费方以 `origin === 'subagent'` 判定子代理，并明确「已有日志保留记录中的元数据」。
- 已核对的官方消费方均以 `origin` 为准：客户端列表缩进（`lineage.ts`）、`ArchivedSessionGate`、subagent 身份（要求自身事件区间内的 descriptor）、SDK `subagent.started`。
- 切点无需新字段：`inheritedEventCount` 已随日志存储；`atSeq = inheritedEventCount − 1`。

### 9.2 得到什么

| 能力        | 效果                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------- |
| 零 I/O 列表 | `ctx.sessionPersistence.list()` 的 header 即含父 id 与 `isSeeded`                           |
| 原生追踪    | `ctx.sessionQuery.traceSession` 与 `dsh-tool-session-query` 的 `session_trace` 直接看到树边 |
| 随会话迁移  | 导出/导入会话文件时谱系随之移动（storage domain 做不到）                                    |
| 无格式风险  | 不新增字段、不升 `SESSION_FORMAT_VERSION`                                                   |

### 9.3 代价与风险（明示）

- **与官方方向相悖**：2026-10-23「普通 fork 是独立 Session」决策刻意停止记录普通 fork 来源。我们写入 `parentSession` 不违反契约（字段文档允许、消费方已迁移），但是"逆风"使用；若官方未来在 header 校验中拒绝非子代理的 `parentSession`（与他们"保留历史元数据"的承诺相悖，概率低），谱系会退化为 storage。
- **`reason` 不在 header**：`'user-rewind' | 'agent-compact'` 等仍需 storage domain（可作为标签/缓存的一部分）；header 只有父 id。
- **切点需读句柄**：`list()` 不返回 `inheritedEventCount`；树视图的切点来自 fork 时写入 storage 的缓存，缺失时才 `open(id, 'read')` 取句柄上的 `inheritedEventCount`（不读正文）。
- **官方 fork 不经插件**：UI 行内 Fork / `session.fork` 创建的子会话有 `isSeeded` 但无 `parentSession` → 树中显示为「来源未记录的分支」节点；可在 Phase 2 提供前缀匹配启发式恢复（FR-T6）。

### 9.4 缓解

- Config `lineageCarrier: 'header' | 'storage'`（默认 `header`）；DSH 若拒绝写入，自动降级并提示。
- smoke-install 增加断言：经插件 fork 一次 → 重新 `list()` → 子会话 header 含 `parentSession` 且 `origin` 为空；重启后 `traceSession` 返回该边。
- 兼容矩阵新增一列「header 谱系往返」。

### 9.5 storage domain 的最终职责（缩小）

仅存：`reason`、标签 `(sessionId, seq, name)`、切点缓存 `atSeq`、`orphan` 标记。丢失不影响树的主结构。

---

## 10. 里程碑与排期

人力假设：1 名主开发（可加 1 名做 UI/测试）。粗估，未做 spike 校准。

| 周    | 交付                        | 内容                                                                                                                                                                                                                       |
| ----- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W0    | 两仓库脚手架 + 发版链路打通 | monorepo、tooling、CI 全矩阵、changesets、复合 action；各发一个 **空的 `0.0.1`** bundle（只含 patch 与 locale）验证 publish→provenance→`dsh plugin add`→`--dump-config` 全链路；固定 smoke 的端口/日志/DSH_HOME 等未核实项 |
| W1–W2 | **M1**（session-tree）      | 起步 6 包：T1(+T2)、T3、T5(+T4)、T8、T9、B1；PRD FR-T1~T4、R、S1~S3、S6(Config)、U1~U4、U6、K1~K2；发 `0.1.0-next.1`                                                                                                       |
| W3    | compaction-plus 子集        | C1、C4、C5、B2（无 UI、低风险）；FR-C1、B、K4；spike `compactRegion@turn-stopping`；发 `0.1.0-next.1`                                                                                                                      |
| W4–W5 | **M2**（session-tree）      | T6、T7、T11、T10；对话框逐次覆盖摘要模型；FR-T5、S4~S5、L、U5、A、K3；`0.2.0-next.1`                                                                                                                                       |
| W6    | compaction-plus C2/C3       | superseded pruner、批次摘要；`0.2.0-next.1`                                                                                                                                                                                |
| W7    | 稳定化                      | e2e-ui、文档、DETAIL、compat matrix 扩展；两边发 `1.0.0`（或 `0.x` 稳定）                                                                                                                                                  |
| 持续  | DSH 版本跟踪                | Renovate + smoke 矩阵；smoke 中断言 header 谱系往返；若 DSH 未来提供专用来源字段则切换读取                                                                                                                                 |

并行度：Repo A 与 Repo B 可由两人并行。无上游依赖。

---

## 11. 风险（交付特有）与缓解

| 风险                                                   | 缓解                                                                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| DSH 未来在 header 校验中拒绝非子代理的 `parentSession` | 与官方"保留历史元数据"承诺相悖，概率低；Config `lineageCarrier: 'header' \| 'storage'` 一键降级；smoke 断言往返 |
| DSH rc 迭代导致 seam API 变化                          | peer 范围 + Renovate + smoke 矩阵两列（rc.5、最新 rc）；`engines.dsh` 阻断不兼容安装                            |
| semver 对 prerelease 的匹配误判                        | `engines.dsh` 范围用 `node-semver` 在 CI 实测；文档写明                                                         |
| 误把 `@deepseek-ai/*` 放进 `dependencies` 造成双实例   | pack-check 断言 ①                                                                                               |
| Windows 下 `dsh` shim / 路径 / 行尾问题                | smoke 三 OS；`.gitattributes` 固定 `* text=auto eol=lf`，`*.yml` 不得 CRLF                                      |
| npm provenance / Trusted Publishing 配置错误           | dry-run job + 发布后 `npm view` 断言 + 失败自动 deprecate                                                       |
| scope 未创建/被占用                                    | W0 第一项：创建 npm org 并验证 `npm whoami --scope <scope>`                                                     |
| UI slot API 变化                                       | e2e-ui + 对 `dsh-client-ui-*` peer 范围更窄（`>=0.2.2-rc.5 <0.2.3`）直到稳定                                    |
| storage domain schema 演化                             | `version` 字段 + `backup-and-skip` + 迁移脚本与测试                                                             |
| `compactRegion` 在 `turn-stopping` 的可用性            | W3 spike 先于 C3 实现；不可用则改为 `agent/turn-stopping` 之后的 idle `compactNow` 子集范围                     |

---

## 12. 完成定义（DoD）

**单个包**：README en/zh；`Config` 全字段进 README 表；单测 ≥ 80%；typecheck/lint 通过；pack-check 通过；smoke-install 3 OS 通过；changeset 已写；公共 API 在 `./types` 导出并有 d.ts；locale 资源完整。

**bundle**：`docs/DETAIL.md`（功能、用法、限制，只写已实现行为）；`icon.svg`；`meta.title/description/detail` en/zh；patch 中每行有注释说明可选/互斥；安装后 Plugin Manager 显示正确标题/描述/图标。

**一次发版**：Version PR 合并 → `changeset publish` 带 provenance → GitHub Release → 发布后验证 job 通过 → `compat-matrix.md` 更新 → 公告（如有破坏性变更）。

**一个里程碑**：PRD 对应 FR 全部有验收记录；未核实清单（REPORT §7）中与本里程碑相关的项已核实或转为 issue。

---

## 13. 治理

- 分支：trunk-based，短分支，squash merge；Conventional Commits 强制（commitlint）。
- 评审：至少 1 review；`CODEOWNERS` 按 `packages/<name>` 划分；seam 定义（T1/T4）与 surface 改写（C2/C3）需第二人评审。
- 设计决策：`docs/adr/`，编号连续；本调研三份文档复制为 `docs/` 真源（本机 `~/.dsh/research/session-tree/` 保留为草稿）。
- 安全：`SECURITY.md`；无 install script；依赖审计（`pnpm audit` 在 CI 为非阻断告警）；provenance 保证来源可验证。
- 社区：issue 模板（bug / 兼容性 / 功能）、Discussions 作 RFC；`CONTRIBUTING.md` 写明"先读 PRD 与 PLUGIN-SPLIT，再开 changeset"。
- 许可证：MIT；图标原创或可再分发并在 `docs/` 注明。

---

## 14. W0 启动清单（可直接执行）

1. 创建 npm org `<scope>`；创建两个 GitHub 仓库；推送脚手架。
2. 写 `tooling/`（tsconfig、vitest preset、pack-check 脚本）与复合 action。
3. 两个 bundle 各发 `0.0.1`（空 patch），跑通 `release.yml`，确认 provenance。
4. 在三 OS 上跑 smoke，记录并固化：`dsh` 全局安装后的可执行路径、`DSH_HOME` 环境变量名、web app 端口与就绪探测方式、激活日志关键字。
5. 把本文 §6.4 中所有「未核实」项转为 `docs/spike-w0.md` 的结论。
6. 开 `main` 分支保护与 Renovate。
7. 从 PLUGIN-SPLIT 起步 6 包建目录与空 manifest，跑一次全绿 CI，再开始 W1。
