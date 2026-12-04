import { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { applyHandoff, handoffRange } from './handoff.ts'

const prompt = (text: string) =>
  createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

describe('context handoff', () => {
  it('changes the same session surface and preserves the original log through replay', () => {
    const session = Session.create(SessionId('handoff-test'))
    session.append('turn/start', { turn: 1 })
    const prefix = session.append('user/message', prompt('checkpoint'), { surfaceOp: 'append' })
    const old = session.append('user/message', prompt('original '.repeat(100)), {
      surfaceOp: 'append',
    })
    const range = handoffRange(session, prefix.seq)
    applyHandoff(
      session,
      range,
      { summary: 'Continue with validation.', turn: 1, provider: 'fake', model: 'fake' },
      [{ seq: old.seq, tokens: 200, heuristicTokens: 200 }],
      () => 30,
    )
    const replay = Session.create(session.id, session.snapshotEvents())
    expect(replay.id).toBe(session.id)
    expect(replay.eventAt(SessionSeq(old.seq))).toEqual(old)
    const messages = JSON.stringify(replay.deriveMessages())
    expect(messages).toContain('checkpoint')
    expect(messages).toContain('Continue with validation.')
    expect(messages).not.toContain('original')
  })
})
