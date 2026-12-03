import { describe, expect, it } from 'vitest'

import {
  abandonedEvents,
  beforeSeq,
  inheritedEvents,
  resolveBoundary,
  sameEvents,
  turnOf,
  turnStartAt,
  type EventLike,
} from './boundary.ts'

function log(types: readonly string[]): EventLike[] {
  return types.map((type, seq) => ({
    seq,
    type,
    data: { turn: type === 'turn/start' ? Math.floor(seq / 10) : undefined },
  }))
}

const conversation = log([
  'turn/start', // 0
  'user/message', // 1
  'assistant/message', // 2
  'turn/end', // 3
  'turn/start', // 4
  'user/message', // 5
  'tool/call', // 6
  'tool/result', // 7
  'assistant/message', // 8
  'turn/end', // 9
])

describe('turnOf', () => {
  it('reads a numeric turn and ignores the rest', () => {
    expect(turnOf({ seq: 0, type: 'turn/start', data: { turn: 3 } })).toBe(3)
    expect(turnOf({ seq: 1, type: 'turn/start', data: { turn: '3' } })).toBeUndefined()
    expect(turnOf({ seq: 2, type: 'turn/start' })).toBeUndefined()
  })
})

describe('beforeSeq', () => {
  it('never returns a negative position', () => {
    expect(beforeSeq(5)).toBe(4)
    expect(beforeSeq(0)).toBeUndefined()
  })
})

describe('turnStartAt', () => {
  it('finds the turn/start that contains a position', () => {
    expect(turnStartAt(conversation, 8)?.seq).toBe(4)
    expect(turnStartAt(conversation, 5)?.seq).toBe(4)
    expect(turnStartAt(conversation, 2)?.seq).toBe(0)
  })

  it('returns undefined before the first turn', () => {
    expect(turnStartAt(log(['user/message']), 0)).toBeUndefined()
  })
})

describe('resolveBoundary', () => {
  it('cuts immediately before the turn containing the message for redo-turn', () => {
    expect(resolveBoundary(conversation, { kind: 'redo-turn', seq: 8 })).toBe(3)
    expect(resolveBoundary(conversation, { kind: 'redo-turn', seq: 2 })).toBeUndefined()
  })

  it('keeps the message for continue-at and exact', () => {
    expect(resolveBoundary(conversation, { kind: 'continue-at', seq: 5 })).toBe(5)
    expect(resolveBoundary(conversation, { kind: 'exact', seq: 9 })).toBe(9)
  })

  it('rejects positions that are not non-negative integers', () => {
    expect(() => resolveBoundary(conversation, { kind: 'exact', seq: -1 })).toThrow(/non-negative/)
    expect(() => resolveBoundary(conversation, { kind: 'exact', seq: 1.5 })).toThrow(/non-negative/)
  })
})

describe('inheritedEvents and abandonedEvents', () => {
  it('partitions the log around an inclusive cut', () => {
    const inherited = inheritedEvents(conversation, 3)
    const abandoned = abandonedEvents(conversation, 3)
    expect(inherited.map((event) => event.seq)).toEqual([0, 1, 2, 3])
    expect(abandoned.map((event) => event.seq)).toEqual([4, 5, 6, 7, 8, 9])
    expect(inherited.length + abandoned.length).toBe(conversation.length)
  })

  it('returns everything for a cut at the last event and nothing for one before it', () => {
    expect(abandonedEvents(conversation, 9)).toEqual([])
    expect(inheritedEvents(conversation, 9)).toHaveLength(conversation.length)
  })

  it('refuses a cut that names no event instead of silently clipping', () => {
    expect(() => inheritedEvents(conversation, 42)).toThrow(/no event with seq 42/)
  })
})

describe('sameEvents', () => {
  it('compares positions and types', () => {
    expect(sameEvents(conversation, conversation)).toBe(true)
    expect(sameEvents(conversation, conversation.slice(0, 3))).toBe(false)
    expect(sameEvents(conversation, [{ seq: 0, type: 'turn/end' }])).toBe(false)
  })
})
