/**
 * The pure fold behind the `sessionTimeline` projection unit.
 *
 * Every function here is synchronous, total over unknown events, and free of
 * harness imports: the event is described by the fields the fold reads
 * (`seq`, `type`, `data`), which a harness `SessionEvent` satisfies
 * structurally. The service in `./index.ts` closes the fold over its row
 * config; `apply` MUST return the same state reference for an event the fold
 * does not read, because the projection drive compares references with
 * `Object.is` to skip all downstream work.
 *
 * Segment model (FR-L3):
 * - a `turn/start` opens a turn; `turn/end` closes it into one `turn` segment;
 * - a `compaction/summary` shadows its `shadowedRange`: closed segments fully
 *   inside the range are dropped, the open turn survives, and a `compaction`
 *   segment anchored at the summary seq is inserted in ascending order. A
 *   compaction that ran inside an open turn nests: the turn's
 *   `[fromSeq, toSeq]` log range encloses the compaction marker's;
 * - a `compaction/prune` does not drop segments: the pruned `tool/result`
 *   seqs are recorded on the turn segment that contains them, so a reader can
 *   expand back to the original event;
 * - a `user/message` whose `source.kind` is `branch-summary` becomes a
 *   `branch-summary` segment;
 * - `tool/result` text length accumulates on the open turn, and its
 *   `callId` is recorded for later expansion.
 */

import type {
  SessionTimelineBranchSummarySegment,
  SessionTimelineCompactionSegment,
  SessionTimelineSegment,
  SessionTimelineView,
} from './types.ts'

/** Row-level fold options, closed over by the service. */
export interface TimelineFoldOptions {
  /** Attach a fixed-heuristic `estimatedTokens` to every turn segment. */
  readonly estimateTokens: boolean
}

/** The parts of one log entry the fold reads. */
export interface TimelineEvent {
  readonly seq: number
  readonly type: string
  readonly data: unknown
}

/** First line kept from a prompt; longer prompts are truncated. */
export const USER_TEXT_HEAD_CHARS = 120

/** Pruned seqs kept on one turn segment; older prunes fall off. */
export const PRUNED_SEQS_PER_TURN = 32

/** The chars-per-token divisor of the fixed heuristic estimate. */
const CHARS_PER_TOKEN = 4

/** One turn while it is open. */
interface OpenTurn {
  readonly seq: number
  readonly turn: number
  userMessageSeq?: number
  userTextHead?: string
  toolResultChars: number
  totalChars: number
  prunedSeqs: number[]
}

/** One compaction between its `summary` and its `end`. */
interface OpenCompaction {
  readonly compactionId: string
  readonly summarySeq: number
}

/** A closed turn segment while it lives in the state (before the view strips it). */
export interface FoldTurnSegment {
  readonly kind: 'turn'
  readonly fromSeq: number
  readonly toSeq: number
  readonly turn: number
  readonly userMessageSeq?: number
  readonly userTextHead?: string
  readonly toolResultChars: number
  /** Prompt + answer + tool text chars; the view never publishes this. */
  readonly totalChars: number
  readonly prunedSeqs?: readonly number[]
}

/** Internal state segment: a fold turn or a published compaction/summary marker. */
export type FoldSegment =
  | FoldTurnSegment
  | SessionTimelineCompactionSegment
  | SessionTimelineBranchSummarySegment

/** The fold's working state. Plain JSON, so the projection cache can persist it. */
export interface TimelineFoldState {
  headSeq: number
  /** Closed segments, kept in ascending `fromSeq` order. */
  segments: FoldSegment[]
  openTurn: OpenTurn | null
  openCompaction: OpenCompaction | null
  /** `tool/result` callId → its seq. */
  callIdSeq: Record<string, number>
}

/** State for the empty log. */
export function initialTimelineState(): TimelineFoldState {
  return {
    headSeq: -1,
    segments: [],
    openTurn: null,
    openCompaction: null,
    callIdSeq: {},
  }
}

/** The event vocabulary the fold reads. */
const FOLDED_TYPES: ReadonlySet<string> = new Set([
  'turn/start',
  'turn/end',
  'compaction/summary',
  'compaction/end',
  'compaction/prune',
  'user/message',
  'tool/result',
])

/**
 * Fold one committed event. Returns the SAME reference for every event the
 * fold does not read (the projection drive's zero-work contract); a read
 * event produces a fresh state object.
 */
export function applyTimelineEvent(
  state: TimelineFoldState,
  event: TimelineEvent,
): TimelineFoldState {
  if (!FOLDED_TYPES.has(event.type)) return state
  switch (event.type) {
    case 'turn/start':
      return foldTurnStart(state, event)
    case 'turn/end':
      return foldTurnEnd(state, event)
    case 'compaction/summary':
      return foldCompactionSummary(state, event)
    case 'compaction/end':
      return foldCompactionEnd(state, event)
    case 'compaction/prune':
      return foldCompactionPrune(state, event)
    case 'user/message':
      return foldUserMessage(state, event)
    case 'tool/result':
      return foldToolResult(state, event)
  }
  return state
}

function foldTurnStart(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const turn = readTurnNumber(event)
  if (turn === undefined) return state
  return {
    ...state,
    headSeq: event.seq,
    openTurn: {
      seq: event.seq,
      turn,
      toolResultChars: 0,
      totalChars: 0,
      prunedSeqs: [],
    },
  }
}

function foldTurnEnd(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const openTurn = state.openTurn
  if (openTurn === null) return state
  const turn = readTurnNumber(event)
  if (turn !== undefined && turn !== openTurn.turn) return state
  return {
    ...state,
    headSeq: event.seq,
    segments: insertSegment(state.segments, turnSegmentOf(openTurn, event.seq)),
    openTurn: null,
  }
}

function foldCompactionSummary(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const data = event.data as
    | {
        compactionId?: unknown
        shadowedRange?: { start?: unknown; end?: unknown }
        shadowedSeqs?: unknown
      }
    | undefined
  const compactionId = typeof data?.compactionId === 'string' ? data.compactionId : undefined
  const start = asSeq(data?.shadowedRange?.start)
  const end = asSeq(data?.shadowedRange?.end)
  const shadowedSeqs = Array.isArray(data?.shadowedSeqs) ? data.shadowedSeqs : []
  if (compactionId === undefined || start === undefined || end === undefined) return state
  // Drop the closed segments the summary swallowed; a straddling closed
  // segment (it started before the range) keeps its head. The open turn
  // survives: the compaction ran inside it and its post-summary content is
  // still live.
  const kept = state.segments.filter(
    (segment) => !(segment.fromSeq >= start && segment.toSeq >= 0 && segment.toSeq <= end),
  )
  const segment: SessionTimelineCompactionSegment = {
    kind: 'compaction',
    fromSeq: event.seq,
    toSeq: -1,
    shadowedCount: shadowedSeqs.length,
  }
  return {
    ...state,
    headSeq: event.seq,
    segments: insertSegment(kept, segment),
    openCompaction: { compactionId, summarySeq: event.seq },
  }
}

function foldCompactionEnd(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const open = state.openCompaction
  if (open === null) return state
  const data = event.data as { compactionId?: unknown } | undefined
  if (typeof data?.compactionId === 'string' && data.compactionId !== open.compactionId) {
    return state
  }
  const segments = state.segments.map((segment) =>
    segment.kind === 'compaction' && segment.fromSeq === open.summarySeq && segment.toSeq === -1
      ? { ...segment, toSeq: event.seq }
      : segment,
  )
  return { ...state, headSeq: event.seq, segments, openCompaction: null }
}

function foldCompactionPrune(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const data = event.data as { shadowedSeqs?: unknown } | undefined
  const shadowedSeqs = Array.isArray(data?.shadowedSeqs)
    ? data.shadowedSeqs.filter((seq): seq is number => typeof seq === 'number')
    : []
  if (shadowedSeqs.length === 0) return state
  const pruned = shadowedSeqs.slice(0, PRUNED_SEQS_PER_TURN)
  // Attach each pruned seq to the closed turn that contains it; seqs inside
  // the open turn land on the segment it will become. Segments survive a
  // prune: their prompts and surviving results are still on the surface.
  const segments = state.segments.map((segment): FoldSegment => {
    if (segment.kind !== 'turn') return segment
    const inside = pruned.filter((seq) => seq >= segment.fromSeq && seq <= segment.toSeq)
    if (inside.length === 0) return segment
    return {
      ...segment,
      prunedSeqs: [...(segment.prunedSeqs ?? []), ...inside].slice(0, PRUNED_SEQS_PER_TURN),
    }
  })
  const open = state.openTurn
  if (open !== null) {
    const inside = pruned.filter((seq) => seq >= open.seq)
    if (inside.length > 0) {
      const openTurn: OpenTurn = {
        ...open,
        prunedSeqs: [...open.prunedSeqs, ...inside].slice(0, PRUNED_SEQS_PER_TURN),
      }
      return { ...state, headSeq: event.seq, segments, openTurn }
    }
  }
  return { ...state, headSeq: event.seq, segments }
}

function foldUserMessage(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const summary = readBranchSummary(event)
  if (summary !== undefined) {
    const segment: SessionTimelineSegment = {
      kind: 'branch-summary',
      fromSeq: event.seq,
      toSeq: event.seq,
      generatedBy: summary.generatedBy,
    }
    return { ...state, headSeq: event.seq, segments: insertSegment(state.segments, segment) }
  }
  const openTurn = state.openTurn
  if (openTurn === null) return state
  const text = messageText(event)
  if (openTurn.userMessageSeq !== undefined) {
    // Later user messages of the same turn (injected context, steering) only
    // add text volume.
    return {
      ...state,
      headSeq: event.seq,
      openTurn: { ...openTurn, totalChars: openTurn.totalChars + text.length },
    }
  }
  return {
    ...state,
    headSeq: event.seq,
    openTurn: {
      ...openTurn,
      userMessageSeq: event.seq,
      userTextHead: headLine(text),
      totalChars: openTurn.totalChars + text.length,
    },
  }
}

function foldToolResult(state: TimelineFoldState, event: TimelineEvent): TimelineFoldState {
  const data = event.data as { message?: { toolCallId?: unknown; content?: unknown } } | undefined
  const callId = typeof data?.message?.toolCallId === 'string' ? data.message.toolCallId : undefined
  const openTurn = state.openTurn
  if (callId === undefined && openTurn === null) return state
  const chars = messageText(event).length
  const next: TimelineFoldState = { ...state, headSeq: event.seq }
  if (callId !== undefined) {
    next.callIdSeq = { ...state.callIdSeq, [callId]: event.seq }
  }
  if (openTurn !== null) {
    next.openTurn = {
      ...openTurn,
      toolResultChars: openTurn.toolResultChars + chars,
      totalChars: openTurn.totalChars + chars,
    }
  }
  return next
}

/** The whole client view of the current state. */
export function timelineViewOf(
  state: TimelineFoldState,
  options: TimelineFoldOptions,
): SessionTimelineView {
  const segments: FoldSegment[] = [...state.segments]
  if (state.openTurn !== null) {
    segments.push(turnSegmentOf(state.openTurn, -1))
  }
  segments.sort((a, b) => a.fromSeq - b.fromSeq)
  const viewSegments = segments.map((segment): SessionTimelineSegment => {
    if (segment.kind === 'turn' && 'totalChars' in segment) {
      const { totalChars, ...turn } = segment
      return options.estimateTokens
        ? { ...turn, estimatedTokens: Math.ceil(totalChars / CHARS_PER_TOKEN) }
        : turn
    }
    return segment
  })
  return { headSeq: state.headSeq, segments: viewSegments }
}

// ------------------------------------------------------------------ readers

interface BranchSummaryRead {
  readonly generatedBy: 'llm' | 'model'
}

function readBranchSummary(event: TimelineEvent): BranchSummaryRead | undefined {
  const source = (event.data as { source?: unknown } | undefined)?.source
  if (typeof source !== 'object' || source === null) return undefined
  if ((source as { kind?: unknown }).kind !== 'branch-summary') return undefined
  const generatedBy = (source as { generatedBy?: unknown }).generatedBy
  return { generatedBy: generatedBy === 'model' ? 'model' : 'llm' }
}

function readTurnNumber(event: TimelineEvent): number | undefined {
  const turn = (event.data as { turn?: unknown } | undefined)?.turn
  return typeof turn === 'number' ? turn : undefined
}

/**
 * Model-visible text of a message event: its text content blocks joined.
 *
 * The three message events carry their message at different depths in
 * `data` (`dsh-session` `SessionEventMap`): a `user/message` event's `data`
 * IS the `UserMessage`, so its blocks are at `data.content`; an
 * `assistant/message` or `tool/result` event wraps the message beside
 * `turn`/`step`, so the blocks are at `data.message.content`. Reading the
 * wrong one returns no text — which is how the first timeline showed
 * "(prompt not recorded)" for every turn.
 */
function messageText(event: TimelineEvent): string {
  const data = event.data as { content?: unknown; message?: { content?: unknown } } | undefined
  const content = event.type === 'user/message' ? data?.content : data?.message?.content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (
      typeof block === 'object' &&
      block !== null &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      const piece = (block as { text: string }).text
      text = text === '' ? piece : `${text}\n${piece}`
    }
  }
  return text
}

function headLine(text: string): string {
  const firstLine = text.split('\n', 1)[0] ?? ''
  const collapsed = firstLine.replace(/\s+/g, ' ').trim()
  return collapsed.length > USER_TEXT_HEAD_CHARS
    ? `${collapsed.slice(0, USER_TEXT_HEAD_CHARS - 1)}…`
    : collapsed
}

function turnSegmentOf(openTurn: OpenTurn, toSeq: number): FoldTurnSegment {
  return {
    kind: 'turn',
    fromSeq: openTurn.seq,
    toSeq,
    turn: openTurn.turn,
    toolResultChars: openTurn.toolResultChars,
    totalChars: openTurn.totalChars,
    ...(openTurn.userMessageSeq === undefined ? {} : { userMessageSeq: openTurn.userMessageSeq }),
    ...(openTurn.userTextHead === undefined || openTurn.userTextHead === ''
      ? {}
      : { userTextHead: openTurn.userTextHead }),
    ...(openTurn.prunedSeqs.length === 0 ? {} : { prunedSeqs: [...openTurn.prunedSeqs] }),
  }
}

/** Insert keeping ascending `fromSeq` order; later segments win ties. */
function insertSegment(segments: FoldSegment[], segment: FoldSegment): FoldSegment[] {
  const index = segments.findIndex((existing) => existing.fromSeq > segment.fromSeq)
  if (index === -1) return [...segments, segment]
  return [...segments.slice(0, index), segment, ...segments.slice(index)]
}

function asSeq(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
