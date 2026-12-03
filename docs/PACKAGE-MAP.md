# Package layout (M1)

The plan (PLAN §5) splits the feature into 11 packages. M1 ships **six**, because
several "target" packages only earn their own directory once a second
implementation or a second owner exists. This file records what exists _now,_
what each package owns, and the trigger that splits a merged package later. Read
it before adding a package: a new directory needs one of the triggers below.

## Shipped in M1

| Directory                         | Package                                   | Role                               | Owns                                                                                                    |
| --------------------------------- | ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/session-tree`           | `@modenicheng/dsh-session-tree`           | Service Definition (incl. storage) | `ctx.sessionTree` registry, boundary arithmetic, `session_tree` storage domain, `session-tree/*` events |
| `packages/session-tree-fork`      | `@modenicheng/dsh-session-tree-fork`      | Controller                         | fork orchestration, abandoned-tail policy (`summarize` / `discard`), `session.tree.*` Remotes           |
| `packages/branch-summary-llm`     | `@modenicheng/dsh-branch-summary-llm`     | Definition + Provider              | `ctx.branchSummary` interface and the LLM summarizer (model selection: `session` / `fixed`)             |
| `packages/command-session-tree`   | `@modenicheng/dsh-command-session-tree`   | Consumer (commands)                | `/tree`, `/rewind`, `/checkpoint`                                                                       |
| `packages/client-ui-session-tree` | `@modenicheng/dsh-client-ui-session-tree` | Client UI                          | session-tree sidebar panel, breadcrumb, "branch from here…" dialog, rewind flow                         |
| `packages/session-tree-bundle`    | `@modenicheng/dsh-session-tree-bundle`    | Bundle                             | the only package a user installs                                                                        |

Dependency direction is one-way: the bundle depends on the other five, the
controller depends on the definition and _optionally_ on the summarizer, and the
definition depends on nothing from this repository.

## Deliberately merged

| Target package                                | Merged into          | Split when                                                                                                     |
| --------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `session-tree-store`                          | `session-tree`       | A second storage backend appears, or `/tree rebuild` (FR-T6) needs to re-read the domain in a different layout |
| `branch-summary` (definition)                 | `branch-summary-llm` | A second summarizer type exists (rule-based, cheap model, model-written)                                       |
| `session-tree-projection`                     | — (M2)               | Not shipped in M1: the timeline landed later and its projection package joins then                             |
| `tool-session-tree` / `tool-session-timeline` | — (M2)               | Model-facing tool schemas ship separately from UI so heads only install what they need                         |
| `client-ui-session-timeline`                  | — (M2)               | A distinct slot and a distinct uninstall unit                                                                  |

## Rules every package follows

1. `@deepseek-ai/*` appears in `peerDependencies` (plus a `devDependencies` copy
   for local type-checking) and **never** in `dependencies`: a second copy of
   Cordis or of a service in the profile produces two class identities. Enforced
   by `scripts/pack-check.mjs`.
2. Sibling packages use `workspace:*`; pnpm rewrites it at publish time.
3. `engines.dsh` is required on every package.
4. Optional harness services are read with `ctx.get('<name>')` at the use site,
   never with an unconditional `inject`, so the package stays loadable in a
   profile that lacks them.
5. A package that changes a user-visible behavior writes a changeset with the
   observable difference (`.changeset/README.md`).
