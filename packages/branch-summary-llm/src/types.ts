/**
 * `ctx.branchSummary` — turning the abandoned tail of a branch into one message.
 *
 * What gets compressed is a plain event list, so the definition never imports a
 * harness runtime type: the summarizer receives the events after the cut, the
 * system prompt to anchor it, and the selection the dialog made, and returns
 * text plus the selection it actually used. Everything else — which model, how
 * to stream, what the prompt says — belongs to the provider.
 */

import type { SummarizerSelection } from '@modenicheng/dsh-session-tree/types'

/** One event handed to the summarizer. */
export interface SummaryEvent {
  readonly seq: number
  readonly type: string
  /** The model-visible text of this event, already projected by the caller. */
  readonly text?: string
}

/** A request to compress the abandoned tail of one branch. */
export interface SummaryRequest {
  readonly sourceSessionId: string
  /** Events strictly after the cut, in ascending seq order. */
  readonly abandoned: readonly SummaryEvent[]
  /** The source session's current system prompt, quoted as context. */
  readonly systemPrompt?: string
  /** Default selection from configuration; `undefined` means "the session's own route". */
  readonly selection?: SummarizerSelection
  /** Extra instructions the user typed into the dialog. */
  readonly instructions?: string
  /** The window the fixed model offers, so the provider can fall back before paying. */
  readonly fixedContextWindow?: number
  readonly signal?: AbortSignal
}

/** What a summarizer produced. */
export interface SummaryResult {
  readonly text: string
  /** The selection that actually served the request (after any fallback). */
  readonly summarizer: SummarizerSelection
  /** `true` when a `fixed` request was served by the session's own route. */
  readonly fallback?: boolean
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
}

/** The interface a provider implements; `ctx.branchSummary`. */
export interface BranchSummaryService {
  summarize(request: SummaryRequest): Promise<SummaryResult | undefined>
}

/** Rough size of the text a summary request would send, in characters. */
export function promptChars(request: SummaryRequest): number {
  const body = request.abandoned.reduce((sum, event) => sum + (event.text?.length ?? 0), 0)
  return body + (request.systemPrompt?.length ?? 0) + (request.instructions?.length ?? 0)
}
