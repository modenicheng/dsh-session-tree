# Compatibility matrix

Rows are released versions of this bundle; columns are DSH releases it was
verified against. "Verified" means `smoke-install.yml` passed on all three
operating systems with the bundle installed into a **web-template** profile,
plus the activation probe (`scripts/activation-probe.mjs`) booting that profile
in-process with every plugin service live.

| Bundle version              | DSH 0.2.2-rc.5                  | DSH 0.2.3-alpha.3 | Notes                                  |
| --------------------------- | ------------------------------- | ----------------- | -------------------------------------- |
| 0.1.0 (planned, unreleased) | ubuntu / macos / windows passed | not tested        | M1; `engines.dsh: >=0.2.2-rc.5 <0.3.0` |

Verified on 2026-12-03 by `Smoke install` run
[`47033009607`](https://github.com/modenicheng/dsh-session-tree/actions/runs/47033009607):
each of the three runners installed the bundle both ways (local checkouts and
re-packed tarballs) and passed the activation probe after each install. See
`docs/spikes/w0-2026-12-03.md` for the local transcript and the findings that
shaped the gate.

Add a row when a version is released; add a column when a new DSH release is
adopted in `smoke-install.yml`.

## What each column demonstrates

- **Installed and composed**: `dsh plugin add` succeeds and `--dump-config`
  contains every row from the bundle patch.
- **Activated**: the profile boots through the harness's own `runProfile` to
  `fiber.state === 2`; `ctx.sessionTree`, `ctx.sessionTreeFork`,
  `ctx.branchSummary` and `ctx.commands` are live; `/tree`, `/rewind` and
  `/checkpoint` are registered; the rows' `Config` defaults are materialized.
  This is the gate `--dump-config` cannot provide.
- **Resources visible**: icon, `locale/en.json`, `docs/DETAIL.md`, and the Client
  entry ship in the package (asserted from the installed tree).
- **Behavior**: the milestone acceptance scenarios run against a mock or a real
  provider. Not yet part of CI for M1; `packages/session-tree-fork/src/fork.itest.ts`
  covers the fork round trip against a real `SessionStore`.

## Known gaps

- The Client was verified in Firefox against the live test host (timeline View
  with per-row rewind, header action, branch dialog up to the confirm button,
  sidebar panel); see `docs/spikes/w0-2026-12-03.md` "Browser pass". **Not
  yet exercised:** clicking 「创建分支」 end to end (creates a child session and
  calls the model for a summary), the summarizer against a real model, and the
  four model tools through an actual model turn.
- Not verified in a browser other than Firefox, nor in the Desktop carrier.

## Adopting a new DSH release

1. Add the version string to `matrix.dsh` in `.github/workflows/smoke-install.yml`.
2. Widen `engines.dsh` and every `@deepseek-ai/*` peer range together.
3. Re-run `docs/unverified.md` items that name a harness behavior.
4. Record the result here, then ship a `patch` release with a changeset that
   says which DSH releases are now verified.
