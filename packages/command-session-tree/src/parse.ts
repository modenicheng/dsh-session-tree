/**
 * `/rewind` and `/checkpoint` argument parsing.
 *
 * Both commands are typed by hand, so the grammar is small and must be exact:
 * a wrong number of arguments is a usage message, never a silent rewind.
 */

import type { TailPolicy } from '@modenicheng/dsh-session-tree/types'

export const REWIND_USAGE = 'usage: /rewind [n] [summarize|discard] [model <provider>/<model>]'
export const CHECKPOINT_USAGE = 'usage: /checkpoint <name> [seq]'
export const TREE_USAGE = 'usage: /tree'

export interface RewindRequest {
  /** How many prompts back; `0` means "branch at the current end". */
  readonly stepsBack: number
  /** Explicit tail policy; `undefined` means "the conversation's configured default". */
  readonly tail?: TailPolicy
  readonly model?: { readonly provider: string; readonly model: string }
  /** Names the cut point in the parent session. */
  readonly label?: string
}

export type Parse<T> =
  | { readonly ok: true; readonly request: T }
  | { readonly ok: false; readonly message: string }

/** `/rewind [n] [summarize|discard] [model <provider>/<model>]` */
export function parseRewind(rawInput: string): Parse<RewindRequest> {
  const words = rawInput
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
  let index = 0
  let stepsBack = 1
  let tail: TailPolicy | undefined
  let model: { provider: string; model: string } | undefined

  const first = words[index]
  if (first !== undefined && /^\d+$/.test(first)) {
    stepsBack = Number.parseInt(first, 10)
    index += 1
    if (stepsBack < 0) return { ok: false, message: REWIND_USAGE }
  }
  const second = words[index]
  if (second === 'summarize' || second === 'discard') {
    tail = second
    index += 1
  }
  const third = words[index]
  if (third === 'model') {
    const route = words[index + 1]
    if (route === undefined || !route.includes('/')) return { ok: false, message: REWIND_USAGE }
    const [provider, ...rest] = route.split('/')
    if (provider === undefined || rest.length === 0 || rest.join('/') === '') {
      return { ok: false, message: REWIND_USAGE }
    }
    model = { provider, model: rest.join('/') }
    index += 2
  }
  if (index !== words.length) return { ok: false, message: REWIND_USAGE }
  return { ok: true, request: { stepsBack, tail, model } }
}

export interface CheckpointRequest {
  readonly name: string
  readonly seq?: number
}

/** `/checkpoint <name> [seq]` */
export function parseCheckpoint(rawInput: string): Parse<CheckpointRequest> {
  const words = rawInput
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
  if (words.length === 0 || words.length > 2) return { ok: false, message: CHECKPOINT_USAGE }
  const name = words[0]!
  if (name.length > 64) return { ok: false, message: 'a checkpoint name is at most 64 characters' }
  const rawSeq = words[1]
  if (rawSeq === undefined) return { ok: true, request: { name } }
  if (!/^\d+$/.test(rawSeq)) return { ok: false, message: CHECKPOINT_USAGE }
  return { ok: true, request: { name, seq: Number.parseInt(rawSeq, 10) } }
}

/**
 * Where `/rewind [n]` cuts. `prompts[0]` is the oldest prompt's turn-start seq,
 * `prompts.at(-1)` the newest. The cut is immediately before the chosen turn.
 */
export function rewindBoundary(
  prompts: readonly { readonly turnStartSeq: number }[],
  stepsBack: number,
): number | undefined {
  if (stepsBack <= 0) return undefined
  const index = prompts.length - stepsBack
  if (index < 0) return undefined
  const prompt = prompts[index]
  if (prompt === undefined) return undefined
  return prompt.turnStartSeq > 0 ? prompt.turnStartSeq - 1 : 0
}
