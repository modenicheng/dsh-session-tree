/**
 * The branch dialog's state machine, kept out of the component so it is
 * testable without a browser and so the same rules serve a future command path.
 *
 * Flow: pick the boundary → decide what happens to the abandoned tail (skipped
 * when the conversation pins a policy) → optionally override the summarizer →
 * confirm. Every step can go back; `ask` is only ever a UI state.
 */

import type {
  SummarizerCandidate,
  SummarizerSelection,
  TailPolicy,
} from '@modenicheng/dsh-session-tree/types'

/** What a message action can claim about the cut. */
export type BoundaryChoice = 'redo-turn' | 'continue-at'

export type DialogStep = 'tail' | 'model' | 'ready'

/** Where the dialog was opened from. */
export interface DialogOrigin {
  readonly sessionId: string
  readonly messageSeq: number
  readonly boundary: BoundaryChoice
}

export interface DialogDefaults {
  readonly tailPolicy: TailPolicy | 'ask'
  readonly summarizer: SummarizerSelection
  readonly candidates: readonly SummarizerCandidate[]
}

export interface DialogState {
  readonly step: DialogStep
  readonly origin: DialogOrigin
  readonly tailPolicy: TailPolicy
  readonly summarizer: SummarizerSelection
  readonly candidates: readonly SummarizerCandidate[]
  /** `true` when the user must pick the model on its own step. */
  readonly modelStep: boolean
}

/** Open the dialog on the first step that still needs an answer. */
export function openDialog(origin: DialogOrigin, defaults: DialogDefaults): DialogState {
  const pinned = defaults.tailPolicy === 'ask' ? undefined : defaults.tailPolicy
  const state: DialogState = {
    step: 'tail',
    origin,
    tailPolicy: pinned ?? 'discard',
    summarizer: defaults.summarizer,
    candidates: defaults.candidates,
    modelStep: true,
  }
  if (pinned !== undefined) return advance(state, pinned)
  return state
}

/** Choose the tail policy; `summarize` continues to the model step. */
export function chooseTail(state: DialogState, policy: TailPolicy): DialogState {
  const next: DialogState = { ...state, tailPolicy: policy }
  if (policy === 'discard') return { ...next, step: 'ready', modelStep: false }
  return { ...next, step: 'model', modelStep: true }
}

/** Override the summarizer for this branch only. */
export function chooseSummarizer(state: DialogState, selection: SummarizerSelection): DialogState {
  const known =
    selection.mode === 'session' ||
    state.candidates.some(
      (candidate) =>
        candidate.provider === selection.provider && candidate.model === selection.model,
    )
  return { ...state, summarizer: known ? selection : state.summarizer }
}

/** Go back one step, or close (`undefined`) when there is nothing behind it. */
export function back(state: DialogState): DialogState | undefined {
  if (state.step === 'model') return { ...state, step: 'tail' }
  if (state.step === 'ready' && state.modelStep) return { ...state, step: 'model' }
  return undefined
}

/** The request the Host receives when the user confirms. */
export function toForkRequest(state: DialogState): {
  readonly sessionId: string
  readonly boundary: { readonly kind: BoundaryChoice; readonly seq: number }
  readonly tail: TailPolicy
  readonly summarizer?: SummarizerSelection
} {
  return {
    sessionId: state.origin.sessionId,
    boundary: { kind: state.origin.boundary, seq: state.origin.messageSeq },
    tail: state.tailPolicy,
    ...(state.tailPolicy === 'summarize' ? { summarizer: state.summarizer } : {}),
  }
}

function advance(state: DialogState, policy: TailPolicy): DialogState {
  return chooseTail(state, policy)
}
