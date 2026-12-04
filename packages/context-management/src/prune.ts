import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { Message } from '@deepseek-ai/dsh-llm'
import {
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionEventInput,
} from '@deepseek-ai/dsh-session'

export type Batching = 'turn' | 'agent-message'
type ToolEvent = SessionEvent<'tool/result'>

export interface ToolOutput {
  event: ToolEvent
  name: string
  args: string
  text: string
}

const contextTools = new Set([
  'context_checkpoint',
  'context_timeline',
  'context_compact',
  'context_tree_query',
  'context_prune',
  'session_checkpoint',
  'session_timeline',
  'session_compact',
  'session_tree',
])

function stepKey(turn: number, step: number): string {
  return `${turn}/${step}`
}

export function collectBatches(
  session: Session,
  batching: Batching,
  attempted: ReadonlySet<number>,
): ToolOutput[][] {
  const events = session.snapshotEvents()
  const closed = new Set<string>()
  const calls = new Map<string, SessionEvent<'tool/call'>>()
  for (const event of events) {
    if (event.type === 'step/end') closed.add(stepKey(event.data.turn, event.data.step))
    if (event.type === 'tool/call') calls.set(event.data.callId, event)
  }
  const groups = new Map<string, ToolOutput[]>()
  for (const seq of session.surface.nodes) {
    const event = events[seq]
    if (event?.type !== 'tool/result' || event.surfaceOp !== 'append' || attempted.has(seq))
      continue
    const { turn, step, message } = event.data
    const key = stepKey(turn, step)
    if (!closed.has(key)) continue
    const call = calls.get(message.toolCallId)
    if (call === undefined || contextTools.has(call.data.name)) continue
    // Keep non-text data in the model context so pruning cannot remove visual evidence.
    if (message.content.some((block) => block.type !== 'text')) continue
    const text = message.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
    if (text.trim() === '') continue
    const group = batching === 'turn' ? key : String(turn)
    const output = { event, name: call.data.name, args: call.data.arguments, text }
    const existing = groups.get(group)
    if (existing === undefined) groups.set(group, [output])
    else existing.push(output)
  }
  return [...groups.values()]
}

export function commitPrune(
  session: Session,
  batch: readonly ToolOutput[],
  summary: string,
  estimate: (message: Message) => number,
): boolean {
  if (batch.length === 0 || summary.trim() === '') return false
  const refs = batch.map(({ event }) => `t${event.seq}`)
  const active = new Set(session.surface.nodes)
  const inputs: SessionEventInput[] = []
  let savings = 0
  for (const [index, { event }] of batch.entries()) {
    if (!active.has(event.seq))
      throw new Error('The tool batch changed while it was being summarized.')
    const previous = event.data.message
    const ref = refs[index]
    const text =
      index === 0
        ? `[Tool batch summary]\n${summary.trim()}\nOriginals: ${refs.join(', ')}. Use context_tree_query with these refs.`
        : `[Summarized in ${refs[0]}. Original: ${ref}.]`
    const message = { ...previous, content: [{ type: 'text' as const, text }] }
    const shadowedTokenCount = estimate(previous)
    savings += shadowedTokenCount - estimate(message)
    const shadowedRange: CompactionResult['shadowedRange'] = { start: event.seq, end: event.seq }
    inputs.push(
      ['compaction/prune', { shadowedRange, shadowedSeqs: [event.seq], shadowedTokenCount }],
      [
        'tool/result',
        { ...event.data, message },
        {
          surfaceOp: { op: 'replace', startSeq: event.seq, endSeq: event.seq },
          sourceEventSeqs: [event.seq],
        },
      ],
    )
  }
  if (savings <= 0) return false
  // Apply all references and replacements together, including their shadow prices.
  session.append(inputs)
  return true
}

export function readOriginal(session: Session, ref: string): string {
  const seq = /^t\d+$/.test(ref) ? Number(ref.slice(1)) : NaN
  if (!Number.isSafeInteger(seq)) throw new Error(`Invalid tool reference ${ref}.`)
  const event = session.eventAt(SessionSeq(seq))
  if (event?.type !== 'tool/result' || event.surfaceOp !== 'append') {
    throw new Error(`Tool reference ${ref} was not found in this session.`)
  }
  return event.data.message.content
    .map((block) => (block.type === 'text' ? block.text : JSON.stringify(block)))
    .join('\n')
}
