import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionTreeLabel } from '@modenicheng/dsh-session-tree/types'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'

export function eventContent(event: SessionEvent): string {
  const blocks =
    event.type === 'user/message'
      ? event.data.content
      : event.type === 'assistant/message' ||
          event.type === 'tool/result' ||
          event.type === 'system/message'
        ? event.data.message.content
        : undefined
  return (
    blocks
      ?.map((block) => (block.type === 'text' ? block.text : JSON.stringify(block)))
      .join('\n') ?? JSON.stringify(event.data)
  )
}

export function contextUsage(
  session: Session,
  measurement: TokenMeasurement,
  window?: number,
): string {
  const groups = new Map<string, number>()
  for (const { seq, tokens } of measurement.nodes) {
    const event = session.eventAt(seq)
    const category =
      event?.type === 'system/message'
        ? 'System'
        : event?.type === 'tool/result'
          ? 'Tool results'
          : event?.type === 'user/message' && event.surfaceOp !== 'append'
            ? 'Summaries'
            : 'Messages and tool calls'
    groups.set(category, (groups.get(category) ?? 0) + tokens)
  }
  if (measurement.nodes.length === 0) return 'No model context has been recorded.'
  const tokens = measurement.totalTokens
  const capacity =
    window === undefined
      ? 'window unknown'
      : `${window} tokens (${((100 * tokens) / window).toFixed(1)}%)`
  const overhead = Math.max(0, tokens - measurement.surfaceTokens)
  return [
    `Context: ~${tokens} / ${capacity}`,
    `Composition (estimated tokens):`,
    ...[...groups].map(([label, count]) => `- ${label}: ${count}`),
    `- Request overhead and usage adjustment: ${overhead}`,
  ].join('\n')
}

export function timeline(
  session: Session,
  labels: readonly SessionTreeLabel[],
  measurement: TokenMeasurement,
  limit: number,
  verbose: boolean,
): string {
  const active = new Set<number>(session.surface.nodes)
  const events = session.snapshotEvents()
  const replacementSources = new Map<number, number>()
  for (const seq of active) {
    const event = events[seq]
    if (event?.type === 'tool/result') {
      for (const source of event.sourceEventSeqs ?? []) replacementSources.set(source, seq)
    }
  }
  const entries = events.filter(
    (event) =>
      event.type === 'compaction/summary' ||
      event.type === 'turn/start' ||
      (event.type === 'user/message' && event.surfaceOp === 'append') ||
      (verbose && (event.type === 'assistant/message' || event.type === 'tool/result')),
  )
  const checkpoints = labels.map(({ name, seq }) => {
    const replacement = replacementSources.get(seq)
    const phase = /-(start|done|pivot|pause|resume)$/.exec(name)?.[1]
    const position = active.has(seq)
      ? 'active'
      : replacement === undefined
        ? 'archived'
        : `active as seq ${replacement}`
    return `- ${name} @${seq}${phase ? ` [${phase}]` : ''} (${position})`
  })
  const lines = entries.slice(-limit).map((event) => {
    if (event.type === 'turn/start') return `- @${event.seq} turn ${event.data.turn}`
    if (event.type === 'compaction/summary') {
      return `- @${event.seq} compacted ${event.data.shadowedSeqs.length} nodes (~${event.data.shadowedTokenCount} tokens)`
    }
    const original = event.type === 'tool/result' && event.surfaceOp === 'append'
    const state = active.has(event.seq) ? 'active' : 'archived'
    return `- @${event.seq}${original ? ` (t${event.seq})` : ''} ${event.type} [${state}] ${eventContent(event).replace(/\s+/g, ' ').slice(0, 110)}`
  })
  return [
    `Active context ~${measurement.totalTokens} tokens. Current node @${session.surface.nodes.at(-1) ?? 'none'}.`,
    'Checkpoints',
    ...checkpoints,
    'Recent timeline',
    ...(entries.length > limit ? [`- ${entries.length - limit} earlier entries folded`] : []),
    ...lines,
  ].join('\n')
}
