# Releasing

Two workflows cooperate; a human decides when:

1. **version.yml** — every push to `main` with unreleased changesets opens or
   updates the `chore: version packages` pull request (lockstep bump, CHANGELOG).
2. **release.yml** — merging that pull request changes `packages/*/package.json`,
   which triggers the release: build, pack-check, `pnpm pack` + `npm publish`
   per package over OIDC Trusted Publishing, provenance assertion, then a
   `verify-published` job that installs the bundle **from the registry** into a
   bare profile on Linux, macOS, and Windows. If verification fails, every
   published version is deprecated automatically and an issue opens.

## Why `pnpm pack` + `npm publish`

`pnpm publish` does not perform npm's OIDC token exchange, so Trusted Publishing
only works through the npm CLI (≥ 11.5.1; Node 24 still bundles npm 10 — the
workflow installs `npm@^11.15.0`). `pnpm pack` rewrites `workspace:*` specs to
the sibling's exact version in the tarball, which is the only rewrite we need;
`npm publish <tarball>` then does the authenticated, attested publish.

The same split avoids `changesets/action`'s pnpm publish path entirely. Note in
the release log which tarballs were published and which were skipped as already
present — the step is idempotent so a re-run is safe.

## One-time bootstrap (npm cannot do this over OIDC)

A trusted publisher is configured on an existing package's settings page, so a
brand-new name cannot be published over OIDC. For each package name:

1. Publish a placeholder once, from a trusted machine, with 2FA:

   ```sh
   cd packages/session-tree-bundle
   pnpm pack
   npm publish pnpm-pack-*.tgz --access public --tag bootstrap
   ```

   `bootstrap` is not `latest`, so nobody installs the placeholder by default.
   All six package names must exist before the first real release.

2. On `npmjs.com` → _Package settings → Publishing access → Trusted publishers_
   add a **GitHub Actions** entry for each package:

   | field                | value              |
   | -------------------- | ------------------ |
   | Organization or user | `modenicheng`      |
   | Repository           | `dsh-session-tree` |
   | Workflow filename    | `release.yml`      |
   | Environment          | `release`          |

3. In the GitHub repository, create the Environment `release` (no secrets).

4. Merge the first real version pull request. The bootstrap dist tag stays
   behind; `npm deprecate` it or delete it by hand if npm allows.

Check for packages whose trusted-publisher entry failed to save: the npm web
form has a known issue where the entry silently reverts. `release.yml` fails
loudly (401/404 on publish) rather than silently skipping, so a broken entry is
visible on the first release attempt.

## Prereleases

```sh
pnpm changeset pre enter next
# merge changesets as usual — they publish to the `next` dist tag
pnpm changeset pre exit
```

Choose a DSH target the code claims to support: `engines.dsh` must accept it, or
installation refuses the bundle.

## Hotfix

- A shipped version with a defect that cannot wait: write a `patch` changeset,
  merge, let the release run.
- npm cannot unpublish a version older than 72 hours. For an unusable release,
  `npm deprecate <name>@<version> "<reason>; use <fix>"` and ship a fix. The
  CHANGELOG must name the deprecated version.
- `docs/compat-matrix.md` gets a row per released version × verified DSH
  release; update it in the same pull request as the changeset.

## Local dry run

```sh
pnpm run build
pnpm run pack-check
pnpm run pack:all          # packs every package into .pack-check/ and asserts tarballs
# then smoke-test with a local DSH installation:
DSH_ENTRY=<dsh>/lib/bin.js DSH_HOME=$(mktemp -d) node scripts/smoke-install.mjs --mode tarballs
```
