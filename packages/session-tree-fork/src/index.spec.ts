import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'

import { createTestContext } from '../../../test/context.ts'
import { SessionTreeService, type EventLike } from '@modenicheng/dsh-session-tree'
import { SessionTreeForkService, type Config, type ForkSeams } from './index.ts'

const events: EventLike[] = [
  { seq: 0, type: 'turn/start', data: { turn: 1 } },
  { seq: 1, type: 'user/message' },
  { seq: 2, type: 'assistant/message' },
  { seq: 3, type: 'turn/end' },
]

const config: Config = {
  tailPolicy: 'ask',
  summarizer: { mode: 'session' },
  defaultReason: 'user-fork',
}

function service(
  overrides: Partial<ForkSeams> = {},
  patch: Partial<Config> = {},
): {
  fork: SessionTreeForkService
  events: readonly { type: string; args: readonly unknown[] }[]
  created: unknown[]
  tree: SessionTreeService
} {
  const created: unknown[] = []
  const { ctx, events: emitted } = createTestContext({ record: true })
  const seams: ForkSeams = {
    readEvents: async () => events,
    sessionRoute: async () => ({ provider: 'p', model: 'm' }),
    buildSeed: () => [{ seq: 0, type: 'inherited' }],
    createChild: async (options) => {
      created.push(options)
      const child = { sessionId: 'child-1' }
      await options.setup?.(child)
      return child
    },
    injectSummary: () => 9,
    candidates: async () => [{ provider: 'p', model: 'm' }],
    ...overrides,
  }
  const tree = new SessionTreeService(ctx as Context, { lineageCarrier: 'header' })
  return {
    fork: new SessionTreeForkService(ctx as Context, { ...config, ...patch }, seams, tree),
    events: emitted,
    created,
    tree,
  }
}

describe('SessionTreeForkService', () => {
  it('records the lineage and announces the branch', async () => {
    const { fork, events: emitted, tree } = service()
    const result = await fork.fork({ sessionId: 'parent' })
    expect(result.childSessionId).toBe('child-1')
    expect(tree.edgeOf('child-1')?.parentSessionId).toBe('parent')
    expect(emitted.some((event) => event.type === 'session-tree/forked')).toBe(true)
  })

  it('defaults to discarding when nobody answered the ask', async () => {
    const { fork, created } = service()
    const result = await fork.fork({ sessionId: 'parent' })
    expect(result.tail).toBe('discard')
    expect(created).toHaveLength(1)
  })

  it('uses the pinned policy and the configured summarizer', async () => {
    const seen: unknown[] = []
    const { fork } = service(
      {
        summarize: async (request) => {
          seen.push(request.selection)
          return { text: 'summary', summarizer: { mode: 'session' } }
        },
      },
      { tailPolicy: 'summarize', summarizer: { mode: 'fixed', provider: 'p', model: 'm' } },
    )
    const result = await fork.fork({
      sessionId: 'parent',
      boundary: { kind: 'continue-at', seq: 1 },
    })
    expect(result.tail).toBe('summarize')
    expect(result.summary).toMatchObject({ status: 'injected', seq: 9 })
    expect(seen[0]).toEqual({ mode: 'fixed', provider: 'p', model: 'm' })
  })

  it('reports the dialog defaults', async () => {
    const { fork } = service({}, { tailPolicy: 'discard' })
    expect(await fork.defaults({ sessionId: 'parent' })).toEqual({
      tailPolicy: 'discard',
      summarizer: { mode: 'session' },
      candidates: [{ provider: 'p', model: 'm' }],
    })
  })
})
