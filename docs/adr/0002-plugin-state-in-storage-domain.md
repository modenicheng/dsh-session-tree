# ADR 0002 — Plugin-owned state goes to a storage domain, never to new log events

Status: accepted · Date: 2026-12-03

## Context

The session log is the harness's only source of truth. Its documented rule for
extension packages is: **do not append a new event type**. Readers accept an
unknown _stored_ event only when the envelope carries `ignorable: true`, and a
live `Session.append()` cannot set that marker, so the session would refuse to
reopen. `appendPluginRecord()` writes such records but is reserved for the
harness's own experimental packages, because a format migration keeps those
records only on a best-effort basis.

The tree needs to persist three things the harness has no vocabulary for: the
fork reason, named labels bound to `(sessionId, seq)`, and a cache of the cut.

## Decision

All of it lives in the plugin's own `ctx.storageDomain` entry `session_tree`
(version 1), with tables `records` (per child session) and `labels` (per
session). Nothing this repository persists is appended to a session log.

Derived, read-only views (the timeline in M2) are `ctx.sessionProjections`
units: framework-driven, pure `apply`, plain-JSON `stateVersion`.

## Consequences

- Sessions written with this plugin installed can be reopened by a harness
  without it, and by its own migration tools.
- Uninstalling the bundle leaves the domain data behind and inert; the docs say
  how to delete it.
- Anything derived from the tree that the model must see (e.g. the injected
  branch-summary message) has to be a _native_ event the harness already
  understands — `user/message` — with a typed source, not a custom record.

## Alternatives

- `appendPluginRecord` — reserved for experimental harness packages; migration
  behaviour is best-effort.
- A side-car file next to the session JSONL — out of the harness's storage
  lifecycle, breaks export/import, and races the write handle.
