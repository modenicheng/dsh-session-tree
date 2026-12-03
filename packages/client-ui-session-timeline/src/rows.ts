/**
 * Pure row derivation for the timeline View: which segments render, and why a
 * rewind button is disabled. Kept out of the component so the rules are
 * testable without a browser.
 *
 * Disable rules (T10 spec):
 * - `noPrompt` — the segment records no `user/message`, so there is no turn
 *   boundary to redo;
 * - `running` — the conversation is executing this turn right now (open turn
 *   on a running session);
 * - `branched` — a child session is already cut at or inside this turn
 *   (`atSeq >= fromSeq - 1` covers the redo-turn cut `fromSeq - 1`), so the
 *   same redo would duplicate an existing branch.
 *
 * The LAST turn stays rewirable when none of these apply: redoing the latest
 * prompt is the primary rewind path (the same cut `/rewind` makes).
 */

import type {
  SessionTimelineSegment,
  SessionTimelineTurnSegment,
  SessionTimelineView,
} from '@modenicheng/dsh-session-tree-projection/types'

/** Why one row's rewind button is disabled; `false` means enabled. */
export type RewindBlock = false | 'running' | 'branched' | 'noPrompt'

/** One renderable turn row. */
export interface TurnRow {
  readonly segment: SessionTimelineTurnSegment
  readonly block: RewindBlock
}

/** Sorted cut seqs of one session's direct children. */
export function childCuts(
  tree: {
    readonly nodes: readonly { readonly parentSessionId: string; readonly atSeq?: number }[]
  },
  sessionId: string,
): readonly number[] {
  return tree.nodes
    .filter((node) => node.parentSessionId === sessionId && node.atSeq !== undefined)
    .map((node) => node.atSeq as number)
    .sort((a, b) => a - b)
}

/** Whether the open or closed turn is rewirable. */
export function rewindBlockOf(
  segment: SessionTimelineTurnSegment,
  cuts: readonly number[],
  running: boolean,
  headSeq: number,
): RewindBlock {
  if (segment.userMessageSeq === undefined) return 'noPrompt'
  const open = segment.toSeq < 0
  if (running && open) return 'running'
  const toSeqEffective = open ? headSeq : segment.toSeq
  const fromBoundary = segment.fromSeq - 1
  const branched = cuts.some((cut) => cut >= fromBoundary && cut <= toSeqEffective)
  return branched ? 'branched' : false
}

/** The turn rows of one view, in view order, with their rewind state. */
export function turnRowsOf(
  view: SessionTimelineView,
  cuts: readonly number[],
  running: boolean,
): readonly TurnRow[] {
  const rows: TurnRow[] = []
  for (const segment of view.segments) {
    if (segment.kind !== 'turn') continue
    rows.push({
      segment,
      block: rewindBlockOf(segment, cuts, running, view.headSeq),
    })
  }
  return rows
}

/** The newest turn that records a user prompt — the header action's target. */
export function latestPromptTurn(
  view: SessionTimelineView,
): SessionTimelineTurnSegment | undefined {
  for (let index = view.segments.length - 1; index >= 0; index -= 1) {
    const segment = view.segments[index]
    if (segment?.kind === 'turn' && segment.userMessageSeq !== undefined) return segment
  }
  return undefined
}

/** Turn-number label for one non-turn segment row marker. */
export function isTurnSegment(segment: SessionTimelineSegment): boolean {
  return segment.kind === 'turn'
}
