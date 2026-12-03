import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import {
  LlmError,
  ReasoningEffortId,
  type FinishReason,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type LlmRuntime,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import type { SummarizerCandidate, SummarizerSelection } from '@modenicheng/dsh-session-tree/types'

import { buildSummaryPrompt, fitsWindow, SUMMARY_INSTRUCTIONS } from './prompt.ts'
import {
  promptChars,
  type BranchSummaryService,
  type SummaryRequest,
  type SummaryResult,
} from './types.ts'

/** This package's auxiliary-call purpose, so `purpose` type-checks and usage is attributed per call kind. */
declare module '@deepseek-ai/dsh-llm' {
  interface LlmRequestPurposeMap {
    'branch-summary': true
  }
}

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

/**
 * The narrow slice of the harness the summarizer touches, built once from the
 * context so tests can fake `ctx.llm` and `ctx.get('agentDefaultModel')`.
 */
export interface CompletionSeams {
  /** The LLM runtime: `stream()` for the call, `listProviders()`/`listModels()`/`resolveModelInfo()` for metadata. */
  readonly llm: LlmRuntime
  /** The agent's default model selection, or `undefined` when that optional service is absent. */
  readonly defaultSelection: () => ModelSelection | undefined
}

/** Build the seams from real harness services. */
export function harnessSeams(ctx: Context): CompletionSeams {
  return {
    llm: ctx.llm,
    defaultSelection: () => {
      // `agentDefaultModel` is an optional service: a deployment without the
      // plugin provides nothing, and `session` mode then needs the request to
      // carry `sessionRoute`.
      const service = ctx.get('agentDefaultModel') as AgentDefaultModelConfig | undefined
      return service?.currentSelection()
    },
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    branchSummary: BranchSummaryService
  }
}

export class LlmBranchSummaryService extends Service implements BranchSummaryService {
  /** DSH activates this plugin only alongside the `llm` runtime. */
  static inject = ['llm']
  /** The schema the registry validates composition config against (read off the class). */
  static Config = Config

  private readonly seams: CompletionSeams

  constructor(
    ctx: Context,
    public readonly config: Config,
  ) {
    super(ctx, 'branchSummary')
    this.seams = harnessSeams(ctx)
  }

  async summarize(request: SummaryRequest): Promise<SummaryResult | undefined> {
    if (request.abandoned.length === 0) return undefined
    const requested = request.selection ?? selectionOf(this.config.summarizer)
    const user = buildSummaryPrompt(this.withFileList(request))
    const system =
      this.config.instructions.trim() === ''
        ? SUMMARY_INSTRUCTIONS
        : `${SUMMARY_INSTRUCTIONS}\n\n${this.config.instructions.trim()}`

    let route: ModelSelection
    let fallback: boolean | undefined
    if (requested.mode === 'fixed') {
      const window =
        request.fixedContextWindow ??
        (await this.seams.llm.resolveModelInfo(requested.provider, requested.model, request.signal))
          .context?.contextWindow
      if (
        window !== undefined &&
        !fitsWindow(promptChars(request), window, this.config.maxTokens)
      ) {
        if (this.config.overflowPolicy === 'fail') {
          throw new Error(
            `the fixed model cannot hold this branch (${promptChars(request)} characters, window ${window})`,
          )
        }
        route = this.sessionRoute(request)
        fallback = true
        this.ctx.logger.warn(
          `branch-summary: fixed model ${requested.provider}/${requested.model} cannot hold the branch (window ${window}); served by the session route`,
        )
      } else {
        route = { provider: requested.provider, model: requested.model }
      }
    } else {
      route = this.sessionRoute(request)
    }

    const completion = await this.complete(route, {
      system,
      user,
      maxTokens: this.config.maxTokens,
      signal: request.signal,
    })
    const text = completion.text.trim()
    if (text === '') return undefined
    return {
      text,
      summarizer: { mode: 'fixed', provider: route.provider, model: route.model },
      fallback,
      usage: completion.usage,
    }
  }

  /**
   * Every provider/model pair a picker may offer, from `llm.listProviders()`
   * and `llm.listModels()`. The exact context window is resolved per model
   * best-effort: a catalog that fails to answer leaves the window unset
   * without dropping the row.
   */
  async candidates(): Promise<readonly SummarizerCandidate[]> {
    const providers: readonly LlmProviderInfo[] = this.seams.llm.listProviders()
    const candidates: SummarizerCandidate[] = []
    for (const provider of providers) {
      let models: readonly LlmModelInfo[]
      try {
        models = await this.seams.llm.listModels(provider.id)
      } catch {
        // One provider's catalog failing must not empty the picker.
        continue
      }
      for (const model of models) {
        const contextWindow = await modelContextWindow(provider.id, model.id, this.seams)
        candidates.push({
          provider: provider.id,
          model: model.id,
          label: model.name,
          ...(contextWindow === undefined ? {} : { contextWindow }),
        })
      }
    }
    return candidates
  }

  /**
   * The route `session` mode serves with: the source session's latest recorded
   * route, then the agent default model, else a clear error — without either,
   * no honest route exists to name.
   */
  private sessionRoute(request: SummaryRequest): ModelSelection {
    const recorded = request.sessionRoute
    if (recorded !== undefined) {
      return {
        provider: recorded.provider,
        model: recorded.model,
        ...(recorded.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: ReasoningEffortId(recorded.reasoningEffort) }),
      }
    }
    const defaulted = this.seams.defaultSelection()
    if (defaulted !== undefined) return defaulted
    throw new Error(
      `no summarizer route for session ${request.sourceSessionId}: ` +
        'the source session has not routed a model request and no agent default model is configured',
    )
  }

  /** One one-shot `llm.stream()` call; collects the text deltas and the usage. */
  private async complete(
    route: ModelSelection,
    input: {
      readonly system: string
      readonly user: string
      readonly maxTokens: number
      readonly signal?: AbortSignal
    },
  ): Promise<{
    readonly text: string
    readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
  }> {
    const options: GenerateOptions = {
      provider: route.provider,
      model: route.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: input.user }] }],
      system: input.system,
      maxTokens: input.maxTokens,
      purpose: 'branch-summary',
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    }
    let text = ''
    let usage: TokenUsage | undefined
    let finish: FinishReason | undefined
    for await (const chunk of this.seams.llm.stream(options)) {
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'usage') usage = chunk.usage
      else if (chunk.type === 'finish') finish = chunk.reason
    }
    // `LlmRuntime.stream` never throws adapter failures; they arrive as the
    // terminal finish reason, so re-raise them for the caller here.
    if (finish !== undefined && (finish.kind === 'error' || finish.kind === 'aborted')) {
      throw LlmError.fromFailure(finish.failure)
    }
    return {
      text,
      ...(usage === undefined
        ? {}
        : { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } }),
    }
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

/** The exact context window one route resolves to, or `undefined` when unknown. */
async function modelContextWindow(
  provider: string,
  model: string,
  seams: CompletionSeams,
): Promise<number | undefined> {
  try {
    const resolved: LlmResolvedModelInfo = await seams.llm.resolveModelInfo(provider, model)
    return resolved.context?.contextWindow
  } catch {
    return undefined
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
