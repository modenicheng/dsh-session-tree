# Contributing

Read `PRD.md` and `docs/ARCHITECTURE.md` before a change that touches behavior;
they carry the requirement numbers the code cites.

## Setup

```sh
pnpm install
pnpm run check        # lint, format, typecheck, build, unit coverage, pack-check
```

Node 24 and pnpm 10 are required.

## What a pull request needs

1. **A changeset** if a user can observe the change (`.changeset/README.md` says
   which bump and what to write).
2. **A test** for new logic. Pure functions get a `src/*.spec.ts`; anything that
   needs the harness should be marked `*.itest.ts` and documented in
   `docs/unverified.md` until it runs in CI.
3. **A comment on every harness assumption.** If the code depends on a harness
   behavior this repository has not proven, cite the `docs/unverified.md` id.
4. **`pnpm changeset` names the behavior, not the diff** — the summary becomes
   the CHANGELOG entry users read.

## Commits

Conventional Commits (`type(scope): summary`), English. One concern per commit.

## Review

At least one review. Changes to the fork path (`forkSession`), the storage
domain`, or a Remote contract need a second reviewer: they decide what lands in
users' session data.
