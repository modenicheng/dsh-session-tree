# ADR 0003 — The abandoned tail is the user's choice: summarize or discard

Status: accepted · Date: 2026-12-03

## Context

Branching at `atSeq` drops everything the parent did after that point. Two
useful outcomes exist and neither is always right:

- **keep it as knowledge**: the new branch should know what was tried, which
  files changed, and why the direction was abandoned;
- **leave it out**: the user wants a clean retry and the tail is noise.

Guessing either way is wrong for half the users, and a summary costs an LLM
call with the user's tokens.

## Decision

`tail: 'summarize' | 'discard'` is an explicit parameter of the fork request.

- The UI dialog asks on every branch by default (`tailPolicy: 'ask'`); the
  bundle Config can pin `summarize` or `discard` for users who always want one.
- Commands and model tools pass it explicitly (`/rewind … summarize|discard`).
- `discard` performs **no** LLM call and injects nothing.
- `summarize` injects exactly one `user/message` with a typed source
  `<branch-summary from=… to=… generatedBy="llm"|"model">` after the inherited
  prefix; an empty tail performs no call.
- A summary failure never fails the fork: the branch is created without the
  message and the event records `summaryStatus`.
- The parent session is byte-identical after either mode.

## Consequences

- The default path asks; automation (tools, commands) must pass the flag.
- The summarized branch's first model request differs from the plain prefix at
  one message, which is after the cached prefix — the cache still matches.
- A user who wants _both_ can branch twice.

## Alternatives

- **Always summarize** — pays tokens on every retry and pollutes a clean retry.
- **Never summarize** — the branch repeats mistakes the abandoned tail already
  solved.
- **Summarize into the parent** — mutates the surviving branch, and the parent
  must stay untouched.
