# @modenicheng/dsh-tool-session-tree

Model tools over the session tree (PLUGIN-SPLIT T7, FR-A1–A4):

- **`session_tree()`** — this conversation's ancestor chain, direct child
  branches (cut positions, reasons, orphan flags) and named checkpoints.
- **`session_checkpoint({ name, seq? })`** — name one position of this
  conversation. The position defaults to the latest `tool/result` or
  `assistant/message` seq (FR-L2).
- **`session_compact({ target, summary, backup_checkpoint?, tail?,
  start?, prompt? })`** — compact the conversation: fork a child at `target`
  (checkpoint name, digit seq, or `root`) through `ctx.sessionTreeFork.fork`
  with `tail: 'discard'`, then inject the `summary` the model wrote as the
  child's `<branch-summary>` message with
  `branchSummarySource({..., generatedBy: 'model'})` (FR-S4) — the same
  message path the fork's own summarizer uses (FR-S3). `backup_checkpoint`
  names the cut position through the fork's own label option. `start` +
  `prompt` start the child **only when the row's `allowStart` is true**
  (default false).

## What the tools cannot do

The agent can **create** branches; it cannot switch its own session to
another branch, and none of the tools takes a session-id argument: every tool
reads only the calling agent's own session and its lineage (FR-A4), and the
compact fork target is pinned to `exec.agent.session.id`.

## Config

| field              | default | effect                                                       |
| ------------------ | ------- | ------------------------------------------------------------ |
| `allowStart`       | `false` | Whether `session_compact` may start the child with `prompt`. |
| `rateLimitPerTurn` | `3`     | Mutation calls (`checkpoint` + `compact`) allowed per turn.  |

The tools are registered like `dsh-tool-session-query` ships its own: one
profile-level registration per definition on `ctx.tools`, visible to every
agent scope, with the calling agent resolved per call from `exec.agent`.
