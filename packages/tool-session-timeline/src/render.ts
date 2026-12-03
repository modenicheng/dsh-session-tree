/**
 * Pure text rendering for the `session_timeline` tool (FR-A6).
 *
 * The tool hands over the projection view, the caller's labels, the sibling
 * cut points, and (for one expand target) the original log event; this module
 * turns them into the compact text the model reads. No harness imports, no
 * truncation policy of its own — output volume is the spill policy's business,
 * exactly like `dsh-tool-session-query`.
 */

import type {
  SessionTimelineSegment,
  SessionTimelineView,
} from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTreeLabel } from '@modenicheng/dsh-session-tree/types'

/** Render-time options, closed over from the row config and the call args. */
export interface RenderOptions {
  /** Upper bound on rendered segments; older ones collapse into one note. */
  readonly maxSegments: number
  /**
   * Show tool names in verbose listings. The compact projection view carries
   * only volume, so names appear only where the log was read (expand).
   */
  readonly showToolNames: boolean
  /** Add the per-turn seq-range suffix and expand-pointer detail lines. */
  readonly verbose: boolean
}

/** One sibling branch: id, cut position and optional resolved title. */
export interface SiblingLine {
  readonly sessionId: string
  readonly atSeq?: number
  readonly title?: string
}

/** The full render input for one timeline call. */
export interface TimelineRenderInput {
  readonly sessionId: string
  readonly view: SessionTimelineView
  readonly labels: readonly SessionTreeLabel[]
  readonly siblings: readonly SiblingLine[]
  readonly options: RenderOptions
}

/** The original event an expand target resolved to; the fold never truncates it. */
export interface ExpandedEvent {
  readonly seq: number
  readonly type: string
  readonly data: unknown
}

/** Render the whole timeline. */
export function renderTimeline(input: TimelineRenderInput): string {
  const { sessionId, view, labels, siblings, options } = input
  const segments = view.segments
  const lines: string[] = [
    `timeline of ${sessionId} — head seq ${String(view.headSeq)}, ${String(segments.length)} segment(s)`,
  ]
  const overflow = segments.length - options.maxSegments
  const shown = overflow > 0 ? segments.slice(overflow) : segments
  if (overflow > 0) {
    lines.push(
      `(oldest ${String(overflow)} segment(s) omitted; narrow the question or raise maxSegments)`,
    )
  }
  for (const segment of shown) {
    lines.push(segmentLine(segment, options.verbose))
  }
  for (const label of labels) {
    lines.push(`● label: ${label.name} @seq ${String(label.seq)}`)
  }
  for (const sibling of siblings) {
    const title = sibling.title ?? sibling.sessionId
    const cut = sibling.atSeq === undefined ? '' : ` cut @seq ${String(sibling.atSeq)}`
    lines.push(`⇄ sibling: ${title}${cut}`)
  }
  if (shown.length === 0 && labels.length === 0 && siblings.length === 0) {
    lines.push('(no segments yet — the conversation has not completed a turn)')
  }
  return lines.join('\n')
}

function segmentLine(segment: SessionTimelineSegment, verbose: boolean): string {
  switch (segment.kind) {
    case 'turn': {
      const size =
        segment.estimatedTokens === undefined
          ? `~${formatChars(segment.toolResultChars)} chars of tool results`
          : `~${formatChars(segment.toolResultChars)} chars ≈${String(segment.estimatedTokens)} tok`
      const prompt =
        segment.userTextHead === undefined ? '' : ` · prompt: "${segment.userTextHead}"`
      const range =
        verbose && segment.toSeq >= 0
          ? ` [seq ${String(segment.fromSeq)}–${String(segment.toSeq)}]`
          : ''
      const head = `#turn ${String(segment.turn)} [user→assistant] ${size}${prompt}${range}`
      const pruned = (segment.prunedSeqs ?? []).map(
        (seq) => `  ▸ pruned: seq ${String(seq)} (use expandSeq=${String(seq)})`,
      )
      return [head, ...pruned].join('\n')
    }
    case 'compaction':
      return `▣ compaction @seq ${String(segment.fromSeq)} (shadowed ${String(segment.shadowedCount)} nodes)`
    case 'branch-summary':
      return `▤ branch-summary (${segment.generatedBy}) @seq ${String(segment.fromSeq)}`
  }
}

/** Render the full original event one expand target resolved to. */
export function renderExpandedEvent(event: ExpandedEvent, toolName?: string): string {
  const name = toolName === undefined ? '' : ` (${toolName})`
  const header = `original event seq ${String(event.seq)} — ${event.type}${name}`
  const text = eventText(event.type, event.data)
  if (text === '') return `${header}\n(no text content; see the structured event in the log)`
  return `${header}\n${text}`
}

/** Find one event's callId, for matching an expandCallId request. */
export function callIdOf(event: ExpandedEvent): string | undefined {
  const data = event.data as { callId?: unknown; message?: { toolCallId?: unknown } } | undefined
  if (typeof data?.callId === 'string') return data.callId
  if (typeof data?.message?.toolCallId === 'string') return data.message.toolCallId
  return undefined
}

/**
 * Model-visible text of a logged message event. Where the blocks live depends
 * on the event (`dsh-session` `SessionEventMap`): a `user/message` event's
 * `data` is the `UserMessage` itself (`data.content`); `assistant/message`
 * and `tool/result` wrap theirs beside `turn`/`step` (`data.message.content`).
 */
export function eventText(type: string, data: unknown): string {
  const record = data as { content?: unknown; message?: { content?: unknown } } | undefined
  const content = type === 'user/message' ? record?.content : record?.message?.content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (
      typeof block === 'object' &&
      block !== null &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      const piece = (block as { text: string }).text
      text = text === '' ? piece : `${text}\n${piece}`
    }
  }
  return text
}

/** ~12.3k style formatting. */
export function formatChars(chars: number): string {
  if (chars < 1000) return String(chars)
  if (chars < 1_000_000) return `${(chars / 1000).toFixed(1)}k`
  return `${(chars / 1_000_000).toFixed(1)}m`
}
