---
'@modenicheng/dsh-session-tree': minor
'@modenicheng/dsh-session-tree-fork': minor
'@modenicheng/dsh-branch-summary-llm': minor
'@modenicheng/dsh-command-session-tree': minor
'@modenicheng/dsh-client-ui-session-tree': minor
'@modenicheng/dsh-session-tree-projection': minor
'@modenicheng/dsh-tool-session-tree': minor
'@modenicheng/dsh-tool-session-timeline': minor
'@modenicheng/dsh-client-ui-session-timeline': minor
'@modenicheng/dsh-context-management': minor
'@modenicheng/dsh-session-tree-bundle': minor
---

M2 of the session tree: the `sessionTimeline` projection (turns, compactions,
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
