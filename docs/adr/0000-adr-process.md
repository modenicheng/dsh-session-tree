# ADR 0000 — How to write an ADR

Status: accepted · Date: 2026-12-03

One decision per file, named `NNNN-short-slug.md`, numbered in order. Keep it
short enough that a reviewer can disagree with the decision, not the prose.

## Template

```md
# ADR NNNN — Decision in one sentence

Status: proposed | accepted | superseded by ADR MMMM · Date: YYYY-MM-DD

## Context

The facts that force a decision. Link to the harness source, docs, or a spike
in `docs/spikes/`. No opinions here.

## Decision

What we do. Written as an instruction to an implementer.

## Consequences

What becomes easy, what becomes impossible, and which fact would make us
revisit this decision.

## Alternatives

What we rejected, and why — one line each.
```

## Rules

- An ADR that describes how the _harness_ works is wrong: link to the harness
  docs instead, and keep the ADR for _our_ choice.
- When a decision changes, write a new ADR that supersedes the old one; do not
  rewrite history in the old file.
- Implementation must cite the ADR number where the decision is enforced.
