import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'

import { createTestContext } from '../../../test/context.ts'
import { CommandSessionTreeService, registerCommands, type CommandDeps } from './index.ts'
import { parseCheckpoint, parseRewind, rewindBoundary } from './parse.ts'

describe('parseRewind', () => {
  it('defaults to the previous prompt with no policy', () => {
    expect(parseRewind('')).toEqual({
      ok: true,
      request: { stepsBack: 1, tail: undefined, model: undefined },
    })
  })

  it('reads the count, the tail policy and the model in any stated order', () => {
    expect(parseRewind('2 summarize')).toMatchObject({
      ok: true,
      request: { stepsBack: 2, tail: 'summarize' },
    })
    expect(parseRewind('discard')).toMatchObject({
      ok: true,
      request: { stepsBack: 1, tail: 'discard' },
    })
    expect(parseRewind('model bifrost/deepseek-flash')).toMatchObject({
      ok: true,
      request: { model: { provider: 'bifrost', model: 'deepseek-flash' } },
    })
    expect(parseRewind('3 discard model opencode-go/gpt-6-luna')).toMatchObject({
      ok: true,
      request: {
        stepsBack: 3,
        tail: 'discard',
        model: { provider: 'opencode-go', model: 'gpt-6-luna' },
      },
    })
  })

  it('rejects malformed input with usage text', () => {
    for (const input of ['1 2', 'model', 'model noslash', 'summarize discard', 'x']) {
      expect(parseRewind(input)).toMatchObject({
        ok: false,
        message: expect.stringContaining('usage'),
      })
    }
  })
})

describe('parseCheckpoint', () => {
  it('reads a name and an optional position', () => {
    expect(parseCheckpoint(' auth-done ')).toEqual({ ok: true, request: { name: 'auth-done' } })
    expect(parseCheckpoint('auth-done 42')).toEqual({
      ok: true,
      request: { name: 'auth-done', seq: 42 },
    })
  })

  it('rejects a missing name, a bad seq and an over-long name', () => {
    expect(parseCheckpoint('')).toMatchObject({ ok: false })
    expect(parseCheckpoint('x y z')).toMatchObject({ ok: false })
    expect(parseCheckpoint('name abc')).toMatchObject({ ok: false })
    expect(parseCheckpoint('x'.repeat(65))).toMatchObject({ ok: false })
  })
})

describe('rewindBoundary', () => {
  const prompts = [{ turnStartSeq: 0 }, { turnStartSeq: 10 }, { turnStartSeq: 20 }]

  it('cuts immediately before the chosen turn', () => {
    expect(rewindBoundary(prompts, 1)).toBe(19)
    expect(rewindBoundary(prompts, 3)).toBe(0)
  })

  it('returns undefined when there is nothing that far back', () => {
    expect(rewindBoundary(prompts, 4)).toBeUndefined()
    expect(rewindBoundary(prompts, 0)).toBeUndefined()
    expect(rewindBoundary([], 1)).toBeUndefined()
  })
})

/** One log entry the fake session serves; only `seq` and `type` are read. */
interface FakeEvent {
  readonly seq: number
  readonly type: string
}

/** The fork request the port passes through, captured for assertions. */
type CapturedFork = Parameters<CommandDeps['sessionTreeFork']['fork']>[0]

type ForkOutcomeSummary = NonNullable<
  import('@modenicheng/dsh-session-tree/types').ForkResult['summary']
>

interface HarnessState {
  registered: CommandDefinition[]
  unregistered: string[]
  /** The disposer the registration's effect returned, for teardown tests. */
  effectDisposer?: () => void
  forks: CapturedFork[]
  labels: { sessionId: string; seq: number; name: string | undefined }[]
  defaultsCalls: number
  treeRoots: string[]
}

interface HarnessOptions {
  /** Fake session log; defaults to three turns with prompts at seq 1, 5, 9. */
  events?: readonly FakeEvent[]
  /** `agent.session.seq`; defaults to 12, so the last appended event is 11. */
  sessionSeq?: number
  /** The fork service's configured tail policy; defaults to `ask`. */
  tailPolicy?: 'ask' | 'summarize' | 'discard'
  /** Extra fields merged into the fake `ForkResult` (e.g. `summary`). */
  forkOutcome?: { readonly summary?: ForkOutcomeSummary }
  /** Thrown by the fake `fork` instead of returning a result. */
  forkError?: Error
  /** Thrown by the fake `setLabel` instead of recording. */
  setLabelError?: Error
}

/** Three turns with user prompts at seq 1, 5 and 9. */
const THREE_PROMPT_EVENTS: readonly FakeEvent[] = [
  { seq: 0, type: 'turn/start' },
  { seq: 1, type: 'user/message' },
  { seq: 2, type: 'assistant/message' },
  { seq: 3, type: 'turn/end' },
  { seq: 4, type: 'turn/start' },
  { seq: 5, type: 'user/message' },
  { seq: 6, type: 'assistant/message' },
  { seq: 7, type: 'turn/end' },
  { seq: 8, type: 'turn/start' },
  { seq: 9, type: 'user/message' },
  { seq: 10, type: 'assistant/message' },
  { seq: 11, type: 'turn/end' },
]

/**
 * Fake every collaborator the commands touch, and run the real
 * `registerCommands` against a context fake whose `effect` executes at once
 * and whose `commands.register` captures definitions. `dispatch` then invokes
 * exactly the definitions the plugin ships.
 */
function makeHarness(options: HarnessOptions = {}): {
  state: HarnessState
  deps: CommandDeps
  dispatch: (name: string, rawInput: string) => Promise<CommandResult>
} {
  const state: HarnessState = {
    registered: [],
    unregistered: [],
    forks: [],
    labels: [],
    defaultsCalls: 0,
    treeRoots: [],
  }
  const events = options.events ?? THREE_PROMPT_EVENTS
  const sessionSeq = options.sessionSeq ?? 12

  const deps: CommandDeps = {
    sessionTree: {
      lineage: (sessionId) => ['root-1', sessionId],
      tree: (rootId) => {
        state.treeRoots.push(rootId)
        return {
          root: rootId,
          nodes: [
            {
              sessionId: 'child-a',
              parentSessionId: rootId,
              atSeq: 19,
              reason: 'user-rewind',
              createdAt: 2,
              orphan: false,
              sourceRecorded: true,
            },
            {
              sessionId: 'child-b',
              parentSessionId: rootId,
              atSeq: 40,
              reason: 'user-fork',
              createdAt: 3,
              orphan: false,
              sourceRecorded: true,
            },
            {
              sessionId: 'grandchild',
              parentSessionId: 'child-a',
              atSeq: 3,
              reason: 'user-fork',
              createdAt: 4,
              orphan: true,
              sourceRecorded: true,
            },
          ],
          edges: [
            { parent: rootId, child: 'child-a', atSeq: 19 },
            { parent: rootId, child: 'child-b', atSeq: 40 },
            { parent: 'child-a', child: 'grandchild', atSeq: 3 },
          ],
        }
      },
      setLabel: async (sessionId, seq, name) => {
        if (options.setLabelError !== undefined) throw options.setLabelError
        state.labels.push({ sessionId, seq, name })
      },
    },
    sessionTreeFork: {
      fork: async (request) => {
        state.forks.push(request)
        if (options.forkError !== undefined) throw options.forkError
        const atSeq =
          request.boundary !== undefined && request.boundary.kind === 'redo-turn'
            ? request.boundary.seq - 1
            : sessionSeq - 1
        return {
          childSessionId: 'child-new',
          atSeq,
          tail: request.tail,
          ...options.forkOutcome,
        }
      },
      defaults: async () => {
        state.defaultsCalls += 1
        return { tailPolicy: options.tailPolicy ?? 'ask' }
      },
    },
  }

  registerCommands(
    {
      effect: (execute: () => unknown): unknown => {
        state.effectDisposer = execute() as () => void
        return state.effectDisposer
      },
      commands: {
        register: (definition: CommandDefinition): (() => void) => {
          state.registered.push(definition)
          return () => {
            state.unregistered.push(definition.name)
          }
        },
      },
    } as unknown as Context,
    deps,
  )

  const dispatch = async (name: string, rawInput: string): Promise<CommandResult> => {
    const definition = state.registered.find((candidate) => candidate.name === name)
    if (definition === undefined) throw new Error(`command ${name} is not registered`)
    const invocation = {
      commandId: 'command-test-1',
      agent: {
        id: 'session-current',
        session: { seq: sessionSeq, snapshotEvents: () => events },
      } as unknown as Agent,
      rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as unknown as CommandInvocation
    return await definition.handler(invocation)
  }

  return { state, deps, dispatch }
}

describe('registerCommands', () => {
  it('registers exactly tree, rewind and checkpoint', () => {
    const { state } = makeHarness()
    expect(state.registered.map((definition) => definition.name)).toEqual([
      'tree',
      'rewind',
      'checkpoint',
    ])
    const rewind = state.registered.find((definition) => definition.name === 'rewind')
    const checkpoint = state.registered.find((definition) => definition.name === 'checkpoint')
    expect(rewind?.description).toBeTypeOf('string')
    expect(rewind?.input?.hint).toContain('summarize|discard')
    expect(checkpoint?.input?.hint).toContain('<name>')
  })

  it('unregisters all three definitions when the effect is disposed', () => {
    const { state } = makeHarness()
    expect(state.unregistered).toEqual([])
    state.effectDisposer?.()
    expect(state.unregistered).toEqual(['tree', 'rewind', 'checkpoint'])
  })
})

describe('/rewind', () => {
  it('defaults to redoing the last prompt with the configured ask-as-discard tail', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('rewind', '')
    expect(outcome.kind).toBe('success')
    expect(state.defaultsCalls).toBe(1)
    expect(state.forks).toEqual([
      {
        sessionId: 'session-current',
        boundary: { kind: 'redo-turn', seq: 9 },
        tail: 'discard',
        reason: 'user-rewind',
      },
    ])
    expect(outcome.text).toContain('child-new')
    expect(outcome.text).toContain('tail discard')
    expect(outcome.text).toContain('"ask"')
  })

  it('uses the configured non-ask tail policy verbatim', async () => {
    const { state, dispatch } = makeHarness({
      tailPolicy: 'summarize',
      forkOutcome: { summary: { status: 'injected', seq: 12, chars: 42 } },
    })
    const outcome = await dispatch('rewind', '')
    expect(outcome.kind).toBe('success')
    expect(state.defaultsCalls).toBe(1)
    expect(state.forks[0]?.tail).toBe('summarize')
    expect(outcome.text).toContain('tail summarize')
    expect(outcome.text).toContain('summary injected')
    expect(outcome.text).not.toContain('"ask"')
  })

  it('lets an explicit tail win and skips the defaults', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('rewind', '2 summarize')
    expect(outcome.kind).toBe('success')
    expect(state.defaultsCalls).toBe(0)
    expect(state.forks[0]?.boundary).toEqual({ kind: 'redo-turn', seq: 5 })
    expect(state.forks[0]?.tail).toBe('summarize')
  })

  it('pins the summarizer when a model is given', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('rewind', 'model bifrost/deepseek-flash')
    expect(outcome.kind).toBe('success')
    expect(state.forks[0]?.summarizer).toEqual({
      mode: 'fixed',
      provider: 'bifrost',
      model: 'deepseek-flash',
    })
  })

  it('branches at the current end when n is 0', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('rewind', '0 discard')
    expect(outcome.kind).toBe('success')
    expect(state.defaultsCalls).toBe(0)
    expect(state.forks).toHaveLength(1)
    expect(state.forks[0]?.boundary).toBeUndefined()
    expect(state.forks[0]?.tail).toBe('discard')
  })

  it('answers an invalid token with usage and forks nothing', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('rewind', 'x')
    expect(outcome).toMatchObject({ kind: 'error', text: expect.stringContaining('usage') })
    expect(state.forks).toEqual([])
  })

  it('reports the available depth instead of guessing', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('rewind', '5')
    expect(outcome).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('cannot rewind 5'),
    })
    expect(state.forks).toEqual([])
  })

  it('reports a session that has no prompt at all', async () => {
    const { state, dispatch } = makeHarness({
      events: [
        { seq: 0, type: 'turn/start' },
        { seq: 1, type: 'assistant/message' },
        { seq: 2, type: 'turn/end' },
      ],
    })
    const outcome = await dispatch('rewind', '')
    expect(outcome).toMatchObject({ kind: 'error', text: expect.stringContaining('no prompt') })
    expect(state.forks).toEqual([])
  })

  it('passes a ForkError through as the error text', async () => {
    const { state, dispatch } = makeHarness({
      forkError: Object.assign(new Error('there is no earlier turn to redo at this position'), {
        name: 'ForkError',
      }),
    })
    const outcome = await dispatch('rewind', '')
    expect(outcome).toEqual({
      kind: 'error',
      text: 'there is no earlier turn to redo at this position',
    })
    expect(state.forks).toHaveLength(1)
  })

  it('propagates unexpected fork failures', async () => {
    const { state, dispatch } = makeHarness({ forkError: new Error('boom') })
    await expect(dispatch('rewind', '')).rejects.toThrow('boom')
    expect(state.forks).toHaveLength(1)
  })
})

describe('/checkpoint', () => {
  it('marks the given seq', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('checkpoint', 'auth-done 42')
    expect(outcome).toEqual({ kind: 'success', text: 'checkpoint auth-done @ seq 42' })
    expect(state.labels).toEqual([{ sessionId: 'session-current', seq: 42, name: 'auth-done' }])
  })

  it('defaults to the last appended event', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('checkpoint', 'start')
    expect(outcome).toEqual({ kind: 'success', text: 'checkpoint start @ seq 11' })
    expect(state.labels).toEqual([{ sessionId: 'session-current', seq: 11, name: 'start' }])
  })

  it('refuses a session that has no appended event yet', async () => {
    const { state, dispatch } = makeHarness({ sessionSeq: 0 })
    const outcome = await dispatch('checkpoint', 'start')
    expect(outcome).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('no appended event'),
    })
    expect(state.labels).toEqual([])
  })

  it('surfaces label validation failures as the error text', async () => {
    const { state, dispatch } = makeHarness({
      setLabelError: new Error('label rejected (duplicate): "auth-done"'),
    })
    const outcome = await dispatch('checkpoint', 'auth-done 42')
    expect(outcome).toEqual({ kind: 'error', text: 'label rejected (duplicate): "auth-done"' })
    expect(state.labels).toEqual([])
  })

  it('answers malformed input with usage and labels nothing', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('checkpoint', 'name abc')
    expect(outcome).toMatchObject({ kind: 'error', text: expect.stringContaining('usage') })
    expect(state.labels).toEqual([])
  })
})

describe('/tree', () => {
  it('renders the subtree of the lineage root', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('tree', '')
    expect(outcome.kind).toBe('success')
    expect(state.treeRoots).toEqual(['root-1'])
    expect(outcome.text).toContain('root root-1')
    expect(outcome.text).toContain('\n  - child-a (user-rewind @ seq 19)')
    expect(outcome.text).toContain('\n  - child-b (user-fork @ seq 40)')
    expect(outcome.text).toContain('\n    - grandchild (user-fork @ seq 3) [orphan]')
  })

  it('rejects stray arguments with usage', async () => {
    const { state, dispatch } = makeHarness()
    const outcome = await dispatch('tree', 'now')
    expect(outcome).toMatchObject({ kind: 'error', text: expect.stringContaining('usage') })
    expect(state.treeRoots).toEqual([])
  })
})

describe('CommandSessionTreeService', () => {
  it('registers the three commands through a real cordis context', () => {
    const { ctx } = createTestContext()
    const { deps } = makeHarness()
    const registered: CommandDefinition[] = []
    const provide = ctx as unknown as { provide(name: string, value: unknown): unknown }
    provide.provide('commands', {
      register: (definition: CommandDefinition): (() => void) => {
        registered.push(definition)
        return () => {}
      },
    })
    provide.provide('sessionTree', deps.sessionTree)
    provide.provide('sessionTreeFork', deps.sessionTreeFork)
    void new CommandSessionTreeService(ctx)
    expect(registered.map((definition) => definition.name)).toEqual([
      'tree',
      'rewind',
      'checkpoint',
    ])
  })
})
