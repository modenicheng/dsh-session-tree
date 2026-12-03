# Version policy for dsh-session-tree

Every publishable package of this repository shares one version: the `fixed`
group in `.changeset/config.json` lists all six of them, so a version bump
releases them together (lockstep). The bundled patch pins exact sibling
versions through `workspace:*`, a mismatch would only produce a resolvable
halo of peer ranges, and lockstep avoids it.

## What a changeset has to say

Write a changeset for every user-visible change. The summary is the changelog
entry users read; it must describe the observable difference, not the code.

```md
---
'@modenicheng/dsh-session-tree': minor
'@modenicheng/dsh-session-tree-bundle': minor
---

Rewinding from a message now offers "compress" and "discard" for the abandoned
tail of the conversation.
```

## Picking a bump

| Change                                                           | Pre-1.0 bump | Post-1.0 bump |
| ---------------------------------------------------------------- | ------------ | ------------- |
| A user has to act (renamed Config key, changed default behavior) | `minor`      | `major`       |
| A new capability (new command, tool, panel)                      | `minor`      | `minor`       |
| A bug fix or docs-only change that ships                         | `patch`      | `patch`       |
| A change no user can observe (tests, CI, internal refactor)      | none         | none          |

Before 1.0 the repository treats breaking changes as `minor`, matching the
"0.x is unstable" convention; the CHANGELOG entry must still start with
**Breaking:** so the release notes stand out.

## Prereleases

Stable releases go to the `latest` dist tag. When a DSH release candidate needs
a matching plugin prerelease:

```sh
pnpm changeset pre enter next   # once
# … merge normal changesets …
pnpm changeset pre exit         # afterwards; the next merge publishes `latest`
```

Installing a prerelease requires the version inside the range that
`engines.dsh` declares, so the `next` line is only offered for DSH releases the
current plugin build claims to support.

## Release blockers

- `pnpm check` green locally, `smoke-install` green on all three operating
  systems in CI.
- The empty-version `docs/compat-matrix.md` row for the new DSH release is
  still empty when the release targets it.
