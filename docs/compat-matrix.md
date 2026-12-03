# Compatibility matrix

Rows are released versions of this bundle; columns are DSH releases it was
verified against. "Verified" means `smoke-install.yml` passed on all three
operating systems with the bundle installed into a bare profile, plus, from M1
on, the behavior checks in the milestone's acceptance list.

| Bundle version              | DSH 0.2.2-rc.5 | DSH 0.2.3-alpha.3 | Notes                                  |
| --------------------------- | -------------- | ----------------- | -------------------------------------- |
| 0.1.0 (planned, unreleased) | expected       | not tested        | M1; `engines.dsh: >=0.2.2-rc.5 <0.3.0` |

Add a row when a version is released; add a column when a new DSH release is
adopted in `smoke-install.yml`.

## What each column demonstrates

- **Installed and composed**: `dsh plugin add` succeeds and `--dump-config`
  contains every row from the bundle patch.
- **Resources visible**: icon, `locale/en.json`, `docs/DETAIL.md`, and the Client
  entry ship in the package (asserted from the installed tree).
- **Behavior**: the milestone acceptance scenarios run against a mock or a real
  provider.

## Adopting a new DSH release

1. Add the version string to `matrix.dsh` in `.github/workflows/smoke-install.yml`.
2. Widen `engines.dsh` and every `@deepseek-ai/*` peer range together.
3. Re-run `docs/unverified.md` items that name a harness behavior.
4. Record the result here, then ship a `patch` release with a changeset that
   says which DSH releases are now verified.
