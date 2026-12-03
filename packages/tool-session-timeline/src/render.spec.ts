import { describe, expect, it } from 'vitest'

import {
  callIdOf,
  eventText,
  formatChars,
  renderExpandedEvent,
  renderTimeline,
  type SiblingLine,
  type TimelineRenderInput,
} from './render.ts'
import type {
  SessionTimelineCompactionSegment,
  SessionTimelineTurnSegment,
} from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTreeLabel } from '@modenicheng/dsh-session-tree/types'

function turn(
  fromSeq: number,
  turn: number,
  extra: Partial<SessionTimelineTurnSegment> = {},
): SessionTimelineTurnSegment {
  return {
    kind: 'turn',
    fromSeq,
    toSeq: fromSeq + 3,
    turn,
    toolResultChars: 12300,
    ...extra,
  }
}

const compaction: SessionTimelineCompactionSegment = {
  kind: 'compaction',
  fromSeq: 380,
  toSeq: 384,
  shadowedCount: 24,
}

const label: SessionTreeLabel = { sessionId: 's', seq: 295, name: 'auth-done', createdAt: 1 }

const sibling: SiblingLine = { sessionId: 'child-1', atSeq: 19, title: 'Fix the login bug' }

const input: TimelineRenderInput = {
  sessionId: 'caller-1',
  view: {
    headSeq: 412,
    segments: [
      turn(0, 1, { userTextHead: 'fix the login bug', userMessageSeq: 1 }),
      compaction,
      turn(400, 5, { toSeq: -1 }),
    ],
  },
  labels: [label],
  siblings: [sibling],
  options: { maxSegments: 80, showToolNames: true, verbose: false },
}

describe('renderTimeline', () => {
  it('renders turn lines with prompt head and char volume', () => {
    const text = renderTimeline(input)
    expect(text).toContain('timeline of caller-1 — head seq 412, 3 segment(s)')
    expect(text).toContain(
      '#turn 1 [user→assistant] ~12.3k chars of tool results · prompt: "fix the login bug"',
    )
    expect(text).toContain('#turn 5')
    expect(text).toContain('▣ compaction @seq 380 (shadowed 24 nodes)')
    expect(text).toContain('● label: auth-done @seq 295')
    expect(text).toContain('⇄ sibling: Fix the login bug cut @seq 19')
  })

  it('renders token estimates and expand pointers when present', () => {
    const text = renderTimeline({
      ...input,
      view: {
        headSeq: 9,
        segments: [turn(0, 1, { estimatedTokens: 3100, prunedSeqs: [412] })],
      },
      labels: [],
      siblings: [],
    })
    expect(text).toContain('≈3100 tok')
    expect(text).toContain('▸ pruned: seq 412 (use expandSeq=412)')
  })

  it('collapses the oldest segments beyond maxSegments', () => {
    const text = renderTimeline({
      ...input,
      view: { headSeq: 99, segments: [turn(0, 1), turn(10, 2), turn(20, 3)] },
      labels: [],
      siblings: [],
      options: { ...input.options, maxSegments: 2 },
    })
    expect(text).toContain('oldest 1 segment(s) omitted')
    expect(text).toContain('#turn 3')
    expect(text).not.toContain('#turn 1')
  })

  it('says when nothing is rendered yet', () => {
    const text = renderTimeline({
      ...input,
      view: { headSeq: -1, segments: [] },
      labels: [],
      siblings: [],
    })
    expect(text).toContain('no segments yet')
  })

  it('falls back to the session id when a sibling has no readable title', () => {
    const text = renderTimeline({ ...input, siblings: [{ sessionId: 'child-9', atSeq: 3 }] })
    expect(text).toContain('⇄ sibling: child-9 cut @seq 3')
  })
})

describe('renderExpandedEvent', () => {
  const original = {
    seq: 412,
    type: 'tool/result',
    data: {
      message: {
        toolCallId: 'call-7',
        content: [{ type: 'text', text: 'the ORIGINAL, untruncated file body' }],
      },
    },
  }

  it('renders the full original text under a header', () => {
    const text = renderExpandedEvent(original, 'read_file')
    expect(text).toContain('original event seq 412 — tool/result (read_file)')
    expect(text).toContain('the ORIGINAL, untruncated file body')
  })

  it('replaces-shadowed seqs expand to the original, not the replacement', () => {
    // The readEvent path serves the logged original even after a surface
    // replace; the renderer prints whatever the log returned verbatim.
    const replacement = {
      seq: 412,
      type: 'tool/result',
      data: { message: { toolCallId: 'call-7', content: [{ type: 'text', text: '[pruned]' }] } },
    }
    expect(renderExpandedEvent(replacement)).toContain('[pruned]')
    expect(renderExpandedEvent(original)).not.toContain('[pruned]')
  })

  it('says when the event has no text content', () => {
    expect(renderExpandedEvent({ seq: 1, type: 'turn/start', data: { turn: 1 } })).toContain(
      'no text content',
    )
  })
})

describe('callIdOf / eventText / formatChars', () => {
  it('reads the callId from tool calls and tool results', () => {
    expect(callIdOf({ seq: 1, type: 'tool/call', data: { callId: 'call-9' } })).toBe('call-9')
    expect(
      callIdOf({ seq: 2, type: 'tool/result', data: { message: { toolCallId: 'call-9' } } }),
    ).toBe('call-9')
    expect(callIdOf({ seq: 3, type: 'user/message', data: {} })).toBeUndefined()
  })

  it('joins text blocks and ignores the rest, reading each event at its own depth', () => {
    // A wrapped assistant/tool event carries its message under `message`;
    // a user/message event's data is the UserMessage itself.
    expect(
      eventText('tool/result', {
        message: {
          content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }],
        },
      }),
    ).toBe('a\nb')
    expect(
      eventText('user/message', { role: 'user', content: [{ type: 'text', text: '你好' }] }),
    ).toBe('你好')
    expect(eventText('user/message', { message: { content: [{ type: 'text', text: 'x' }] } })).toBe(
      '',
    )
    expect(eventText('assistant/message', { turn: 1 })).toBe('')
  })

  it('formats chars like the spec examples', () => {
    expect(formatChars(942)).toBe('942')
    expect(formatChars(12300)).toBe('12.3k')
    expect(formatChars(2_400_000)).toBe('2.4m')
  })
})
