# Unverified facts and the W0 spike

Everything in this file is something the M1 implementation must not assume. Each
item names the check that settles it, where the check runs, and what the code
does until it is settled. **An item leaves this file only when its check has run
in CI or on a real machine and the result is recorded in `docs/spikes/`.**

Recording rule: add a section to `docs/spikes/w0-YYYY-MM-DD.md` with the exact
command, the observed output, and the decision. Then strike the row here and
link the section.

## Status legend

- **blocking** — later work cannot start safely before this is settled
- **degradable** — the code has a documented fallback; the spike confirms or
  removes inference from logs
- **informational** — affects wording in docs, not behavior

## The list

| #   | Unverified fact                                                                                                                                                                                                                                                                        | How to settle it                                                                       | Where                              | Status                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------- |
| U1  | Whether `dsh plugin --profile <p> add <local dir>` requires the directory to be built (`lib/index.js` present) before it links. The Plugin Manager's `installBundle` (local source `specPackageName`) only reads `package.json`, but pnpm's `link:` behavior is what actually decides. | `smoke-install --mode links` after `pnpm build`; then repeat **before** `pnpm build`.  | `smoke-install.yml`                | degradable — document "build first" in README either way |
| U5  | Whether `npm view <pkg>@<ver> dist.attestations.provenance` is the stable shape to assert (vs `--json` returning `null`).                                                                                                                                                              | first release: inspect the output of the assert step.                                  | `release.yml`                      | blocking for the first release                           |
| U7  | Whether the harness keeps the `inheritedEventCount` value visible after a restart through `ctx.sessions.get()`, so the cut can be recovered without reading the log.                                                                                                                   | M1 integration test that forks, restarts, and reads the cut.                           | `*.itest.ts` (M1)                  | degradable — the cut is cached in the storage domain     |
| U11 | Whether `engines.dsh` semver ranges accept prerelease successors (`>=0.2.2-rc.5 <0.3.0` vs `0.2.3-rc.1`).                                                                                                                                                                              | `node -e 'require("semver").satisfies("0.2.3-rc.1","...")'` against the range; record. | `scripts/pack-check.mjs` follow-up | informational                                            |

## Facts settled on 2026-12-03

Recorded with the command that settled each one, so nobody re-derives them.
The full transcript is in `docs/spikes/w0-2026-12-03.md`.

- **U2 — which profile template a smoke profile must use.** `dsh plugin add`
  on a profile name that does not exist creates a bare `[dsh-base]` profile
  that has **no Workspace registry, no Web client and no Session controller**;
  nothing a UI bundle depends on exists there. The smoke profile must be
  initialized from the shipped web template and **kept** (an earlier draft of
  `smoke-install.mjs` deleted it right after creating it). Settled by
  `scripts/activation-probe.mjs` reporting `workspaceRegistry` missing on the
  bare profile and present on the web-template one.
- **U3 — whether a row that fails to load keeps the process alive, and whether
  the dump marks it.** `--dump-config` never mounts anything, so it says
  nothing about activation. A mounted tree does: `scripts/activation-probe.mjs`
  boots the composed profile in-process through the harness's own
  `runProfile` (`profile-boot.js`), waits for `ctx.fiber.state === 2`, and
  asserts `ctx.get('sessionTree' | 'sessionTreeFork' | 'branchSummary' |
  'commands')`. A package whose `inject` is unsatisfied or whose `Config`
  rejects the row's config is `undefined` there. This runs in
  `smoke-install.yml` after the links install.
- **U4 — the Web app's readiness signal.** `dsh --profile <p> --port 0
  --no-open` prints `dsh web: http://127.0.0.1:<port>/?token=<token>` on
  activation and listens on that port. **The token is required**: a request
  without it returns a 184-byte non-HTML body and a browser shows a blank page.
  `--port` is an app argument and must follow the profile name; a port already
  in use (QQ uses 4310 on this machine) leaves the process alive but silent.
- **U6 — whether DSH rejects `meta.parentSession` written for a non-subagent
  session.** Not rejected: `CreateAgentOptions.meta.parentSession` is a public
  option (`dsh-agent/lib/types/index.d.ts`), the fork controller writes it
  through `ctx.agents.create`, and the activation probe boots with the fork
  service live. The end-to-end round trip (fork → restart → header carries
  `parentSession` with `origin` absent) is asserted by
  `packages/session-tree-fork/src/fork.itest.ts` against a real `SessionStore`.
- **U8 — whether a third-party package can own a Remote namespace without the
  generator.** Yes, both halves. Host: `TypertRemoteService` plus the markers
  `remoteMethods()` reads; the Gateway's `resolveSrcDescriptor` discovers them
  with parameters matched by **source name** and decoded as `src-json`.
  Client: `createTypertRemoteInfo(spec, zod)` + `ctx.remote.$mount(...)`, with
  `zod` served by the browser module table. **The `@Remote` decorator cannot be
  written as decorator syntax**: Node 24 does not parse TC39 decorators and
  neither tsdown 0.23 nor rolldown lowers them, so
  `packages/session-tree-fork/src/remote-mark.ts` calls `Remote(method,
  context)` imperatively; `remote.itest.ts` asserts the same six endpoints.
  See ADR 0006.
- **U9 — the slot and tab-type signatures for a right-sidebar panel.** A panel
  is a **tab type**: `ctx.sidebarRightTabs.register({ id, kind, title, guide })`
  plus a body under `ctx.slots.register({ name: 'sidebar.right.pane.tab', key:
  <id> }, Body)`; the body reads `{ sidebar, panel, tab }` through the
  framework-injected `useTabInfo()`. There is no `sidebar.right.panel` slot.
  Source: `dsh-client-ui-sidebar-right/lib/types/client/tab-registry.d.ts` and
  `client/contract/slots.d.ts`.
- **U10 — whether `purpose: 'branch-summary'` type-checks through declaration
  merging.** Yes: `LlmRequestPurposeMap` is merge-extensible
  (`dsh-llm/lib/types/types.d.ts`); the summarizer declares it and
  `branch-summary-llm/src/index.spec.ts` asserts the purpose reaches
  `llm.stream()`. Related corrections from the same read: the runtime method is
  `resolveModelInfo(provider, model)` (not `resolveModel`), `listProviders()`
  is synchronous, and the window lives at `resolved.context?.contextWindow`.
- **Cordis reads `static Config` / `static inject` off the default-export
  class.** A Service that exports `Config` as a sibling constant but not as a
  static gets no schema validation and no defaults. The activation probe
  asserts the materialized defaults (`tailPolicy: ask`, `maxTokens: 8192`).

## Facts already settled during W0 preparation

Recorded so nobody re-derives them:

- **npm Trusted Publishing needs npm ≥ 11.5.1**; Node 24 ships npm 10, so the
  release workflow installs `npm@^11.15.0` explicitly. `pnpm publish` does not
  perform the OIDC token exchange, which is why the release workflow packs with
  pnpm and publishes tarballs with npm. (Sources: npm docs on trusted
  publishing; pnpm issue 16721.)
- **A trusted publisher can only be configured for a package that already
  exists on npm**, so a brand-new package name needs one bootstrap publish with
  a token, after which the token is dropped and OIDC takes over. The bootstrap
  is a manual step, documented in `docs/releasing.md`, not automated.
- **`dsh` needs no global install in CI**: calling
  `<prefix>/node_modules/@deepseek-ai/dsh/lib/bin.js` with the running Node
  executable avoids platform-specific shim paths.
- **`@deepseek-ai/*` must not be in `dependencies`** of a published plugin:
  `peerDependencies` (with a `devDependencies` copy) is the form the official
  bundles use.
