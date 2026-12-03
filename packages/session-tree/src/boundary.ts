/**
 * Pure functions the whole repository shares: boundary arithmetic and event
 * inspection. They take only the fields they read, so they are testable without
 * a harness runtime and identical on Host and Client.
 *
 * The types here deliberately describe the *shape* of supported events rather
 * than importing `@deepseek-ai/dsh-session`, whose declarations are merged by
 * several packages and are not all replay-safe outside the harness.
 */

import type { BoundaryHint } from './types.ts'

/** A harness session id. */
export type SessionId = string

/** An inclusive position in a session's append-only log. */
export type Seq = number

/** The parts of one log entry the tree cares about. */
export interface EventLike {
  readonly seq: Seq
  readonly type: string
  /** Event payload; shape depends on `type`. */
  readonly data?: unknown
  /** Model-visible text, already projected by the caller; what a summary reads. */
  readonly text?: string
}

/** Read the `turn` field a turn-scoped event carries, when it has one. */
export function turnOf(event: EventLike): number | undefined {
  const data = event.data
  if (typeof data !== 'object' || data === null) return undefined
  const turn = (data as { turn?: unknown }).turn
  return typeof turn === 'number' ? turn : undefined
}

/**
 * The seq immediately before `seq`: the boundary used to cut *before* an event.
 * Returns `undefined` when the cut would precede the first event, which is
 * "branch from a brand-new conversation" and carries nothing to summarize.
 */
export function beforeSeq(seq: Seq): Seq | undefined {
  return seq > 0 ? seq - 1 : undefined
}

/**
 * Find the `turn/start` event whose turn contains `seq`: the last `turn/start`
 * at or before `seq`. Returns `undefined` when the history has no turns yet.
 */
export function turnStartAt(events: readonly EventLike[], seq: Seq): EventLike | undefined {
  let candidate: EventLike | undefined
  for (const event of events) {
    if (event.seq > seq) break
    if (event.type === 'turn/start') candidate = event
  }
  return candidate
}

/**
 * Resolve a boundary hint to the parent event seq the child inherits through.
 *
 * - `redo-turn` cuts immediately before the turn that contains `hint.seq`;
 * - `continue-at` and `exact` use `hint.seq` as-is.
 *
 * Returns `undefined` for a `redo-turn` with no `turn/start` before it: there is
 * no earlier turn to redo, and cutting at the very start would only discard
 * nothing.
 */
export function resolveBoundary(events: readonly EventLike[], hint: BoundaryHint): Seq | undefined {
  switch (hint.kind) {
    case 'exact':
    case 'continue-at':
      return guardSeq(hint.seq)
    case 'redo-turn': {
      const start = turnStartAt(events, hint.seq)
      if (start === undefined) return undefined
      return beforeSeq(start.seq)
    }
    default: {
      const unreachable: never = hint
      throw new Error(`unknown boundary hint ${JSON.stringify(unreachable)}`)
    }
  }
}

function guardSeq(seq: Seq): Seq {
  if (!Number.isInteger(seq) || seq < 0) {
    throw new Error(`a boundary must be a non-negative integer, received ${String(seq)}`)
  }
  return seq
}

/**
 * The events a branch inherits: everything at or before `atSeq`.
 *
 * The cut is inclusive of the parent's event at `atSeq`. A cut left inside an
 * open turn is legal; the fork seed closes the open tail with synthetic
 * tool results and step/turn closers of its own (see ADR 0003 and the
 * harness's `ctx.sessions.fork`).
 */
export function inheritedEvents<T extends EventLike>(
  events: readonly T[],
  atSeq: Seq,
): readonly T[] {
  const start = events.findIndex((event) => event.seq === atSeq)
  if (start === -1) {
    throw new Error(`no event with seq ${atSeq} in the supplied log`)
  }
  return events.slice(0, start + 1)
}

/**
 * The events a branch abandons: everything strictly after `atSeq`. These are the
 * only events a branch summary may read.
 */
export function abandonedEvents<T extends EventLike>(
  events: readonly T[],
  atSeq: Seq,
): readonly T[] {
  return events.filter((event) => event.seq > atSeq)
}

/** Structural equality for two event logs, used by the fork dry run. */
export function sameEvents(a: readonly EventLike[], b: readonly EventLike[]): boolean {
  if (a.length !== b.length) return false
  return a.every((event, index) => {
    const other = b[index]
    return other !== undefined && other.seq === event.seq && other.type === event.type
  })
}
