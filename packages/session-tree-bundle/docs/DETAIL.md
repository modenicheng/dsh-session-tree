<picture>
  <source media="(prefers-color-scheme: dark)" srcset="icon.svg">
  <img src="icon.svg" alt="A branching conversation drawn as a tree" width="72" height="72" align="right">
</picture>

# Tree sessions

Turn a conversation into a tree. Every branch you open starts from an exact
point in the original, the original is never modified, and you can walk back to
it at any time.

## What it adds

| Where           | What you get                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Message actions | **Branch from here …** — _redo this turn_ or _continue from here_, then _compress the rest into a summary_ or _discard it_ |
| Session header  | A breadcrumb root › cut point › current session, each step clickable                                                       |
| Right sidebar   | **Session tree** panel: roots, branches, last activity, labels                                                             |
| Commands        | `/tree`, `/rewind [n] [summarize\|discard]`, `/checkpoint <name>`                                                          |

## Managing model context

`/context` reports estimated token usage, context-window capacity, and context composition. `/context timeline` lists prompts, checkpoints, and compactions. The model can use `context_timeline` with `verbose` to find archived replies and tool results, and `expandSeq` to read a specific event.

By default, `context_checkpoint` summarizes batches of completed text tool results. A batch is replaced only when the summary and its recall references shrink the active context. The original output is available through `context_tree_query` using its `t<seq>` reference.

| Command                            | Behavior                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/pruner status`                   | Show the trigger, pending batches, and summary token usage                                                                             |
| `/pruner on` / `/pruner off`       | Toggle tool pruning for this session                                                                                                   |
| `/pruner now`                      | Summarize pending results while the agent is idle                                                                                      |
| `/pruner prune-on <mode>`          | Choose `on-context-tag`, `agent-message`, `every-turn`, `on-demand`, or `agentic-auto`. The last mode exposes the `context_prune` tool |
| `/pruner batching <mode>`          | Batch by user turn (`agent-message`) or model step (`turn`)                                                                            |
| `/pruner model <provider>/<model>` | Pin the summarizer. Use `default` to follow the current model                                                                          |
| `/pruner thinking <effort>`        | Set the reasoning effort for a pinned summarizer                                                                                       |
| `/pruner tree`                     | Show batch summaries and their recall references                                                                                       |

`context_compact` uses an agent-written handoff to replace active context after a named checkpoint, `@seq`, or `root`. The same session continues after the requesting tool step has finished. The optional `backupCheckpoint` names the pre-compaction position. `/compact` uses the preset's native summarizer, and `session_compact` creates a child session. Automatic pressure compaction and overflow recovery follow the DSH preset's `compaction-basic` policy.

## Branching

Two boundaries, both computed from the message you act on:

- **Redo this turn** cuts immediately before the turn that contains the message,
  so the new branch's first task is the prompt that produced that turn. This is
  the "that answer was wrong, let me rephrase the question" gesture.
- **Continue from here** cuts immediately after the message, keeping it and
  everything before it.

Both are exact: the new session inherits the event prefix verbatim through the
parent's last event at the cut, so the provider sees the same bytes and can reuse
its prompt cache.

## The abandoned tail

After a cut, everything the parent did later is behind you. You choose:

- **Compress into a summary** — one `<branch-summary>` message is injected after
  the inherited prefix. It lists the goal, the decisions, the progress, and the
  files the abandoned branch touched, so the new branch knows what was tried
  without carrying the whole transcript.
- **Discard** — nothing is injected; no model call is made.

Ask-by-default is a setting: `tailPolicy` = `ask` | `summarize` | `discard`.

The summarizer model is configurable too. `summarizer.mode = 'session'` (the
default) uses the same provider and model as the source conversation;
`summarizer.mode = 'fixed'` pins a provider/model pair. The branch dialog lets you
override the choice for one branch. If the fixed model's context window cannot
hold the system prompt plus the abandoned tail, the summary falls back to the
session's model and says so in the result.

## Rewind

`/rewind` finds the most recent prompt, creates a branch that cuts just before
it, opens the branch, and refills the composer with that prompt so you can edit
and send it again. `/rewind 2` reaches two prompts back. With no flag the
conversation's `tailPolicy` applies; add `summarize` or `discard` to decide that
once.

## Checkpoints and labels

`/checkpoint <name>` labels the current position. Labels are stored outside the
session log and survive restarts. They appear in the tree panel and can be used
later as branch points.

## Configuration

Every field below lives on the two plugin rows the bundle inserts.

| Row                  | Config field      | Default               | Meaning                                                                                                                   |
| -------------------- | ----------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `session-tree`       | `lineageCarrier`  | `header`              | `header` writes the parent id into the child session header; `storage` keeps the tree only in the plugin's storage domain |
| `session-tree-fork`  | `tailPolicy`      | `ask`                 | Ask on every branch, or always `summarize` / always `discard`                                                             |
| `session-tree-fork`  | `defaultReason`   | `user-fork`           | Reason recorded for branches the UI does not classify                                                                     |
| `branch-summary-llm` | `summarizer`      | `{ mode: 'session' }` | `session` or `fixed` (`provider`, `model`)                                                                                |
| `branch-summary-llm` | `maxTokens`       | `8192`                | Ceiling for one summary                                                                                                   |
| `branch-summary-llm` | `includeFileList` | `true`                | Mention files the abandoned tail changed                                                                                  |

```yaml
- id: session-tree-fork
  name: '@modenicheng/dsh-session-tree-fork'
  config:
    tailPolicy: summarize
- id: branch-summary-llm
  name: '@modenicheng/dsh-branch-summary-llm'
  config:
    summarizer:
      mode: fixed
      provider: bifrost
      model: deepseek-flash
```

## Limitations, stated plainly

- **Branches are independent sessions, not a tree inside one log.** That is how
  the harness models sessions; it is also why branching is cheap and safe. The
  panel draws the tree from the parent ids the branches record.
- **Branches created by other tools are not named.** The built-in client's own
  fork action and any other plugin that forks without passing the parent id
  appear as "source not recorded". Their sessions still work.
- **Nothing rewinds files.** Reverting edits on disk is a separate concern.
- **Deleting a parent session leaves its branches**: they keep working and show
  as orphaned in the panel.
- **Summaries cost tokens.** Discarding is free.
