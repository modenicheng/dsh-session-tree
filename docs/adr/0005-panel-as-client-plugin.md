# ADR 0005 — The sidebar panel is a Web Client system plugin

Status: accepted (provisional) · Date: 2026-12-03

## Context

The tree needs a persistent panel next to the conversation. The harness Web
Client offers slots (`ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`)
contributed by Client packages that declare `dsh.client.platform: "web"`, plus a
browser module table that provides React and the host UI primitives.

The README's `scripts/bundle` field (`tsdown`) and the `lib/client.*.js` output
shape describe the harness's _own_ client build. An out-of-tree Client package
publishes the same artifact contract: `lib/index.js` (Host-side no-op) and
`lib/client.js` (a `window.__ModuleLoader__.load({ id, factory })` registration),
declared under `./client` and listed in `files`.

## Decision

`@modenicheng/dsh-client-ui-session-tree` is a Web Client plugin:

- `src/index.ts` exports an empty `apply()`; the Host half of the bundle has no
  Client logic.
- `src/client/index.tsx` registers one lazy factory under the package name; the
  factory reads React from the module table (`require('react')`), registers the
  panel in the session-tree slot and the breadcrumb in the header slot, and
  registers each resource inside `apply` with `ctx.effect`.
- Styling uses only `--dsw-alias-*` theme tokens; every visible string goes
  through the Client locale service with `locale/en.json` and `locale/zh.json`.
- The plugin never imports `@deepseek-ai/dsh-client-ui-primitives` or another
  Client package at runtime; it copies the markup and behavior of the control it
  imitates, under its own class prefix.

The concrete slot ids and registration signatures are **provisional** until the
spike in `docs/unverified.md` U9 reads the installed `dsh-client-ui-sidebar-right`
and `dsh-client-ui-conversation` sources; they are recorded here when settled
and the panel is implemented against that record.

## Consequences

- The bundle's `files` must include `lib/client.js`; `pack-check` fails without
  it.
- React is never installed as a runtime dependency — only `@types/react` for
  type-checking, pinned by the workspace catalog.
- A broken component blanks its slot entry with a console error; the panel tests
  therefore render the component in isolation before it ships.

## Alternatives

- **Host-served HTML page in an iframe** — no theme tokens, no locale, no
  light/dark switching; the practices reference forbids it.
- **A conversation View instead of a sidebar panel** — the tree is a navigation
  surface, not a transcript row; M2 adds the timeline View separately.
