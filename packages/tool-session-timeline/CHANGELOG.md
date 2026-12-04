# @modenicheng/dsh-tool-session-timeline

## 0.1.0

### Minor Changes

- [`dd67b42`](https://github.com/modenicheng/dsh-session-tree/commit/dd67b420deb5af91325f5e9a8e17c0185430588a) Thanks [@modenicheng](https://github.com/modenicheng)! - M2 of the session tree: the `sessionTimeline` projection (turns, compactions,
  branch summaries, tool-result volume), the model tools `session_tree`,
  `session_checkpoint` and `session_compact` (model-written `<branch-summary>`
  with `generatedBy: 'model'`), the `session_timeline` tool with `expand` back to
  compacted or pruned originals, and the browser timeline View with per-turn
  「回退到这一轮」menu buttons. The bundle also ships `context-management`:
  `/context` and `/pruner`, the `context_checkpoint` / `context_timeline` /
  `context_compact` / `context_tree_query` / `context_prune` tools, batched
  tool-result summarization with `t<seq>` recall, and same-session handoff
  through the native compaction lifecycle. The bundle installs all eleven
  packages.

### Patch Changes

- Updated dependencies [[`56d89a2`](https://github.com/modenicheng/dsh-session-tree/commit/56d89a2b82278cac394d3466dc2d7b274e08e774), [`dd67b42`](https://github.com/modenicheng/dsh-session-tree/commit/dd67b420deb5af91325f5e9a8e17c0185430588a)]:
  - @modenicheng/dsh-session-tree@0.1.0
  - @modenicheng/dsh-session-tree-projection@0.1.0
