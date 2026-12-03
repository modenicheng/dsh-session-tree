import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'

import { createTestContext } from '../../../test/context.ts'
import { CommandSessionTreeService, type CommandSeams } from './index.ts'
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

describe('CommandSessionTreeService', () => {
  function service(overrides: Partial<CommandSeams> = {}): {
    commands: CommandSessionTreeService
    forks: { atSeq: number; tail?: string }[]
    labels: { seq: number; name?: string }[]
    opened: string[]
  } {
    const forks: { atSeq: number; tail?: string }[] = []
    const labels: { seq: number; name?: string }[] = []
    const opened: string[] = []
    const { ctx } = createTestContext()
    const seams: CommandSeams = {
      promptPositions: async () => [
        { turnStartSeq: 0 },
        { turnStartSeq: 10 },
        { turnStartSeq: 20 },
      ],
      fork: async (request) => {
        forks.push({ atSeq: request.atSeq, tail: request.tail })
        return { childSessionId: 'child' }
      },
      label: async (_sessionId, seq, name) => {
        labels.push({ seq, name })
      },
      checkpointPosition: async () => 7,
      labelNames: async () => ['existing'],
      showTree: () => 'tree text',
      openChild: async (id) => {
        opened.push(id)
      },
      ...overrides,
    }
    return {
      commands: new CommandSessionTreeService(ctx as Context, seams),
      forks,
      labels,
      opened,
    }
  }

  it('rewinds to the previous prompt and opens the branch', async () => {
    const { commands, forks, opened } = service()
    const outcome = await commands.rewind('s', '')
    expect(outcome).toEqual({ ok: true, text: 'branched into child at seq 19' })
    expect(forks).toEqual([{ atSeq: 19, tail: undefined }])
    expect(opened).toEqual(['child'])
  })

  it('reports how far back it can go instead of guessing', async () => {
    const { commands, forks } = service()
    const outcome = await commands.rewind('s', '5')
    expect(outcome).toEqual({ ok: false, text: 'cannot rewind 5 prompt(s): this session has 3' })
    expect(forks).toEqual([])
  })

  it('says so when there is no prompt at all', async () => {
    const { commands } = service({ promptPositions: async () => [] })
    expect(await commands.rewind('s', '')).toMatchObject({
      ok: false,
      text: expect.stringContaining('no prompt'),
    })
  })

  it('marks a checkpoint at the default position', async () => {
    const { commands, labels } = service()
    expect(await commands.checkpoint('s', 'start')).toEqual({
      ok: true,
      text: 'checkpoint start @ seq 7',
    })
    expect(labels).toEqual([{ seq: 7, name: 'start' }])
  })

  it('refuses a duplicate checkpoint name', async () => {
    const { commands, labels } = service()
    expect(await commands.checkpoint('s', 'existing')).toMatchObject({ ok: false })
    expect(labels).toEqual([])
  })

  it('reports the tree text when the UI has none', async () => {
    const { commands } = service()
    expect(await commands.tree('s')).toEqual({ ok: true, text: 'tree text' })
  })
})
