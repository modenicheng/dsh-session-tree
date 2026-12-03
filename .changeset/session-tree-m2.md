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
'@modenicheng/dsh-session-tree-bundle': minor
---

M2 of the session tree: the `sessionTimeline` projection (turns, compactions,
branch summaries, tool-result volume), the model tools `session_tree`,
`session_checkpoint` and `session_compact` (model-written `<branch-summary>`
with `generatedBy: 'model'`), the `session_timeline` tool with `expand` back to
compacted or pruned originals, and the browser timeline View with per-turn
「回退到这一轮」buttons plus the「回退上一轮」header action. The bundle installs
all ten packages.
