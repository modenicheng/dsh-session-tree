# Repository structure

```
dsh-session-tree/
├─ packages/                 publishable units (see docs/PACKAGE-MAP.md)
│  ├─ session-tree/          definition + fork flow + storage domain (M1 ships both in one package)
│  ├─ session-tree-fork/     controller: Remote methods, tail policy, Config
│  ├─ branch-summary-llm/    summarizer provider
│  ├─ command-session-tree/  /tree /rewind /checkpoint
│  ├─ client-ui-session-tree/ Web panel, breadcrumb, branch dialog
│  └─ session-tree-bundle/   the layer a user installs
├─ scripts/                  build, pack-check, smoke-install, layout verification
├─ test/                     shared test helpers (a real Cordis context, not a stub)
├─ docs/                     architecture and operations docs (below)
├─ .github/                  CI, release, and the setup-dsh composite action
└─ PRD.md                    requirement numbers the code cites
```

## What lives where

| Question                                                | Read                                                                   |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| Why six packages instead of eleven, and when to split   | [PACKAGE-MAP.md](PACKAGE-MAP.md)                                       |
| What the feature does, numbered                         | [../PRD.md](../PRD.md)                                                 |
| The full plan the PRD came from, with M2/M3 scope       | [PROJECT-PLAN.md](PROJECT-PLAN.md), [PLUGIN-SPLIT.md](PLUGIN-SPLIT.md) |
| The research behind the plan                            | [REPORT.md](REPORT.md)                                                 |
| Decisions that shaped the code (with trade-offs)        | [adr/](adr/)                                                           |
| Harness facts this repo does **not** yet prove          | [unverified.md](unverified.md)                                         |
| Spike records                                           | [spikes/](spikes/)                                                     |
| Releasing, npm Trusted Publishing, the manual bootstrap | [releasing.md](releasing.md)                                           |
| Which DSH release each version was verified against     | [compat-matrix.md](compat-matrix.md)                                   |

## The rules the code follows

These come from ADRs and are enforced where noted.

1. **The session log is the only source of truth.** The tree's own state lives in
   a storage domain (ADR 0002); anything the model sees is a native
   `user/message` with a typed source.
2. **Lineage is in the session header** (`meta.parentSession`, ADR 0001). The
   storage domain holds only what the header cannot express: reason, labels, cut
   cache.
3. **A branch never modifies its parent.** The parent's log is byte-identical
   after a fork, in both tail modes (ADR 0003).
4. **`@deepseek-ai/*` is never a dependency**, only a peer (plus a
   devDependency copy). `scripts/pack-check.mjs` fails the build otherwise.
5. **Fork logic exists once** (`forkSession` in `packages/session-tree`); the
   controller, the command and the Client all go through it or through what it
   returns.
