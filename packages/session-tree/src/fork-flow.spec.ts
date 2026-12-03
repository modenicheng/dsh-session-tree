import { describe, expect, it } from 'vitest'

import { createTestContext } from '../../../test/context.ts'
import type { EventLike } from './boundary.ts'
import type { Context } from '@deepseek-ai/cordis'
import { forkSession, planFork, prepareSummary, type ForkDependencies } from './fork-flow.ts'
import { SessionTreeService } from './index.ts'
import type { ForkRequest, SummarizerSelection } from './types.ts'

const events: EventLike[] = [
  { seq: 0, type: 'turn/start', data: { turn: 1 } },
  { seq: 1, type: 'user/message' },
  { seq: 2, type: 'assistant/message' },
  { seq: 3, type: 'turn/end' },
  { seq: 4, type: 'turn/start', data: { turn: 2 } },
  { seq: 5, type: 'user/message' },
  { seq: 6, type: 'assistant/message' },
  { seq: 7, type: 'turn/end' },
]

interface Harness {
  ctx: Context
  tree: SessionTreeService
  calls: string[]
}

function harness(overrides: Partial<ForkDependencies> = {}): Harness {
  const { ctx } = createTestContext()
  const tree = new SessionTreeService(ctx as Context, { lineageCarrier: 'header' })
  const calls: string[] = []
  const deps: ForkDependencies = {
    lineageCarrier: 'header',
    async readEvents() {
      calls.push('readEvents')
      return events
    },
    buildSeed(_sessionId, _events, atSeq) {
      calls.push(`buildSeed:${atSeq}`)
      return [{ seq: 0, type: 'inherited' }]
    },
    async createChild(options) {
      calls.push(`createChild:${options.parentSessionId}:${options.atSeq}`)
      const child = { sessionId: 'child-1' }
      await options.setup?.(child)
      return child
    },
    injectSummary() {
      calls.push('injectSummary')
      return 42
    },
    ...overrides,
  }
  void deps
  return { ctx: ctx as Context, tree, calls }
}

function makeDeps(h: Harness, overrides: Partial<ForkDependencies> = {}): ForkDependencies {
  return {
    lineageCarrier: 'header',
    async readEvents() {
      h.calls.push('readEvents')
      return events
    },
    buildSeed(_sessionId, _events, atSeq) {
      h.calls.push(`buildSeed:${atSeq}`)
      return [{ seq: 0, type: 'inherited' }]
    },
    async createChild(options) {
      h.calls.push(`createChild:${options.atSeq}`)
      const child = { sessionId: 'child-1' }
      await options.setup?.(child)
      return child
    },
    injectSummary() {
      h.calls.push('injectSummary')
      return 42
    },
    ...overrides,
  }
}

const base: ForkRequest = { sessionId: 'parent', tail: 'discard' }

describe('planFork', () => {
  it('defaults to the last event and reports the abandoned tail', async () => {
    const h = harness()
    const resolved = await planFork(h.ctx, makeDeps(h), base)
    expect(resolved.atSeq).toBe(7)
    expect(resolved.abandoned).toEqual([])
  })

  it('refuses an empty session instead of creating an empty branch', async () => {
    const h = harness()
    await expect(planFork(h.ctx, { readEvents: async () => [] }, base)).rejects.toMatchObject({
      code: 'session/boundary-unavailable',
    })
  })

  it('refuses a turn/start with no earlier turn for redo-turn', async () => {
    const h = harness()
    await expect(
      planFork(h.ctx, makeDeps(h), { ...base, boundary: { kind: 'redo-turn', seq: 2 } }),
    ).rejects.toMatchObject({ code: 'session/boundary-unavailable' })
  })

  it('lets a before-fork listener veto the branch', async () => {
    const h = harness()
    h.ctx.on('session-tree/before-fork', () => {
      throw new Error('not now')
    })
    await expect(planFork(h.ctx, makeDeps(h), base)).rejects.toThrow(/not now/)
  })
})

describe('prepareSummary', () => {
  const resolved = {
    events,
    atSeq: 3,
    abandoned: events.filter((event) => event.seq > 3),
  }

  it('skips discard without calling the summarizer', async () => {
    let called = false
    const plan = await prepareSummary(
      {
        summarize: async () => {
          called = true
          return undefined
        },
      },
      base,
      resolved,
    )
    expect(plan).toEqual({ status: 'skipped' })
    expect(called).toBe(false)
  })

  it('reports an empty tail without calling the summarizer', async () => {
    let called = false
    const plan = await prepareSummary(
      {
        summarize: async () => {
          called = true
          return undefined
        },
      },
      { sessionId: 'parent', tail: 'summarize' },
      { events, atSeq: 7, abandoned: [] },
    )
    expect(plan).toEqual({ status: 'empty' })
    expect(called).toBe(false)
  })

  it('reports an absent summarizer as unavailable', async () => {
    const plan = await prepareSummary({}, { sessionId: 'parent', tail: 'summarize' }, resolved)
    expect(plan).toEqual({ status: 'unavailable' })
  })

  it('turns a throwing summarizer into a failed plan', async () => {
    const plan = await prepareSummary(
      {
        summarize: async () => {
          throw new Error('quota exhausted')
        },
      },
      { sessionId: 'parent', tail: 'summarize' },
      resolved,
    )
    expect(plan).toEqual({ status: 'failed', message: 'quota exhausted' })
  })

  it('treats empty text as a failure and a fixed request served by session as fallback', async () => {
    const empty = await prepareSummary(
      { summarize: async () => ({ text: '   ', summarizer: { mode: 'session' } }) },
      { sessionId: 'parent', tail: 'summarize' },
      resolved,
    )
    expect(empty.status).toBe('failed')

    const fallback = await prepareSummary(
      { summarize: async () => ({ text: 'summary', summarizer: { mode: 'session' } }) },
      {
        sessionId: 'parent',
        tail: 'summarize',
        summarizer: { mode: 'fixed', provider: 'p', model: 'm' } satisfies SummarizerSelection,
      },
      resolved,
    )
    expect(fallback).toMatchObject({ status: 'ready', fallback: true })
  })
})

describe('forkSession', () => {
  it('runs the steps in one fixed order for a discard branch', async () => {
    const h = harness()
    const result = await forkSession(h.ctx, makeDeps(h), base)
    expect(h.calls).toEqual(['readEvents', 'buildSeed:7', 'createChild:7'])
    expect(result).toMatchObject({ childSessionId: 'child-1', atSeq: 7, tail: 'discard' })
    expect(result.summary).toEqual({ status: 'empty' })
  })

  it('injects the summary inside the child setup and reports its position', async () => {
    const h = harness()
    const result = await forkSession(
      h.ctx,
      makeDeps(h, {
        summarize: async () => ({
          text: 'what happened after the cut',
          summarizer: { mode: 'session' },
        }),
      }),
      { ...base, tail: 'summarize', boundary: { kind: 'continue-at', seq: 3 } },
    )
    expect(h.calls).toEqual(['readEvents', 'buildSeed:3', 'createChild:3', 'injectSummary'])
    expect(result.summary).toEqual({
      status: 'injected',
      seq: 42,
      chars: 'what happened after the cut'.length,
    })
    expect(result.summarizer).toEqual({ mode: 'session' })
  })

  it('still creates the branch when the summarizer fails', async () => {
    const h = harness()
    const result = await forkSession(
      h.ctx,
      makeDeps(h, {
        summarize: async () => {
          throw new Error('provider down')
        },
      }),
      { ...base, tail: 'summarize', boundary: { kind: 'continue-at', seq: 3 } },
    )
    expect(result.childSessionId).toBe('child-1')
    expect(result.summary).toEqual({ status: 'failed', message: 'provider down' })
  })

  it('reports a failing child creation as a create failure', async () => {
    const h = harness()
    await expect(
      forkSession(
        h.ctx,
        makeDeps(h, { createChild: async () => Promise.reject(new Error('disk full')) }),
        base,
      ),
    ).rejects.toMatchObject({ code: 'session/create-failed' })
  })
})
