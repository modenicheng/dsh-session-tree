import { describe, expect, it } from 'vitest'

import { childCuts, latestPromptTurn, rewindBlockOf, turnRowsOf } from './rows.ts'
import type { SessionTimelineView } from '@modenicheng/dsh-session-tree-projection/types'

function viewOf(segments: SessionTimelineView['segments'], headSeq = 100): SessionTimelineView {
  return { headSeq, segments }
}

const turn = (fromSeq: number, userMessageSeq: number | undefined, toSeq = fromSeq + 3) => ({
  kind: 'turn' as const,
  fromSeq,
  toSeq,
  turn: 1,
  toolResultChars: 10,
  ...(userMessageSeq === undefined ? {} : { userMessageSeq }),
})

const compaction = { kind: 'compaction' as const, fromSeq: 50, toSeq: 52, shadowedCount: 3 }

describe('rewindBlockOf', () => {
  it('disables a segment with no recorded prompt', () => {
    expect(rewindBlockOf(turn(10, undefined), [], false, 100)).toBe('noPrompt')
  })

  it('disables the open turn while the conversation is running', () => {
    expect(rewindBlockOf(turn(10, 11, -1), [], true, 100)).toBe('running')
    expect(rewindBlockOf(turn(10, 11, -1), [], false, 100)).toBe(false)
    expect(rewindBlockOf(turn(10, 11, 20), [], true, 100)).toBe(false)
  })

  it('disables when a child is already cut at or inside the turn', () => {
    expect(rewindBlockOf(turn(10, 11, 20), [9], false, 100)).toBe('branched')
    expect(rewindBlockOf(turn(10, 11, 20), [15], false, 100)).toBe('branched')
    expect(rewindBlockOf(turn(10, 11, 20), [20], false, 100)).toBe('branched')
    expect(rewindBlockOf(turn(10, 11, 20), [8], false, 100)).toBe(false)
    expect(rewindBlockOf(turn(10, 11, 20), [21], false, 100)).toBe(false)
  })

  it('keeps the last turn rewirable when nothing blocks it', () => {
    expect(rewindBlockOf(turn(10, 11, -1), [], false, 100)).toBe(false)
  })
})

describe('turnRowsOf', () => {
  it('skips non-turn segments and carries the block reason', () => {
    const rows = turnRowsOf(viewOf([turn(0, 1), compaction, turn(50, 51, -1)]), [3], false)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.block).toBe('branched')
    expect(rows[1]?.block).toBe(false)
  })
})

describe('childCuts', () => {
  it("collects the current session's child cuts, sorted", () => {
    expect(
      childCuts(
        {
          nodes: [
            { parentSessionId: 'me', atSeq: 30 },
            { parentSessionId: 'other', atSeq: 5 },
            { parentSessionId: 'me', atSeq: 10 },
            { parentSessionId: 'me' },
          ],
        },
        'me',
      ),
    ).toEqual([10, 30])
  })
})

describe('latestPromptTurn', () => {
  it('returns the newest turn with a prompt, skipping compactions', () => {
    expect(latestPromptTurn(viewOf([turn(0, 1), compaction, turn(50, 51, -1)]))?.fromSeq).toBe(50)
    expect(latestPromptTurn(viewOf([compaction]))).toBeUndefined()
  })
})
