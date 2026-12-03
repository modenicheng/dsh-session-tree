import { describe, expect, it } from 'vitest'

import {
  back,
  chooseSummarizer,
  chooseTail,
  openDialog,
  toForkRequest,
  type DialogDefaults,
} from './dialog.ts'

const origin = { sessionId: 's1', messageSeq: 12, boundary: 'redo-turn' as const }
const ask: DialogDefaults = {
  tailPolicy: 'ask',
  summarizer: { mode: 'session' },
  candidates: [{ provider: 'bifrost', model: 'deepseek-flash', contextWindow: 1_000_000 }],
}

describe('openDialog', () => {
  it('starts on the tail step when the conversation asks', () => {
    const state = openDialog(origin, ask)
    expect(state.step).toBe('tail')
    expect(state.tailPolicy).toBe('discard')
  })

  it('skips the tail question when a policy is pinned', () => {
    const state = openDialog(origin, { ...ask, tailPolicy: 'summarize' })
    expect(state.tailPolicy).toBe('summarize')
    expect(state.step).toBe('model')
    expect(back(state)?.step).toBe('tail')
  })

  it('skips the tail question and answers with discard when pinned to discard', () => {
    const state = openDialog(origin, { ...ask, tailPolicy: 'discard' })
    expect(state.tailPolicy).toBe('discard')
    expect(state.step).toBe('ready')
    expect(state.modelStep).toBe(false)
  })
})

describe('chooseTail', () => {
  it('discard goes straight to confirmation', () => {
    const state = chooseTail(openDialog(origin, ask), 'discard')
    expect(state.step).toBe('ready')
    expect(back(state)).toBeUndefined()
  })

  it('summarize asks for the model', () => {
    const state = chooseTail(openDialog(origin, ask), 'summarize')
    expect(state.step).toBe('model')
    expect(back(state)?.step).toBe('tail')
  })
})

describe('chooseSummarizer', () => {
  it('accepts the session route and a listed fixed model, rejects an unlisted one', () => {
    const start = chooseTail(openDialog(origin, ask), 'summarize')
    expect(chooseSummarizer(start, { mode: 'session' }).summarizer).toEqual({ mode: 'session' })
    expect(
      chooseSummarizer(start, { mode: 'fixed', provider: 'bifrost', model: 'deepseek-flash' })
        .summarizer,
    ).toEqual({
      mode: 'fixed',
      provider: 'bifrost',
      model: 'deepseek-flash',
    })
    expect(
      chooseSummarizer(start, { mode: 'fixed', provider: 'x', model: 'y' } as never).summarizer,
    ).toEqual({ mode: 'session' })
  })
})

describe('toForkRequest', () => {
  it('carries the boundary and the tail, and the model only when summarizing', () => {
    const discard = chooseTail(openDialog(origin, ask), 'discard')
    expect(toForkRequest(discard)).toEqual({
      sessionId: 's1',
      boundary: { kind: 'redo-turn', seq: 12 },
      tail: 'discard',
    })
    const summarize = chooseSummarizer(chooseTail(openDialog(origin, ask), 'summarize'), {
      mode: 'fixed',
      provider: 'bifrost',
      model: 'deepseek-flash',
    })
    expect(toForkRequest(summarize).summarizer).toEqual({
      mode: 'fixed',
      provider: 'bifrost',
      model: 'deepseek-flash',
    })
  })
})
