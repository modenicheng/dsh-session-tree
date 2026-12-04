import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { collectBatches, commitPrune, readOriginal } from './prune.ts'

function setup() {
  const session = Session.create(SessionId('prune-test'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const callId = ToolCallId('read-result')
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'read', arguments: '{}' })
  const original = 'full tool output '.repeat(100)
  const message = createToolResultMessage({
    callId,
    content: [{ type: 'text', text: original }],
    isError: false,
  })
  const event = session.append(
    'tool/result',
    { turn: 1, step: 1, message },
    { surfaceOp: 'append' },
  )
  return { session, event, original, callId }
}

describe('tool result pruning', () => {
  it('waits for a closed step, preserves tool identity, and can recover the original after replay', () => {
    const { session, event, original, callId } = setup()
    expect(collectBatches(session, 'turn', new Set())).toEqual([])
    session.append('step/end', { turn: 1, step: 1 })
    const batch = collectBatches(session, 'turn', new Set())[0]!
    expect(
      commitPrune(
        session,
        batch,
        'Read the file.',
        (message) => JSON.stringify(message.content).length,
      ),
    ).toBe(true)
    const replay = Session.create(session.id, session.snapshotEvents())
    expect(replay.deriveMessages()[0]).toMatchObject({
      role: 'tool',
      toolCallId: callId,
      id: event.data.message.id,
    })
    expect(JSON.stringify(replay.deriveMessages())).not.toContain(original)
    expect(readOriginal(replay, `t${event.seq}`)).toBe(original)
    expect(collectBatches(replay, 'turn', new Set())).toEqual([])
  })

  it('keeps the original when a summary would increase context', () => {
    const { session, original } = setup()
    session.append('step/end', { turn: 1, step: 1 })
    const batch = collectBatches(session, 'agent-message', new Set())[0]!
    const revision = session.seq
    expect(
      commitPrune(
        session,
        batch,
        original.repeat(2),
        (message) => JSON.stringify(message.content).length,
      ),
    ).toBe(false)
    expect(session.seq).toBe(revision)
  })
})
