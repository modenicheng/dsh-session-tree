import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'

import { createTestContext } from '../../../test/context.ts'
import { LlmBranchSummaryService, type CompletionSeams, type Config } from './index.ts'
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
}

function service(
  overrides: Partial<CompletionSeams> = {},
  config: Partial<Config> = {},
): { summary: LlmBranchSummaryService; calls: { selection: unknown; user: string }[] } {
  const calls: { selection: unknown; user: string }[] = []
  const { ctx } = createTestContext()
  const seams: CompletionSeams = {
    complete: async (input) => {
      calls.push({ selection: input.selection, user: input.user })
      return { text: ' 1. Goal ... ', usage: { outputTokens: 12 } }
    },
    resolve: async (selection) => ({
      selection:
        selection.mode === 'session'
          ? { mode: 'fixed', provider: 'p', model: 'session-model' }
          : selection,
      contextWindow: 200_000,
    }),
    ...overrides,
  }
  return {
    summary: new LlmBranchSummaryService(ctx as Context, { ...baseConfig, ...config }, seams),
    calls,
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
  it('follows the session route by default and reports the route it used', async () => {
    const { summary, calls } = service()
    const result = await summary.summarize(request)
    expect(result?.text).toBe('1. Goal ...')
    expect(result?.summarizer).toEqual({ mode: 'fixed', provider: 'p', model: 'session-model' })
    expect(calls).toHaveLength(1)
  })

  it('does nothing for an empty tail', async () => {
    const { summary, calls } = service()
    expect(await summary.summarize({ ...request, abandoned: [] })).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('passes the file list when the tail names paths', async () => {
    const { summary, calls } = service()
    await summary.summarize(request)
    expect(calls[0]?.user).toContain('Files touched after the cut:')
    expect(calls[0]?.user).toContain('- src/a.ts')
  })

  it('appends configured extra instructions to the system prompt', async () => {
    const seen: string[] = []
    const { summary } = service(
      {
        complete: async (input) => {
          seen.push(input.system)
          return { text: 'ok' }
        },
      },
      { instructions: 'Prefer bullet points.' },
    )
    await summary.summarize(request)
    expect(seen[0]).toContain('Prefer bullet points.')
  })

  it('falls back to the session route when a fixed model cannot hold the branch', async () => {
    const { summary, calls } = service(
      {},
      {
        summarizer: { mode: 'fixed', provider: 'p', model: 'small' },
      },
    )
    const result = await summary.summarize({ ...request, fixedContextWindow: 100 })
    expect(result?.fallback).toBe(true)
    expect(result?.summarizer).toEqual({ mode: 'fixed', provider: 'p', model: 'session-model' })
    expect(calls).toHaveLength(1)
  })

  it('fails loudly when the overflow policy says so', async () => {
    const { summary } = service(
      {},
      {
        summarizer: { mode: 'fixed', provider: 'p', model: 'small' },
        overflowPolicy: 'fail',
      },
    )
    await expect(summary.summarize({ ...request, fixedContextWindow: 100 })).rejects.toThrow(
      /cannot hold/,
    )
  })

  it('returns undefined for an empty completion', async () => {
    const { summary } = service({ complete: async () => ({ text: '   ' }) })
    expect(await summary.summarize(request)).toBeUndefined()
  })
})
