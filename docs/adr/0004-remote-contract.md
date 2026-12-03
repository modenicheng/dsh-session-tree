# ADR 0004 — Host/Client communication through a small generated Remote contract

Status: accepted · Date: 2026-12-03

## Context

The plugin needs a Host↔Client contract: the panel and dialog must read the tree,
create branches, and be told when a branch lands. The harness builds these
contracts from TypeScript sources with the `@Remote` decorator in
`@deepseek-ai/dsh-typert-protocol`, and the Client consumes _generated_ remote
artifacts (`/remote`) through `@deepseek-ai/dsh-api-remotes`.

That generation pipeline belongs to the harness build. This repository is a
standalone npm monorepo: it has no harness checkout, and a Client package that
hand-wrote a `@Remote`-shaped module would depend on a generator run that we
cannot reproduce or test.

## Decision

- The Host controller declares its Remote namespace as plain typed methods on a
  thin source-of-truth interface (`SessionTreeRemote` in
  `packages/client-ui-session-tree/src/remote-contract.ts`, exported as a type
  only).
- The Client calls `ctx.remote['session.tree'].<method>(…)` by name, typed by
  that interface through `declare module` merging into the harness's remote
  type map, and never imports the Host package at runtime.
- Every Remote returns a discriminated result `{ ok: true, … } | { ok: false,
  code, message }`; the Client renders `code` through locale strings and never
  parses Host prose.
- Live updates are pushed by the Host emitting `session.tree.changed` on the
  `observe` stream; the Client re-reads on that signal instead of folding
  session events.

The exact mounting mechanics (how a third-party package's Remote namespace is
advertised to `ctx.remote`) are **unverified** — `docs/unverified.md` U8 — and
must be settled by reading the installed `@deepseek-ai/dsh-typert-*` and
`dsh-api-remotes` sources before the panel is implemented. The seam above is what
the panel depends on either way; if the generated registration cannot be
reproduced outside a harness checkout, the fallback is to reach the tree through
an existing harness Remote (`session.*` namespaces) plus the storage-backed
definitions, and to keep the panel read-only for M1.

## Consequences

- The Client builds with a normal Node/ESM pipeline and no code generation.
- The contract is one file; adding a method is a type change plus its Host
  implementation, reviewed together.
- If the harness later requires generated artifacts, only the transport adapter
  changes; the interface, the result shape, and the locale keys stay.

## Alternatives

- **Decorator + generator inside this repository** — requires dragging the
  harness build into CI for a promise we cannot verify without a checkout.
- **REST endpoints owned by the plugin** — the harness's API Gateway owns
  authentication and routing; a second server would bypass both and would not
  work in the Desktop carrier.
