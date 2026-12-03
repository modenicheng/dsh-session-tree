# @modenicheng/dsh-client-ui-session-timeline

The Web Client's timeline (PLUGIN-SPLIT T10, FR-U5, FR-L4) — and, per the M2
spec addition, the primary rewind entry point.

- **Timeline tab.** One `conversation.view` entry beside 对话/轨迹. It renders
  the `sessionTimeline` wire value read through the framework's
  `useProjection('sessionTimeline')` standard hook — the client projection
  store keeps whole values pushed by the host's `session.projections` stream;
  the client never folds events itself (FR-L4). Each turn row shows the turn
  number, the prompt's first line, tool-result volume (and the token estimate
  when the projection row publishes one), compaction/branch-summary markers,
  and the turn's checkpoint labels.
- **Per-turn rewind.** Every turn row with a recorded prompt carries an
  always-visible「回退到这一轮 / Rewind to here」button. Clicking it opens the
  branch dialog from `@modenicheng/dsh-client-ui-session-tree` with a
  `redo-turn` origin at that turn's `user/message` seq; the dialog handles the
  tail policy and summarizer and navigates to the child on success. The button
  is disabled — with a tooltip explaining why — when the conversation is
  currently running that turn, when a child session is already cut at or
  inside the turn, or when the segment records no prompt.
- **Header rewind.** One `conversation.session.header.actions` entry,
  「回退上一轮 / Rewind last turn」, opens the same dialog at the newest
  prompt turn. The header band clips overflow, so its dialog portals to
  `document.body`.
- **Labels.** Checkpoint labels render on their rows; rows offer an inline
  editor to add one at the turn's prompt seq and a × to clear, both through
  the mounted `sessionTree.setLabel` Remote.

## Dependencies in the browser

The `sessionTree` Remote namespace is mounted by the sibling tree panel plugin
(this package lists it in `dsh.client.inject`, so its module loads first).
When the tree panel is not installed, the timeline renders read-only and says
so instead of failing.

Every user-visible string lives in this package's `locale/` namespace
(`sessionTimeline`), en + zh.
