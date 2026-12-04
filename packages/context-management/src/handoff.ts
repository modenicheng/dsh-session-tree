import { randomUUID } from 'node:crypto'
import {
  CompactionId,
  compactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'

export interface Handoff {
  summary: string
  turn: number
  provider: string
  model: string
}

export function handoffRange(session: Session, target: SessionSeq | 'root'): SessionSeq[] {
  const nodes = [...session.surface.nodes]
  const targetIndex = target === 'root' ? -1 : nodes.indexOf(target)
  if (target !== 'root' && targetIndex < 0) {
    throw new Error('The checkpoint is outside the active context. Choose an active seq or root.')
  }
  let startIndex = targetIndex + 1
  if (target === 'root') {
    while (
      session.eventAt(nodes[startIndex] ?? SessionSeq(session.seq))?.type === 'system/message'
    ) {
      startIndex++
    }
  }
  const start = nodes[startIndex]
  const end = nodes.at(-1)
  if (start === undefined || end === undefined)
    throw new Error('No active history follows the target.')
  if (!toolPairingBalancedBefore(session, start) || !toolPairingBalancedAfter(session, end)) {
    throw new Error('Choose a checkpoint at a complete tool-call boundary.')
  }
  return nodes.slice(startIndex)
}

export function applyHandoff(
  session: Session,
  shadowedSeqs: SessionSeq[],
  handoff: Handoff,
  prices: TokenMeasurement['nodes'],
  estimate: (message: UserMessage) => number,
): SessionSeq {
  const start = shadowedSeqs[0]
  const end = shadowedSeqs.at(-1)
  if (start === undefined || end === undefined) throw new Error('No active history to compact.')
  const wanted = new Set(shadowedSeqs)
  const shadowed = prices.filter(({ seq }) => wanted.has(seq))
  const routeTokens = shadowed.reduce((sum, entry) => sum + entry.tokens, 0)
  const shadowedTokenCount = shadowed.reduce((sum, entry) => sum + entry.heuristicTokens, 0)
  const compactionId = CompactionId(randomUUID())
  const summary = [
    {
      type: 'text' as const,
      text: [
        '<context-handoff>',
        handoff.summary.trim(),
        'Continue with the next step in this handoff. Completed tool work is recorded in the session; use context_timeline to recover earlier events.',
        '</context-handoff>',
      ].join('\n'),
    },
  ]
  const message = createUserMessage({
    content: summary,
    source: compactCheckpointSource(compactionId),
  })
  if (estimate(message) >= routeTokens)
    throw new Error('The framed handoff would not reduce the active context.')

  const startSeq = SessionSeq(session.seq)
  const summarySeq = SessionSeq(startSeq + 1)
  const lifecycle = { compactionId, turn: handoff.turn }
  const shadowedRange = { start, end }
  // Commit the native lifecycle and its replacement together so replay never sees half a handoff.
  session.append([
    ['compaction/start', lifecycle],
    [
      'compaction/summary',
      {
        compactionId,
        summary,
        shadowedRange,
        shadowedSeqs,
        shadowedTokenCount,
        provider: handoff.provider,
        model: handoff.model,
      },
    ],
    [
      'user/message',
      message,
      {
        surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
        sourceEventSeqs: [startSeq, summarySeq, ...shadowedSeqs],
      },
    ],
    ['compaction/end', lifecycle],
  ])
  return summarySeq
}
