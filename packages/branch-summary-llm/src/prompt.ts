/**
 * The branch-summary prompt, as a pure function.
 *
 * The structure is fixed (goal / constraints / progress / decisions / next steps)
 * so that a model reading the summary later knows what each part is, and so that
 * a test can assert the shape without a provider.
 */

import type { SummaryEvent, SummaryRequest } from './types.ts'

export const SUMMARY_INSTRUCTIONS = `You are compressing the abandoned tail of a conversation so a
different branch can continue without it. Write for the model that continues
from the cut: it has never seen any of this.

Cover exactly these sections, and omit a section only when it is empty:
1. Goal — what the conversation was trying to achieve.
2. Constraints & preferences — rules, style, and decisions the user insisted on.
3. Progress — what was done, with file paths and commands where they matter.
4. Key decisions — what was chosen and the reason, including dead ends that
   should not be retried.
5. Next steps — what was still unresolved.

Be concrete and compact. Quote identifiers, paths, and error text exactly. Do
not invent anything that is not in the conversation below.`

/** One event rendered for the prompt; keeps roles visible to the model. */
export function renderEvent(event: SummaryEvent): string {
  const text = (event.text ?? '').trim()
  if (text === '') return ''
  return `## ${event.type} (seq ${event.seq})\n${text}`
}

/** The complete user-side content of a summary request. */
export function buildSummaryPrompt(request: SummaryRequest): string {
  const parts: string[] = []
  if (request.systemPrompt !== undefined && request.systemPrompt.trim() !== '') {
    parts.push(`### System prompt in effect at the cut\n${request.systemPrompt.trim()}`)
  }
  const body = request.abandoned
    .map(renderEvent)
    .filter((text) => text !== '')
    .join('\n\n')
  parts.push(`### Abandoned conversation after the cut\n${body === '' ? '(empty)' : body}`)
  if (request.instructions !== undefined && request.instructions.trim() !== '') {
    parts.push(`### Additional instructions\n${request.instructions.trim()}`)
  }
  parts.push(
    '### Summary\nWrite the sections listed in the system instructions. Output only the summary.',
  )
  return parts.join('\n\n')
}

/**
 * Whether a request fits a fixed model's window, before any tokens are spent.
 * Characters are a conservative stand-in: the harness's token meter is not
 * available inside the summarizer, so the provider uses a characters-per-token
 * ratio of 3 to leave room for the tool schema and the answer.
 */
export function fitsWindow(chars: number, contextWindow: number, maxTokens: number): boolean {
  const charsPerToken = 3
  const promptTokens = Math.ceil(chars / charsPerToken)
  return promptTokens + maxTokens < contextWindow
}
