# ADR 0006 — A Remote namespace without the harness generator

Status: accepted · Date: 2026-12-03 · Supersedes the "unverified" clause of ADR 0004

## Context

ADR 0004 fixed the Host↔Client contract shape but left the mounting mechanics
open (`docs/unverified.md` U8). Reading the installed 0.2.2-rc.5 sources settles
it:

- **Host side.** `@Remote` is a plain standard-decorator that stores a marker
  on the Service class (`remoteMethods(service)` reads them). The Gateway's
  `resolveDescriptor` first asks the strict registry and, when nothing is
  registered, falls back to `resolveSrcDescriptor`, which discovers every live
  Service carrying a `typertRemote` binding and a matching marker. Parameters
  are matched by **source parameter name** (`methodParameterNames`) and decoded
  with `SRC_JSON_CODEC`; a trailing parameter literally named `signal` becomes
  the cancellation slot. `TypertRemoteService` (from
  `@deepseek-ai/dsh-typert-protocol`) is the base class that installs the
  binding. No generator is involved on this path.
- **Client side.** `@deepseek-ai/dsh-api-remotes`' browser bundle mounts every
  shipped contribution with `ctx.remote.$mount(TYPERT_REMOTE)`, where each
  contribution is `createTypertRemoteInfo(spec, zod)`. The runtime factory is
  ~40 lines: `methods[endpoint].invoke(remote, input, signal)` is literally
  `remote[namespace][method](...parameters.map(p => input[p.wire]))`. The
  browser module table already serves `zod` (the api-remotes bundle does
  `require("zod")`), and `@deepseek-ai/dsh-typert-protocol/remote-info` is a
  runtime export.
- `@deepseek-ai/dsh-typert-generator` is **not** part of the installed
  distribution; it is a harness-build tool. A standalone repository cannot run
  it.

## Decision

1. The Host controller extends `TypertRemoteService` and marks each public
   method as a Remote endpoint. Every method takes **one** `request` object
   (plus an optional trailing `signal`), so the SRC parameter-name parser has
   exactly one wire field and the zod schema on the Client side mirrors it
   one-to-one.
   - **The `@Remote` decorator itself cannot be written as decorator syntax
     here.** Node 24 does not parse TC39 decorators, and neither tsdown 0.23.8
     nor rolldown's `transform`/`build` lowers them (verified: the first build
     emitted `@Remote` verbatim into `lib/index.js`, which then failed to
     load; the harness's own packages are lowered to `__esDecorate` by a build
     step outside this repository). `packages/session-tree-fork/src/remote-mark.ts`
     therefore calls the exported `Remote(method, context)` function with a
     hand-built context from the constructor — the identical registration the
     decorator performs (`addMarkerInitializer` → marker on the prototype) —
     and `remote.itest.ts` asserts the Gateway's `remoteMethods()` reads the
     same six endpoints.
2. The Client package hand-writes its `TypertRemoteSpec` with zod (declared in
   `dsh.client.external`) and mounts it in `apply` with
   `ctx.remote.$mount(createTypertRemoteInfo(spec, zod))`, returning the
   disposer from the effect. Afterwards `ctx.remote.sessionTree.<method>(…)`
   is typed through a `declare module` merge into
   `TypertRemoteNamespaceMap`/`TypertRemoteMap`.
3. The wire namespace is `sessionTree` (one word) so the endpoint is
   `sessionTree/fork`, not `session.tree/fork`: the SRC parser splits the
   endpoint on the **first** `/`, and a dotted namespace would be encoded as a
   plain key, which the Client `Reflect.get(remote, namespace)` resolves fine
   but which reads confusingly in logs. The interface in
   `packages/session-tree/src/types.ts` is unchanged.
4. The wire contract (`ForkRequest`, `ForkResult`, …) lives in the definition
   package and both sides import it as types; the zod schemas in the Client are
   the single runtime validation and are tested against the same fixtures.

## Consequences

- The repository builds with no harness checkout and no code generation.
- Parameter names in the Host controller are load-bearing: a rename changes the
  wire field. The integration test asserts the round trip so a rename fails CI
  rather than the UI.
- `ForkRequest.signal` cannot be a wire field (JSON); the Client passes the
  `AbortSignal` as the Remote method's trailing argument, which the Gateway
  maps to the `signal` parameter.
- If a future DSH release ships the generator as an installable package, this
  hand-written spec can be regenerated mechanically; the interfaces do not
  change.

## Alternatives

- **Reuse `session.fork` and read the tree from storage only** — loses the tail
  policy and the summary injection, which are the point of M1.
- **Ship the generator into CI from a harness checkout** — pins this repository
  to a source tree the maintainers do not publish.
