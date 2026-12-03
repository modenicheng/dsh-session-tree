# @modenicheng/dsh-session-tree-projection

The `sessionTimeline` projection unit (PLUGIN-SPLIT T6, FR-L3). It registers one
`ProjectionDefinition` on the harness's `ctx.sessionProjections` registry and
folds the session log into a plain-JSON state whose client view is an ascending
list of segments:

- `turn` — one conversation turn: number, prompt head (`userMessageSeq`,
  `userTextHead`), tool-result text volume, and the `tool/result` seqs a prune
  replaced (expand targets);
- `compaction` — one summary marker with the number of shadowed surface nodes;
- `branch-summary` — one injected branch summary (from a fork or a
  model-written `session_compact`), tagged with `generatedBy`.

The framework drives the fold; this package owns no subscriptions. Every
client that reads the `sessionTimeline` key (the model-facing
`session_timeline` tool, the browser timeline View) consumes the wire value
through the registry's snapshot/observation faces and never folds events
itself (FR-L4).

## Config

| field            | default | effect                                                       |
| ---------------- | ------- | ------------------------------------------------------------ |
| `estimateTokens` | `false` | Attach a fixed chars/4 token estimate to every turn segment. |

## Contract notes

- `apply` returns the **same state reference** for every event the fold does
  not read — the projection drive's zero-work contract.
- A compaction that ran inside an open turn nests: the turn's
  `[fromSeq, toSeq]` log range encloses the compaction marker's. Segments are
  always in ascending `fromSeq` order.
- The projection state is plain JSON and carries `stateVersion: 2`; the
  persisted projection cache seeds folds from it after schema validation.
