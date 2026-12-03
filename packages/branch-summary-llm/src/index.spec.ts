import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'

import { LlmBranchSummaryService, type Config } from './index.ts'
import { buildSummaryPrompt, fitsWindow, renderEvent, SUMMARY_INSTRUCTIONS } from './prompt.ts'
import type { SummaryRequest } from './types.ts'

const baseConfig: Config = {
  summarizer: { mode: 'session' },
  maxTokens: 1000,
  instructions: '',
  includeFileList: true,
  overflowPolicy: 'fallback-session',
}

const request: SummaryRequest = {
  sourceSessionId: 'parent',
  abandoned: [
    { seq: 4, type: 'user/message', text: 'please fix the build' },
    { seq: 5, type: 'tool/call', text: '{"path":"src/a.ts"}' },
    { seq: 6, type: 'assistant/message', text: 'Fixed the import in src/a.ts.' },
  ],
  systemPrompt: 'You are a careful engineer.',
  sessionRoute: { provider: 'p', model: 'session-model' },
}

/** A fake `ctx.llm`: the stream is an async generator, metadata comes from static fakes. */
class FakeLlm {
  readonly calls: GenerateOptions[] = []
  resolveCount = 0

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.calls.push(options)
    yield { type: 'text-delta', index: 0, text: ' 1. Goal ' }
    yield { type: 'text-delta', index: 0, text: '... ' }
    yield { type: 'usage', usage: { inputTokens: 111, outputTokens: 12 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  async resolveModelInfo(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    this.resolveCount += 1
    return { provider, id: model, name: model, context: { contextWindow: 200_000 } }
  }

  listProviders(): LlmProviderInfo[] {
    return [
      { id: 'p', name: 'Provider P' },
      { id: 'q', name: 'Provider Q' },
    ]
  }

  async listModels(provider: string): Promise<LlmModelInfo[]> {
    if (provider === 'q') throw new Error('catalog unavailable')
    return [{ provider, id: 'm1', name: 'Model One' }]
  }
}

/** A fake Context: only what `Service` and the summarizer touch. */
function fakeContext(
  llm: FakeLlm,
  defaultModel?: { currentSelection(): ModelSelection },
  warns: string[] = [],
): Context {
  return {
    llm,
    logger: {
      warn: (message: string) => warns.push(message),
      info: () => {},
      error: () => {},
      debug: () => {},
    },
    get: (name: string) => (name === 'agentDefaultModel' ? defaultModel : undefined),
    reflect: { provide: () => () => {} },
  } as unknown as Context
}

function setup(
  config: Partial<Config> = {},
  options: { defaultModel?: { currentSelection(): ModelSelection } } = {},
): { summary: LlmBranchSummaryService; llm: FakeLlm; warns: string[] } {
  const llm = new FakeLlm()
  const warns: string[] = []
  const ctx = fakeContext(llm, options.defaultModel, warns)
  return {
    summary: new LlmBranchSummaryService(ctx, { ...baseConfig, ...config }),
    llm,
    warns,
  }
}

describe('prompt', () => {
  it('renders each event with its type and position', () => {
    expect(renderEvent({ seq: 7, type: 'tool/result', text: 'done' })).toBe(
      '## tool/result (seq 7)\ndone',
    )
    expect(renderEvent({ seq: 8, type: 'tool/result', text: '   ' })).toBe('')
  })

  it('includes the system prompt, the tail, and extra instructions', () => {
    const prompt = buildSummaryPrompt({ ...request, instructions: 'mention the failing test' })
    expect(prompt).toContain('System prompt in effect at the cut')
    expect(prompt).toContain('Abandoned conversation after the cut')
    expect(prompt).toContain('mention the failing test')
    expect(prompt).toContain('Output only the summary')
  })

  it('keeps a fixed section structure in the instructions', () => {
    for (const section of [
      'Goal',
      'Constraints & preferences',
      'Progress',
      'Key decisions',
      'Next steps',
    ]) {
      expect(SUMMARY_INSTRUCTIONS).toContain(section)
    }
  })

  it('predicts whether a request fits a window', () => {
    expect(fitsWindow(3_000, 1_000_000, 8_192)).toBe(true)
    expect(fitsWindow(30_000, 2_000, 8_192)).toBe(false)
  })
})

describe('summarize', () => {
  it('serves session mode with the request session route, as one purpose-tagged user message', async () => {
    const { summary, llm } = setup()
    const controller = new AbortController()
    const result = await summary.summarize({
      ...request,
      sessionRoute: { provider: 'p', model: 'session-model', reasoningEffort: 'low' },
      signal: controller.signal,
    })
    const call = llm.calls[0]
    expect(result?.text).toBe('1. Goal ...')
    expect(result?.summarizer).toEqual({ mode: 'fixed', provider: 'p', model: 'session-model' })
    expect(result?.fallback).toBeUndefined()
    expect(result?.usage).toEqual({ inputTokens: 111, outputTokens: 12 })
    expect(call?.provider).toBe('p')
    expect(call?.model).toBe('session-model')
    expect(call?.reasoningEffort).toBe('low')
    expect(call?.purpose).toBe('branch-summary')
    expect(call?.signal).toBe(controller.signal)
    expect(call?.messages).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: expect.stringContaining('Abandoned conversation') }],
      },
    ])
    expect(call?.system).toContain('Goal')
    expect(llm.resolveCount).toBe(0)
  })

  it('falls back to the agent default model when the request has no route', async () => {
    const { summary, llm } = setup(
      {},
      {
        defaultModel: { currentSelection: () => ({ provider: 'd', model: 'default-model' }) },
      },
    )
    const result = await summary.summarize({ ...request, sessionRoute: undefined })
    expect(result?.summarizer).toEqual({ mode: 'fixed', provider: 'd', model: 'default-model' })
    expect(llm.calls[0]?.provider).toBe('d')
    expect(llm.calls[0]?.model).toBe('default-model')
  })

  it('throws a clear error when neither the request nor the default names a route', async () => {
    const { summary, llm } = setup()
    await expect(summary.summarize({ ...request, sessionRoute: undefined })).rejects.toThrow(
      /no summarizer route/,
    )
    expect(llm.calls).toHaveLength(0)
  })

  it('falls back to the session route when the fixed window cannot hold the branch', async () => {
    const { summary, llm, warns } = setup({
      summarizer: { mode: 'fixed', provider: 'p', model: 'small' },
    })
    const result = await summary.summarize({
      ...request,
      fixedContextWindow: 100,
      sessionRoute: { provider: 's', model: 'session-model' },
    })
    expect(result?.fallback).toBe(true)
    expect(result?.summarizer).toEqual({ mode: 'fixed', provider: 's', model: 'session-model' })
    expect(llm.calls[0]?.provider).toBe('s')
    expect(llm.resolveCount).toBe(0)
    expect(warns).toHaveLength(1)
  })

  it('fails loudly when the overflow policy says so', async () => {
    const { summary } = setup({
      summarizer: { mode: 'fixed', provider: 'p', model: 'small' },
      overflowPolicy: 'fail',
    })
    await expect(
      summary.summarize({
        ...request,
        fixedContextWindow: 100,
        sessionRoute: { provider: 's', model: 'session-model' },
      }),
    ).rejects.toThrow(/cannot hold/)
  })

  it('resolves the fixed window from the model metadata when the request omits it', async () => {
    const { summary, llm } = setup({
      summarizer: { mode: 'fixed', provider: 'p', model: 'big' },
    })
    const result = await summary.summarize({
      ...request,
      sessionRoute: { provider: 's', model: 'x' },
    })
    expect(result?.fallback).toBeUndefined()
    expect(result?.summarizer).toEqual({ mode: 'fixed', provider: 'p', model: 'big' })
    expect(llm.resolveCount).toBe(1)
  })

  it('passes maxTokens through to the stream call', async () => {
    const { summary, llm } = setup({ maxTokens: 777 })
    await summary.summarize(request)
    expect(llm.calls[0]?.maxTokens).toBe(777)
  })

  it('does nothing for an empty tail', async () => {
    const { summary, llm } = setup()
    expect(await summary.summarize({ ...request, abandoned: [] })).toBeUndefined()
    expect(llm.calls).toHaveLength(0)
  })

  it('passes the file list when the tail names paths', async () => {
    const { summary, llm } = setup()
    await summary.summarize(request)
    expect(llm.calls[0]?.messages[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('- src/a.ts') }],
    })
  })

  it('appends configured extra instructions to the system prompt', async () => {
    const { summary, llm } = setup({ instructions: 'Prefer bullet points.' })
    await summary.summarize(request)
    expect(llm.calls[0]?.system).toContain('Prefer bullet points.')
  })

  it('returns undefined for an empty completion', async () => {
    const { summary, llm } = setup()
    llm.stream = async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    expect(await summary.summarize(request)).toBeUndefined()
  })

  it('re-raises a terminal error finish as a thrown failure', async () => {
    const { summary, llm } = setup()
    llm.stream = async function* () {
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: 'provider down', code: 'PROVIDER_DOWN' } },
      }
    }
    await expect(summary.summarize(request)).rejects.toThrow('provider down')
  })
})

describe('candidates', () => {
  it('enumerates every provider/model pair with its resolved window', async () => {
    const { summary, llm } = setup()
    const list = await summary.candidates()
    expect(list).toEqual([
      { provider: 'p', model: 'm1', label: 'Model One', contextWindow: 200_000 },
    ])
    expect(llm.resolveCount).toBe(1)
  })

  it('keeps the remaining providers when one catalog fails', async () => {
    const { summary } = setup()
    const list = await summary.candidates()
    expect(list).toEqual([
      { provider: 'p', model: 'm1', label: 'Model One', contextWindow: 200_000 },
    ])
  })
})
