/**
 * Wire vocabulary of the `sessionTimeline` projection.
 *
 * Split from `./fold.ts`/`./index.ts` so Client packages can import these
 * types without loading the Cordis service module. Never import a Cordis or
 * harness runtime value from this file: it must stay erasable.
 *
 * The `declare module` merge below adds the `sessionTimeline` key to the
 * harness's merge-extensible client projection table, typed end to end (host
 * unit, wire block, client store, React `useProjection` hook) through
 * `@deepseek-ai/dsh-session-projection/types` — the pure-type outlet, so a
 * Client program never drags this package's host-side Context merge in.
 */

/** One segment kind. */
export type SessionTimelineSegmentKind = 'turn' | 'compaction' | 'branch-summary'

/** One conversation turn: prompt, answer, and the tool results it produced. */
export interface SessionTimelineTurnSegment {
  readonly kind: 'turn'
  /** Seq of the `turn/start` event. */
  readonly fromSeq: number
  /**
   * Seq of the closing `turn/end` event, or `-1` while the turn is still
   * open.
   */
  readonly toSeq: number
  /** The turn number the log assigned. */
  readonly turn: number
  /** Seq of the turn's first `user/message`, when the turn recorded one. */
  readonly userMessageSeq?: number
  /** First line of that prompt, truncated at 120 characters. */
  readonly userTextHead?: string
  /** Model-visible text characters of the turn's `tool/result` events. */
  readonly toolResultChars: number
  /**
   * Seqs of `tool/result` events this turn lost to a prune replacement
   * (`compaction/prune`); the original events remain readable in the log and
   * a reader can fetch them with `expand`.
   */
  readonly prunedSeqs?: readonly number[]
  /** Fixed-heuristic estimate, present only when the row config enables it. */
  readonly estimatedTokens?: number
}

/** One compaction: a shadowed range collapsed into one summary marker. */
export interface SessionTimelineCompactionSegment {
  readonly kind: 'compaction'
  /** Seq of the `compaction/summary` event that anchors the marker. */
  readonly fromSeq: number
  /** Seq of the closing `compaction/end`, or `-1` while it is open. */
  readonly toSeq: number
  /** How many surface nodes the summary shadowed. */
  readonly shadowedCount: number
}

/** One branch summary injected into this session by a fork. */
export interface SessionTimelineBranchSummarySegment {
  readonly kind: 'branch-summary'
  readonly fromSeq: number
  readonly toSeq: number
  /** `llm` for a generated summary; `model` for one the model wrote itself. */
  readonly generatedBy: 'llm' | 'model'
}

export type SessionTimelineSegment =
  | SessionTimelineTurnSegment
  | SessionTimelineCompactionSegment
  | SessionTimelineBranchSummarySegment

/** The whole client-visible value of the `sessionTimeline` key. */
export interface SessionTimelineView {
  /**
   * Seq of the last event this unit folded into the state. Unrelated events
   * leave the state untouched (same-reference rule), so this trails the log
   * head across events the fold does not read.
   */
  readonly headSeq: number
  /**
   * Segments in ascending `fromSeq` order. A compaction that ran inside an
   * open turn nests: the turn segment's `[fromSeq, toSeq]` log range encloses
   * the compaction marker's.
   */
  readonly segments: readonly SessionTimelineSegment[]
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** The session-tree timeline: turns, compactions, branch summaries. */
    sessionTimeline: SessionTimelineView
  }
}
