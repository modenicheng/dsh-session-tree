# Spike records

One file per spike run: `w0-YYYY-MM-DD.md`. A spike records what was executed,
what was observed, and the decision that follows. Use it to settle an entry in
[`docs/unverified.md`](../unverified.md); when an entry is settled, strike it
there and link the record here.

## Record template

```md
# W0 spike YYYY-MM-DD

Environment: DSH <version>, Node <version>, OS <name>, pnpm <version>, npm <version>.
Command: exact command, quoted.

## Observations

Paste the exact output or the relevant lines, labelled with what produced them.

## Decisions

- [U#] What the observation settles, and what the code does now.
- What remains unknown.
```
