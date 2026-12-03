/**
 * The zod codecs of the `sessionTimeline` unit: `stateSchema` validates a
 * persisted checkpoint before it seeds a fold, `viewSchema` validates the
 * wire value before it leaves the host. Kept apart from `./fold.ts` so the
 * fold stays readable; the schemas mirror `./fold.ts`'s state and
 * `./types.ts`'s view exactly.
 */

import { z } from 'zod'

import { PRUNED_SEQS_PER_TURN, USER_TEXT_HEAD_CHARS, type TimelineFoldState } from './fold.ts'
import type { SessionTimelineView } from './types.ts'

const seqNumber = z.number().int().safe()

const turnSegmentSchema = z.object({
  kind: z.literal('turn'),
  fromSeq: seqNumber,
  /** `-1` while open. */
  toSeq: z.number().int(),
  turn: z.number().int(),
  userMessageSeq: seqNumber.optional(),
  userTextHead: z.string().max(USER_TEXT_HEAD_CHARS).optional(),
  toolResultChars: z.number().int().nonnegative(),
  totalChars: z.number().int().nonnegative(),
  prunedSeqs: z.array(seqNumber).max(PRUNED_SEQS_PER_TURN).optional(),
})

const compactionSegmentSchema = z.object({
  kind: z.literal('compaction'),
  fromSeq: seqNumber,
  toSeq: z.number().int(),
  shadowedCount: z.number().int().nonnegative(),
})

const branchSummarySegmentSchema = z.object({
  kind: z.literal('branch-summary'),
  fromSeq: seqNumber,
  toSeq: seqNumber,
  generatedBy: z.enum(['llm', 'model']),
})

/** The persisted checkpoint row's `val` for this unit. */
export const timelineStateSchema: z.ZodType<TimelineFoldState> = z.object({
  headSeq: z.number().int(),
  segments: z.array(
    z.union([turnSegmentSchema, compactionSegmentSchema, branchSummarySegmentSchema]),
  ),
  openTurn: z
    .object({
      seq: seqNumber,
      turn: z.number().int(),
      userMessageSeq: seqNumber.optional(),
      userTextHead: z.string().max(USER_TEXT_HEAD_CHARS).optional(),
      toolResultChars: z.number().int().nonnegative(),
      totalChars: z.number().int().nonnegative(),
      prunedSeqs: z.array(seqNumber).max(PRUNED_SEQS_PER_TURN),
    })
    .nullable(),
  openCompaction: z
    .object({
      compactionId: z.string(),
      summarySeq: seqNumber,
    })
    .nullable(),
  callIdSeq: z.record(z.string(), seqNumber),
})

/** The wire value; `totalChars` is internal and never published. */
export const timelineViewSchema: z.ZodType<SessionTimelineView> = z.object({
  headSeq: z.number().int(),
  segments: z.array(
    z.union([
      z.object({
        kind: z.literal('turn'),
        fromSeq: seqNumber,
        toSeq: z.number().int(),
        turn: z.number().int(),
        userMessageSeq: seqNumber.optional(),
        userTextHead: z.string().max(USER_TEXT_HEAD_CHARS).optional(),
        toolResultChars: z.number().int().nonnegative(),
        prunedSeqs: z.array(seqNumber).max(PRUNED_SEQS_PER_TURN).optional(),
        estimatedTokens: z.number().int().nonnegative().optional(),
      }),
      compactionSegmentSchema,
      branchSummarySegmentSchema,
    ]),
  ),
})
