# @modenicheng/dsh-tool-session-timeline

One model tool, `session_timeline` (PLUGIN-SPLIT T11, FR-A6):

```
session_timeline({ verbose?, expandSeq?, expandCallId?, scope?, limit? })
```

- **Structure** comes from the `sessionTimeline` projection unit through
  `ctx.sessionProjections.snapshot(agent.session, ['sessionTimeline'])` — the
  tool never folds events itself (FR-L4).
- **Originals** come from `ctx.sessionQuery.readEvent`; a compaction or prune
  only shadows surface nodes, the log keeps the full original event, and
  `expandSeq` (or `expandCallId`) returns it whole.
- **Labels** come from `ctx.sessionTree` (optional). **`scope: 'tree'`** adds
  sibling branches' cut points and titles; each sibling is admitted with
  `dsh-tool-session-query`'s rule (caller cwd via `filterSessions`) before it
  is rendered, and without `ctx.sessionQuery` or `ctx.sessionTree` the scope
  degrades to `'lineage'`.
- **Volume** is not truncated here — output size is `dsh-spill-policy`'s
  business, exactly like `dsh-tool-session-query`.

Output is compact text:

```
#turn N [user→assistant] ~12.3k chars of tool results · prompt: "…"
  ▸ pruned: seq 412 (use expandSeq=412)
▣ compaction @seq 380 (shadowed 24 nodes)
▤ branch-summary (model) @seq 512
● label: auth-done @seq 295
⇄ sibling: <title> cut @seq 19
```

## Config

| field            | default | effect                                                   |
| ---------------- | ------- | -------------------------------------------------------- |
| `maxSegments`    | `80`    | Oldest segments beyond the bound collapse into one note. |
| `showToolNames`  | `true`  | Resolve the tool name when expanding a `tool/result`.    |
| `estimateTokens` | `false` | Pass-through of the projection row's estimate switch.    |

## Authorization (FR-A4)

The timeline reads the caller's own session by construction; siblings added by
`scope: 'tree'` pass the cwd rule first, and everything else is omitted.
