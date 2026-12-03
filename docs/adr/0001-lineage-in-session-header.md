# ADR 0001 — Lineage lives in the session header (`meta.parentSession`)

Status: accepted · Date: 2026-12-03

## Context

The session tree defines a node as a `Session` and an edge as
`{ parentSessionId, atSeq }`. The harness already records a parent for subagent
children, and its header type `SessionHeader.parentSession` documents that
"presence alone does not classify a Session as a subagent; use `origin` for that
distinction". `CreateSessionOptions.meta.parentSession` is a public creation
option, and `SessionStore.create` validates only that it is a string before
copying it into the header. Ordinary forks today intentionally omit it
(`ctx.sessions.fork` "…and inherited `cwd`, without `parentSession`").

Two carriers were possible:

1. write `meta.parentSession` when creating the child session;
2. keep the edge only in our own storage domain.

The second makes every tree read an I/O operation and leaves the harness's own
readers (`traceSession`, the `session_trace` tool, the client list) blind to the
tree the user sees.

## Decision

The controller creates the child with
`ctx.agents.create({ sessionId, seed, inheritedEventCount, meta: {
cwd, isSeeded: true, agentPreset, parentSession: sourceId }, setup })` and
**never writes `origin`**. The cut is the existing
`inheritedEventCount − 1`; it is cached in the storage domain because
`sessionPersistence.list()` does not return it.

The storage domain (`session_tree`, version 1) stores only what the header
cannot: `reason` (`user-fork` / `user-rewind` / `agent-compact` / `unknown`),
labels `(sessionId, seq, name)`, and the cut cache. Losing the domain degrades
to "reason unknown, cut re-read from the log"; losing no header data.

Config `lineageCarrier: 'header' | 'storage'` selects the carrier. `storage`
skips the header write and keeps the definition working if a future harness
build refuses the field.

## Consequences

- `tree()` is O(nodes) over headers, with no cold-log reads.
- `ctx.sessionQuery.traceSession` and the `session_trace` tool see plugin-created
  branches natively.
- Forks created through the official client or `session.fork` are _not_ named
  by this plugin: they have `isSeeded` but no `parentSession`. The panel shows
  them as "source not recorded" (FR-T6 adds prefix recovery later).
- If a future harness build starts rejecting `parentSession` for non-subagent
  sessions, this ADR's config switch is the escape hatch. `docs/unverified.md`
  U6 tracks the assertion.

## Alternatives

- **Core in-log entry tree (pi-style `parentId`, runtime leaf pointer)** —
  requires a new `SurfaceOp` and a session-format version bump across a dozen
  core packages; the maintainers' "an ordinary fork is an independent Session"
  decision would have to be reversed. Deferred; see PLAN §3.
- **Storage-only edges** — no header churn, but every reader loses the tree and
  every list read becomes I/O.
