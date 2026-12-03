kind: "notification-log"
id: dsh-session-tree-m1-notify
title: "Tree sessions — branch and rewind from any message"
description: "会话内分叉与回溯：从任意消息开新分支，被放弃的后续内容可压缩为摘要带入或直接丢弃。"
---

把一条会话变成一棵树：从任意消息处开新分支，原来那条分支原样保留。

For every session, this bundle adds:

- **Branch from any message.** The message actions offer **branch from here …**
  with two boundaries: _redo this turn_ (cut just before the turn that contains
  the message) and _continue from here_ (cut right after the message). The new
  session inherits the exact event prefix, so the provider's prompt cache still
  matches.
- **Choose what happens to the abandoned tail.** _Compress into a summary_
  keeps the progress, decisions, and file changes made after the cut as one
  injected `<branch-summary>` message; _discard_ starts the new session clean.
  The default is asked every time and can be pinned in the bundle config.
- **Configurable summarizer model.** Summaries run on the source session's own
  model by default, or on a fixed provider/model; the dialog can override the
  choice for a single branch.
- **A session tree panel** in the right sidebar (roots, branches, turn counts,
  last activity) plus a breadcrumb in the session header that walks from the
  root to the current session.
- **`/rewind`** creates a branch at the previous prompt, opens it, and refills
  the composer with the prompt you want to edit; **/tree** opens the panel;
  **/checkpoint <name>** bookmarks the current position.

Read the full documentation: [docs/DETAIL.md](./docs/DETAIL.md).
