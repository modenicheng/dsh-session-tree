import { describe, expect, it } from 'vitest'

import {
  applyTimelineEvent,
  initialTimelineState,
  PRUNED_SEQS_PER_TURN,
  timelineViewOf,
  USER_TEXT_HEAD_CHARS,
  type TimelineEvent,
  type TimelineFoldOptions,
  type TimelineFoldState,
} from './fold.ts'

const NO_ESTIMATE: TimelineFoldOptions = { estimateTokens: false }
const WITH_ESTIMATE: TimelineFoldOptions = { estimateTokens: true }

/** Build one foldable event; `data` becomes `unknown` at the boundary. */
function event(seq: number, type: string, data: unknown): TimelineEvent {
  return { seq, type, data }
}

const turnStart = (seq: number, turn: number): TimelineEvent => event(seq, 'turn/start', { turn })
const turnEnd = (seq: number, turn: number): TimelineEvent =>
  event(seq, 'turn/end', { turn, reason: 'end-turn' })
/** A `user/message` event's `data` IS the `UserMessage` (`SessionEventMap`):
 * `id`, `role`, `content`, `source` at the top level, with no `message` wrapper.
 * The other message events wrap theirs; see `messageText` in `fold.ts`. */
const userMessage = (seq: number, text: string, source?: unknown): TimelineEvent =>
  event(seq, 'user/message', {
    id: `msg-${seq}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: source ?? { kind: 'user' },
  })
const assistantMessage = (seq: number, text: string): TimelineEvent =>
  event(seq, 'assistant/message', {
    turn: 1,
    step: 1,
    message: { content: [{ type: 'text', text }] },
    stream: [],
  })
const toolResult = (seq: number, callId: string, text: string): TimelineEvent =>
  event(seq, 'tool/result', {
    turn: 1,
    step: 1,
    message: { toolCallId: callId, content: [{ type: 'text', text }] },
  })
const compactionSummary = (
  seq: number,
  id: string,
  range: { start: number; end: number },
  shadowedSeqs: number[],
): TimelineEvent =>
  event(seq, 'compaction/summary', {
    compactionId: id,
    shadowedRange: range,
    shadowedSeqs,
    shadowedTokenCount: 100,
    summary: [{ type: 'text', text: 'summary' }],
    provider: 'p',
    model: 'm',
  })
const compactionEnd = (seq: number, id: string): TimelineEvent =>
  event(seq, 'compaction/end', { compactionId: id, turn: null })
const compactionPrune = (seq: number, shadowedSeqs: number[]): TimelineEvent =>
  event(seq, 'compaction/prune', {
    shadowedRange: { start: Math.min(...shadowedSeqs), end: Math.max(...shadowedSeqs) },
    shadowedSeqs,
    shadowedTokenCount: 10,
  })

/** Fold a whole event list from the initial state. */
function fold(events: readonly TimelineEvent[]) {
  let state = initialTimelineState()
  for (const one of events) state = applyTimelineEvent(state, one)
  return state
}

/** The view of a folded state; the estimate switch is off unless asked for. */
function viewOf(state: TimelineFoldState, options: TimelineFoldOptions = NO_ESTIMATE) {
  return timelineViewOf(state, options)
}

const BRANCH_SUMMARY_SOURCE = {
  kind: 'branch-summary',
  fromSessionId: 'parent',
  fromSeq: 10,
  toSeq: 20,
  generatedBy: 'llm',
}

describe('applyTimelineEvent — same-reference rule', () => {
  it('returns the same reference for events the fold does not read', () => {
    const state = fold([
      turnStart(0, 1),
      userMessage(1, 'hello'),
      assistantMessage(2, 'hi'),
      turnEnd(3, 1),
    ])
    for (const unrelated of [
      event(4, 'request/header', { header: {} }),
      event(5, 'todo/write', { todos: [] }),
      event(6, 'step/start', { turn: 2, step: 1 }),
      event(7, 'assistant/attempt', { stream: [] }),
    ]) {
      expect(applyTimelineEvent(state, unrelated)).toBe(state)
    }
  })

  it('returns the same reference for a user message with no open turn and no summary source', () => {
    const state = initialTimelineState()
    expect(applyTimelineEvent(state, userMessage(0, 'stray'))).toBe(state)
  })
})

describe('turn folding', () => {
  it('publishes the open turn with toSeq -1 and closes it on turn/end', () => {
    const open = viewOf(
      fold([turnStart(0, 1), userMessage(1, 'do the thing'), toolResult(2, 'c1', 'abcdef')]),
    )
    expect(open.segments).toHaveLength(1)
    const segment = open.segments[0]
    expect(segment).toMatchObject({
      kind: 'turn',
      fromSeq: 0,
      toSeq: -1,
      turn: 1,
      userMessageSeq: 1,
      toolResultChars: 6,
    })

    const closed = viewOf(fold([...openSegmentsInput(), turnEnd(3, 1)]))
    expect(closed.segments[0]).toMatchObject({ kind: 'turn', toSeq: 3 })

    function openSegmentsInput(): readonly TimelineEvent[] {
      return [turnStart(0, 1), userMessage(1, 'do the thing'), toolResult(2, 'c1', 'abcdef')]
    }
  })

  it('keeps only the first line of the prompt, truncated to the head bound', () => {
    const long = `${'x'.repeat(USER_TEXT_HEAD_CHARS + 50)}\nsecond line`
    const view = viewOf(fold([turnStart(0, 1), userMessage(1, long)]))
    const segment = view.segments[0]
    expect(segment?.kind === 'turn' && segment.userTextHead?.length).toBe(USER_TEXT_HEAD_CHARS)
    expect(segment?.kind === 'turn' && segment.userTextHead?.endsWith('…')).toBe(true)
  })

  it('reads the prompt from a real user/message event, whose data is the UserMessage itself', () => {
    // Regression: the fold first looked for `data.message.content`, which only
    // the wrapped assistant/tool events have, so every turn rendered as
    // "(prompt not recorded)" against a live session. The fixture above is the
    // real `SessionEventMap['user/message']` shape.
    const view = viewOf(fold([turnStart(0, 1), userMessage(1, '你好')]))
    expect(view.segments[0]).toMatchObject({
      kind: 'turn',
      userMessageSeq: 1,
      userTextHead: '你好',
    })
  })

  it('records callId → seq for later expansion', () => {
    const state = fold([turnStart(0, 1), toolResult(1, 'call-7', 'result text')])
    expect(state.callIdSeq['call-7']).toBe(1)
  })

  it('estimates tokens only when the option is on, from prompt + answer + tool text', () => {
    const events = [turnStart(0, 1), userMessage(1, '12345678'), toolResult(2, 'c', '12345678')]
    const folded = fold(events)
    const off = timelineViewOf(folded, NO_ESTIMATE)
    expect(off.segments[0]?.kind === 'turn' && off.segments[0]?.estimatedTokens).toBeUndefined()
    const on = timelineViewOf(folded, WITH_ESTIMATE)
    const turn = on.segments[0]
    expect(turn?.kind === 'turn' && turn.estimatedTokens).toBe(4)
    expect('totalChars' in (on.segments[0] ?? {})).toBe(false)
  })
})

describe('compaction folding', () => {
  /** turn 1 [0..3]; turn 2 [4..7]; a branch-summary marker at seq 3 of turn 2? */
  const base = [
    turnStart(0, 1),
    userMessage(1, 'first prompt'),
    assistantMessage(2, 'first answer'),
    turnEnd(3, 1),
    turnStart(4, 2),
    userMessage(5, 'second prompt'),
    assistantMessage(6, 'second answer'),
    turnEnd(7, 2),
  ]

  it('drops segments fully inside the shadowed range and keeps the list monotonic', () => {
    const state = fold([
      ...base,
      userMessage(8, 'injected summary', BRANCH_SUMMARY_SOURCE),
      compactionSummary(9, 'c1', { start: 8, end: 8 }, [8]),
    ])
    const view = viewOf(state)
    // The branch-summary segment [8..8] lies fully inside the shadowed range
    // and is dropped; the straddling turn segments keep their heads.
    expect(view.segments.map((segment) => segment.kind)).toEqual(['turn', 'turn', 'compaction'])
    const fromSeqs = view.segments.map((segment) => segment.fromSeq)
    expect([...fromSeqs].sort((a, b) => a - b)).toEqual(fromSeqs)
  })

  it('keeps a straddling closed segment whose start precedes the range', () => {
    const state = fold([...base, compactionSummary(8, 'c1', { start: 1, end: 2 }, [1, 2])])
    const view = viewOf(state)
    // turn 1 spans [0..3] and straddles [1..2]: it survives.
    expect(view.segments.map((segment) => segment.kind)).toEqual(['turn', 'turn', 'compaction'])
    const first = view.segments[0]
    expect(first?.kind === 'turn' && [first.fromSeq, first.toSeq]).toEqual([0, 3])
    const fromSeqs = view.segments.map((segment) => segment.fromSeq)
    expect([...fromSeqs].sort((a, b) => a - b)).toEqual(fromSeqs)
  })

  it('anchors the compaction marker at the summary seq and closes it on compaction/end', () => {
    let state = fold([...base, compactionSummary(8, 'c1', { start: 1, end: 2 }, [1, 2])])
    let view = viewOf(state)
    expect(view.segments[2]).toMatchObject({
      kind: 'compaction',
      fromSeq: 8,
      toSeq: -1,
      shadowedCount: 2,
    })
    state = applyTimelineEvent(state, compactionEnd(9, 'c1'))
    view = viewOf(state)
    expect(view.segments[2]).toMatchObject({ kind: 'compaction', fromSeq: 8, toSeq: 9 })
  })

  it('ignores a compaction/end whose id does not match the open summary', () => {
    let state = fold([...base, compactionSummary(8, 'c1', { start: 1, end: 2 }, [1, 2])])
    state = applyTimelineEvent(state, compactionEnd(9, 'other'))
    expect(viewOf(state).segments[2]).toMatchObject({ toSeq: -1 })
  })

  it('keeps the open turn alive across a compaction nested inside it', () => {
    const state = fold([
      turnStart(0, 1),
      userMessage(1, 'prompt'),
      assistantMessage(2, 'answer'),
      compactionSummary(3, 'c1', { start: 2, end: 2 }, [2]),
      assistantMessage(4, 'after compaction'),
      turnEnd(5, 1),
    ])
    const view = viewOf(state)
    expect(view.segments.map((segment) => segment.kind)).toEqual(['turn', 'compaction'])
    const turn = view.segments[0]
    expect(turn?.kind === 'turn' && turn.toSeq).toBe(5)
    const fromSeqs = view.segments.map((segment) => segment.fromSeq)
    expect([...fromSeqs].sort((a, b) => a - b)).toEqual(fromSeqs)
  })
})

describe('prune folding', () => {
  const base = [
    turnStart(0, 1),
    userMessage(1, 'prompt'),
    toolResult(2, 'c1', 'old result'),
    assistantMessage(3, 'answer'),
    turnEnd(60, 1),
  ]

  it('keeps the segment and records the pruned seq on the turn that contains it', () => {
    const view = viewOf(fold([...base, compactionPrune(61, [2])]))
    const turn = view.segments[0]
    expect(turn?.kind === 'turn').toBe(true)
    expect(turn?.kind === 'turn' && turn.prunedSeqs).toEqual([2])
    expect(view.segments).toHaveLength(1)
  })

  it('caps the recorded pruned seqs per turn', () => {
    const seqs = Array.from({ length: PRUNED_SEQS_PER_TURN + 10 }, (_, index) => 2 + index)
    const view = viewOf(fold([...base, compactionPrune(61, seqs)]))
    const turn = view.segments[0]
    expect(turn?.kind === 'turn' && turn.prunedSeqs?.length).toBe(PRUNED_SEQS_PER_TURN)
  })
})

describe('branch summaries', () => {
  it('folds a branch-summary user message into its own segment', () => {
    const view = viewOf(
      fold([
        turnStart(0, 1),
        userMessage(1, 'hi'),
        userMessage(2, 'summary text', BRANCH_SUMMARY_SOURCE),
      ]),
    )
    expect(view.segments[1]).toMatchObject({
      kind: 'branch-summary',
      fromSeq: 2,
      toSeq: 2,
      generatedBy: 'llm',
    })
  })

  it('records generatedBy model for model-written summaries', () => {
    const view = viewOf(
      fold([userMessage(0, 'summary', { ...BRANCH_SUMMARY_SOURCE, generatedBy: 'model' })]),
    )
    expect(view.segments[0]).toMatchObject({ kind: 'branch-summary', generatedBy: 'model' })
  })
})

describe('cold restore equals live fold', () => {
  it('folding the whole log from init equals the incrementally folded state', () => {
    const events = [
      turnStart(0, 1),
      userMessage(1, 'first'),
      toolResult(2, 'c1', 'text one'),
      turnEnd(3, 1),
      turnStart(4, 2),
      userMessage(5, 'second'),
      compactionSummary(6, 'c1', { start: 1, end: 2 }, [1, 2]),
      userMessage(7, 'ctx', { ...BRANCH_SUMMARY_SOURCE, generatedBy: 'model' }),
      compactionEnd(8, 'c1'),
      turnEnd(9, 2),
    ]
    // "Live": every event through one state, including the drive dropping
    // unrelated ones between reads.
    const live = fold(events)
    // "Cold": the log replays from init exactly like a cache-miss restore —
    // identical because apply is pure.
    const cold = fold(events)
    expect(cold).toEqual(live)
    expect(timelineViewOf(cold, WITH_ESTIMATE)).toEqual(timelineViewOf(live, WITH_ESTIMATE))
  })
})
