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

| #   | Unverified fact                                                                                                                                                                                                                                                                        | How to settle it                                                                                                                                                                   | Where                              | Status                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| U1  | Whether `dsh plugin --profile <p> add <local dir>` requires the directory to be built (`lib/index.js` present) before it links. The Plugin Manager's `installBundle` (local source `specPackageName`) only reads `package.json`, but pnpm's `link:` behavior is what actually decides. | `smoke-install --mode links` after `pnpm build`; then repeat **before** `pnpm build`.                                                                                              | `smoke-install.yml`                | degradable — document "build first" in README either way     |
| U2  | Which profile template a bare profile must use for Host-only bundles. `dsh plugin` initializes with `DEFAULT_PROFILE_BUNDLES` = `[dsh-base]` only, so a profile created by `dsh plugin` alone has no Web app.                                                                          | `smoke-install` initializes with `--from-default-profile web`; confirm `--dump-config` contains the Web client rows.                                                               | `smoke-install.yml`                | settled by construction; keep the template choice documented |
| U3  | Whether the composed config's `--dump-config` output marks a row `disabled: true` when a plugin package is missing, and whether a row that fails to load keeps the process alive.                                                                                                      | `smoke-install` asserts each row name appears; add a negative control (remove one plugin package, expect a load diagnostic) when debugging.                                        | `scripts/smoke-install.mjs`        | blocking for the release-verification job                    |
| U4  | The Web app's readiness signal (port, log line) for an activation-level smoke (`dsh --profile <p> web`).                                                                                                                                                                               | W0: boot `web` with a temp `DSH_HOME`, record the port and the first "listening"/"ready" line, then encode a poll.                                                                 | manual spike                       | not needed for M1 (no activation assertion)                  |
| U5  | Whether `npm view <pkg>@<ver> dist.attestations.provenance` is the stable shape to assert (vs `--json` returning `null`).                                                                                                                                                              | first release: inspect the output of the assert step.                                                                                                                              | `release.yml`                      | blocking for the first release                               |
| U6  | Whether DSH rejects a `meta.parentSession` written for a non-subagent session (the field is validated as a string today; a future build may tighten it).                                                                                                                               | `smoke-install` asserts the child header after a fork once the controller exists (M1): fork, restart, `--dump-config` is silent, `ctx.sessionQuery.traceSession` returns the edge. | `smoke-install.yml` (add in M1)    | blocking for lineage (`lineageCarrier` fallback exists)      |
| U7  | Whether the harness keeps the `inheritedEventCount` value visible after a restart through `ctx.sessions.get()`, so the cut can be recovered without reading the log.                                                                                                                   | M1 integration test that forks, restarts, and reads the cut.                                                                                                                       | `*.itest.ts` (M1)                  | degradable — the cut is cached in the storage domain         |
| U8  | Whether a Client package may import `@deepseek-ai/dsh-typert-protocol` types from `./types` subpaths at runtime. `@Remote` decorators live there; the built Client used by this repository avoids decorators entirely (see ADR 0004) and calls the generated Remote methods by name.   | Read the installed `@deepseek-ai/dsh-client-ui-*` sources before writing the panel; confirm the module table permits the import.                                                   | `client-ui-session-tree`           | blocking for the panel                                       |
| U9  | The exact slot registration signatures of `sidebar.right` and `conversation.message.actions` in the DSH build under test.                                                                                                                                                              | Read the owning package README/source (`packages/client/ui-sidebar-right`, `ui-conversation`) in the installed release; record the slot id and props in ADR 0005.                  | manual spike                       | blocking for the panel                                       |
| U10 | Whether `ctx.llm.stream()` accepts a new `purpose` key through declaration merging without a harness change. Documented for issue plugins by other extension authors; confirm against the installed `LlmRequestPurposeMap`.                                                            | M1 integration test that runs a summarizer against a mock adapter.                                                                                                                 | `branch-summary-llm`               | blocking for summarization                                   |
| U11 | Whether `engines.dsh` semver ranges accept prerelease successors (`>=0.2.2-rc.5 <0.3.0` vs `0.2.3-rc.1`).                                                                                                                                                                              | `node -e 'require("semver").satisfies("0.2.3-rc.1","...")'` against the range; record.                                                                                             | `scripts/pack-check.mjs` follow-up | informational                                                |

## Facts already settled during W0 preparation

Recorded here so nobody re-derives them:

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
