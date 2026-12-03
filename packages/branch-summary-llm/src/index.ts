import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { SummarizerSelection } from '@modenicheng/dsh-session-tree/types'

import { buildSummaryPrompt, fitsWindow, SUMMARY_INSTRUCTIONS } from './prompt.ts'
import {
  promptChars,
  type BranchSummaryService,
  type SummaryRequest,
  type SummaryResult,
} from './types.ts'

export const name = 'branch-summary-llm'

export interface Config {
  /** `session` follows the source session's route; `fixed` pins a provider/model. */
  summarizer: { mode: 'session' } | { mode: 'fixed'; provider?: string; model?: string }
  /** Output ceiling for one summary. */
  maxTokens: number
  /** Extra text appended to the fixed instructions. */
  instructions: string
  /** Mention the files the abandoned tail changed. */
  includeFileList: boolean
  /** What to do when a fixed model cannot hold the request. */
  overflowPolicy: 'fallback-session' | 'fail'
}

export const Config: Schema<Config> = Schema.object({
  summarizer: Schema.object({
    mode: Schema.union(['session', 'fixed']).default('session'),
    provider: Schema.string(),
    model: Schema.string(),
  }).default({ mode: 'session' }),
  maxTokens: Schema.number().min(64).default(8192),
  instructions: Schema.string().default(''),
  includeFileList: Schema.boolean().default(true),
  overflowPolicy: Schema.union(['fallback-session', 'fail']).default('fallback-session'),
})

/** The one harness call a provider needs; injected so tests carry no runtime. */
export interface CompletionSeams {
  /**
   * Stream one completion. `selection` is the resolved route; the provider
   * passes `purpose: 'branch-summary'` so usage is attributed correctly.
   */
  complete(request: {
    readonly selection: SummarizerSelection
    readonly system: string
    readonly user: string
    readonly maxTokens: number
    readonly signal?: AbortSignal
  }): Promise<{
    readonly text: string
    readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
  }>
  /** The source session's route and the fixed model's window. */
  resolve(selection: SummarizerSelection): Promise<{
    readonly selection: SummarizerSelection
    readonly contextWindow?: number
  }>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    branchSummary: BranchSummaryService
  }
}

export class LlmBranchSummaryService extends Service implements BranchSummaryService {
  private readonly seams: CompletionSeams

  constructor(
    ctx: Context,
    public readonly config: Config,
    seams: CompletionSeams,
  ) {
    super(ctx, 'branchSummary')
    this.seams = seams
  }

  async summarize(request: SummaryRequest): Promise<SummaryResult | undefined> {
    if (request.abandoned.length === 0) return undefined
    const requested = request.selection ?? selectionOf(this.config.summarizer)
    const resolved = await this.seams.resolve(requested)
    const user = buildSummaryPrompt(this.withFileList(request))
    const system =
      this.config.instructions.trim() === ''
        ? SUMMARY_INSTRUCTIONS
        : `${SUMMARY_INSTRUCTIONS}\n\n${this.config.instructions.trim()}`

    let selection = resolved.selection
    let fallback: boolean | undefined
    if (requested.mode === 'fixed') {
      const window = request.fixedContextWindow ?? resolved.contextWindow
      if (
        window !== undefined &&
        !fitsWindow(promptChars(request), window, this.config.maxTokens)
      ) {
        if (this.config.overflowPolicy === 'fail') {
          throw new Error(
            `the fixed model cannot hold this branch (${promptChars(request)} characters, window ${window})`,
          )
        }
        selection = { mode: 'session' }
        fallback = true
      }
    }
    if (selection.mode === 'session') {
      const sessionRoute = await this.seams.resolve({ mode: 'session' })
      selection = sessionRoute.selection
      if (requested.mode === 'fixed') fallback = true
    }

    const completion = await this.seams.complete({
      selection,
      system,
      user,
      maxTokens: this.config.maxTokens,
      signal: request.signal,
    })
    const text = completion.text.trim()
    if (text === '') return undefined
    return { text, summarizer: selection, fallback, usage: completion.usage }
  }

  /** Append the paths the abandoned tail changed, when the session recorded them. */
  private withFileList(request: SummaryRequest): SummaryRequest {
    if (!this.config.includeFileList) return request
    const files = new Set<string>()
    for (const event of request.abandoned) {
      const match = /"(?:path|file_path)"\s*:\s*"([^"]+)"/g
      for (const found of (event.text ?? '').matchAll(match)) {
        if (found[1] !== undefined) files.add(found[1])
      }
    }
    if (files.size === 0) return request
    const list = [...files].map((file) => `- ${file}`).join('\n')
    const instructions = [request.instructions, `Files touched after the cut:\n${list}`]
      .filter((part) => part !== undefined && part !== '')
      .join('\n\n')
    return { ...request, instructions }
  }
}

function selectionOf(config: Config['summarizer']): SummarizerSelection {
  if (config.mode === 'fixed' && config.provider !== undefined && config.model !== undefined) {
    return { mode: 'fixed', provider: config.provider, model: config.model }
  }
  return { mode: 'session' }
}

export default LlmBranchSummaryService
export * from './prompt.ts'
export type * from './types.ts'
