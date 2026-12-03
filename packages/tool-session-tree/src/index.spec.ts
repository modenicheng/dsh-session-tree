import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import {
  createRateLimiter,
  currentTurnOf,
  latestResultSeq,
  registerTools,
  resolveCompactTarget,
  runCheckpoint,
  runCompact,
  runTree,
  type CallerAgent,
  type ToolDeps,
} from './index.ts'

describe('latestResultSeq (FR-L2 default)', () => {
  it('prefers the latest tool result or assistant message', () => {
    expect(
      latestResultSeq([
        { seq: 0, type: 'turn/start' },
        { seq: 1, type: 'user/message' },
        { seq: 2, type: 'tool/result' },
        { seq: 3, type: 'assistant/message' },
        { seq: 4, type: 'turn/end' },
      ]),
    ).toBe(3)
    expect(
      latestResultSeq([
        { seq: 0, type: 'turn/start' },
        { seq: 1, type: 'user/message' },
        { seq: 2, type: 'tool/result' },
      ]),
    ).toBe(2)
  })

  it('returns undefined before any result exists', () => {
    expect(latestResultSeq([{ seq: 0, type: 'turn/start' }])).toBeUndefined()
    expect(latestResultSeq([])).toBeUndefined()
  })
})

describe('resolveCompactTarget', () => {
  const labels = [
    { sessionId: 's', seq: 41, name: 'auth-done', createdAt: 1 },
    { sessionId: 's', seq: 7, name: 'before-refactor', createdAt: 2 },
  ]

  it('resolves root to the first event', () => {
    expect(resolveCompactTarget(' root ', labels)).toEqual({ ok: true, seq: 0 })
  })

  it('resolves digit seqs', () => {
    expect(resolveCompactTarget('29', labels)).toEqual({ ok: true, seq: 29 })
  })

  it('resolves checkpoint names', () => {
    expect(resolveCompactTarget('auth-done', labels)).toEqual({ ok: true, seq: 41 })
  })

  it('rejects unknown names', () => {
    expect(resolveCompactTarget('nope', labels)).toMatchObject({ ok: false })
  })
})

describe('currentTurnOf', () => {
  it('reads the latest turn/start turn number; 0 before the first', () => {
    expect(currentTurnOf(makeCaller([{ seq: 0, type: 'turn/start', data: { turn: 1 } }]))).toBe(1)
    expect(currentTurnOf(makeCaller([{ seq: 0, type: 'user/message' }]))).toBe(0)
  })
})

describe('createRateLimiter', () => {
  it('denies calls beyond the per-turn budget and resets on a new turn', () => {
    const caller = makeCaller([{ seq: 0, type: 'turn/start', data: { turn: 2 } }])
    const limits = createRateLimiter(2)
    expect(limits.take(caller)).toBeUndefined()
    expect(limits.take(caller)).toBeUndefined()
    expect(limits.take(caller)).toContain('rate limit')
    const nextTurn = makeCaller([
      { seq: 0, type: 'turn/start', data: { turn: 2 } },
      { seq: 5, type: 'turn/start', data: { turn: 3 } },
    ])
    expect(limits.take(nextTurn)).toBeUndefined()
  })
})

describe('runCheckpoint', () => {
  it('defaults to the latest result seq and calls setLabel on the caller session', async () => {
    const setLabelCalls: { sessionId: string; seq: number; name: string | undefined }[] = []
    const deps = makeDeps({
      setLabel: async (sessionId, seq, name) => {
        setLabelCalls.push({ sessionId, seq, name })
      },
    })
    const text = await runCheckpoint(makeCaller(), deps, 'auth-done')
    expect(text).toBe('checkpoint auth-done @ seq 10')
    expect(setLabelCalls).toEqual([{ sessionId: 'caller-1', seq: 10, name: 'auth-done' }])
  })

  it('surfaces label validation failures as error text', async () => {
    const deps = makeDeps({
      setLabel: async () => {
        throw new Error('label rejected (duplicate): "auth-done"')
      },
    })
    const text = await runCheckpoint(makeCaller(), deps, 'auth-done', 4)
    expect(text).toContain('error:')
    expect(text).toContain('duplicate')
  })
})

describe('runCompact', () => {
  it('forks with tail discard at the exact target and injects the model-written summary', async () => {
    const harness = makeHarness()
    const text = await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 3 },
      createRateLimiter(3),
      undefined,
      { target: 'auth-done', summary: 'did the auth work; next: refresh tokens', start: false },
    )
    expect(harness.forks).toEqual([
      {
        sessionId: 'caller-1',
        boundary: { kind: 'exact', seq: 8 },
        tail: 'discard',
        reason: 'agent-compact',
      },
    ])
    expect(harness.appended).toHaveLength(1)
    const appended = harness.appended[0] as
      | readonly [
          type: string,
          message: { source?: { generatedBy?: string }; content?: { text?: string }[] },
        ]
      | undefined
    const record = appended?.[1]
    expect(record?.source).toMatchObject({
      kind: 'branch-summary',
      fromSessionId: 'caller-1',
      fromSeq: 9,
      toSeq: 11,
      generatedBy: 'model',
    })
    const text0 = record?.content?.[0]?.text ?? ''
    expect(text0).toContain('<branch-summary>')
    expect(text).toContain('compacted into child-new')
    expect(text).toContain('not started')
  })

  it('labels the backup checkpoint through the fork request', async () => {
    const harness = makeHarness()
    await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 3 },
      createRateLimiter(3),
      undefined,
      { target: '9', summary: 'summary', start: false, backupCheckpoint: 'before-compact' },
    )
    expect(harness.forks[0]).toMatchObject({
      boundary: { kind: 'exact', seq: 9 },
      label: 'before-compact',
    })
  })

  it('refuses start when the deployment disables it, before any fork', async () => {
    const harness = makeHarness()
    const text = await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 3 },
      createRateLimiter(3),
      undefined,
      { target: 'root', summary: 's', start: true, prompt: 'go' },
    )
    expect(text).toContain('allowStart=false')
    expect(harness.forks).toHaveLength(0)
  })

  it('starts the child with the prompt when allowed', async () => {
    const harness = makeHarness()
    const text = await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: true, rateLimitPerTurn: 3 },
      createRateLimiter(3),
      undefined,
      { target: 'root', summary: 's', start: true, prompt: 'continue with the refresh tokens' },
    )
    expect(harness.followups).toEqual(['continue with the refresh tokens'])
    expect(text).toContain('child started')
  })

  it('spends the per-turn budget, so the next mutation call is denied', async () => {
    const harness = makeHarness()
    const limits = createRateLimiter(1)
    await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 1 },
      limits,
      undefined,
      { target: '9', summary: 's', start: false },
    )
    const second = await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 1 },
      limits,
      undefined,
      { target: '9', summary: 's', start: false },
    )
    expect(second).toContain('rate limit')
    expect(harness.forks).toHaveLength(1)
  })

  it('reports a target at or after the last event', async () => {
    const harness = makeHarness()
    const text = await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 3 },
      createRateLimiter(3),
      undefined,
      { target: '11', summary: 's', start: false },
    )
    expect(text).toContain('no tail to compact')
    expect(harness.forks).toHaveLength(0)
  })

  it('surfaces fork errors as error text', async () => {
    const harness = makeHarness({
      forkError: Object.assign(new Error('cannot create'), { name: 'ForkError' }),
    })
    const text = await runCompact(
      makeCaller(),
      harness.deps,
      { allowStart: false, rateLimitPerTurn: 3 },
      createRateLimiter(3),
      undefined,
      { target: '9', summary: 's', start: false },
    )
    expect(text).toContain('error:')
  })
})

describe('runTree', () => {
  it('renders lineage, children and checkpoints', async () => {
    const deps = makeDeps()
    const text = await runTree(makeCaller(), deps)
    expect(text).toContain('session tree of caller-1')
    expect(text).toContain('root-1')
    expect(text).toContain('child-a [agent-compact] cut @seq 19')
    expect(text).toContain('● auth-done @seq 8')
  })
})

describe('registerTools', () => {
  it('registers the three definitions and unregisters them on teardown', () => {
    const harness = makeHarness()
    expect(harness.registered.map((definition) => definition.name)).toEqual([
      'session_tree',
      'session_checkpoint',
      'session_compact',
    ])
    harness.dispose()
    expect(harness.unregistered).toHaveLength(3)
  })

  it('requires an agent-bound caller at execute time', async () => {
    const harness = makeHarness()
    const tree = harness.registered.find((definition) => definition.name === 'session_tree')
    await expect(async () => tree?.execute({}, { agent: undefined } as never)).rejects.toThrow(
      'agent-bound caller',
    )
  })
})

// --------------------------------------------------------------------- fakes

interface FakeEvent {
  readonly seq: number
  readonly type: string
  readonly data?: unknown
}

/** One caller mid-turn-4: last tool result at seq 10, session.seq 12. */
function makeCaller(
  events: readonly FakeEvent[] = [
    { seq: 0, type: 'turn/start', data: { turn: 4 } },
    { seq: 1, type: 'user/message' },
    { seq: 8, type: 'assistant/message' },
    { seq: 9, type: 'turn/end', data: { turn: 4 } },
    { seq: 10, type: 'tool/result' },
  ],
): CallerAgent {
  return {
    id: 'caller-1',
    session: {
      seq: 12,
      snapshotEvents: () => events,
    },
    followup: () => {},
  }
}

function makeDeps(overrides: Partial<Pick<ToolDeps['sessionTree'], 'setLabel'>> = {}): ToolDeps {
  return {
    sessionTree: {
      lineage: (sessionId) => ['root-1', 'mid-1', sessionId],
      children: () => [
        {
          sessionId: 'child-a',
          parentSessionId: 'caller-1',
          atSeq: 19,
          reason: 'agent-compact',
          createdAt: 2,
          orphan: false,
          sourceRecorded: true,
        },
      ],
      labels: (sessionId) =>
        sessionId === 'caller-1' ? [{ sessionId, seq: 8, name: 'auth-done', createdAt: 1 }] : [],
      setLabel: overrides.setLabel ?? (async () => {}),
    },
    sessionTreeFork: {
      fork: async () => {
        throw new Error('not expected in makeDeps')
      },
    },
    agents: { get: () => undefined },
  }
}

interface HarnessState {
  registered: ToolDefinition[]
  unregistered: string[]
  forks: unknown[]
  appended: unknown[]
  followups: string[]
  labels: { sessionId: string; seq: number; name: string | undefined }[]
  effectDisposer?: () => void
}

/** Fake every collaborator and run the real `registerTools` against a fake ctx. */
function makeHarness(options: { forkError?: Error } = {}): {
  state: HarnessState
  deps: ToolDeps
  registered: ToolDefinition[]
  unregistered: string[]
  forks: unknown[]
  appended: unknown[]
  followups: string[]
  dispose: () => void
} {
  const state: HarnessState = {
    registered: [],
    unregistered: [],
    forks: [],
    appended: [],
    followups: [],
    labels: [],
  }
  const deps: ToolDeps = {
    ...makeDeps({
      setLabel: async (sessionId, seq, name) => {
        state.labels.push({ sessionId, seq, name })
      },
    }),
    sessionTreeFork: {
      fork: async (request) => {
        state.forks.push(request)
        if (options.forkError !== undefined) throw options.forkError
        return {
          childSessionId: 'child-new',
          atSeq: (request as { boundary: { seq: number } }).boundary.seq,
          tail: 'discard',
        }
      },
    },
    agents: {
      get: (_sessionId: string) => ({
        followup: (message: unknown) => {
          state.followups.push(
            ((message as { content?: { text?: string }[] }).content?.[0] as { text?: string })
              ?.text ?? '',
          )
        },
        session: {
          append: (events: readonly unknown[]) => {
            state.appended.push(...events)
            return events
          },
        },
      }),
    },
  }
  const ctx = {
    effect: (execute: () => unknown): unknown => {
      state.effectDisposer = execute() as () => void
      return state.effectDisposer
    },
    tools: {
      register: (definition: ToolDefinition) => {
        state.registered.push(definition)
        return () => {
          state.unregistered.push(definition.name)
        }
      },
    },
  } as unknown as Context
  registerTools(ctx, deps, { allowStart: true, rateLimitPerTurn: 3 })
  return {
    state,
    deps,
    registered: state.registered,
    unregistered: state.unregistered,
    forks: state.forks,
    appended: state.appended,
    followups: state.followups,
    dispose: () => state.effectDisposer?.(),
  }
}
