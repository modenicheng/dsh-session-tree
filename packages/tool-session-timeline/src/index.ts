/**
 * `session_timeline` — the model-facing conversation timeline (PLUGIN-SPLIT
 * T11, FR-A6).
 *
 * Structure comes from the `sessionTimeline` projection unit (T6) through
 * `ctx.sessionProjections.snapshot(agent.session, ['sessionTimeline'])` — the
 * tool never folds events itself. Labels and sibling cut points come from
 * `ctx.sessionTree` (optional: without it, `scope: 'tree'` degrades to
 * `'lineage'`). Original text — including events a compaction or prune
 * shadowed — comes from `ctx.sessionQuery.readEvent`, because shadowed
 * originals remain in the log; `expandCallId` resolves through a log scan for
 * the matching `tool/call`/`tool/result` pair.
 *
 * Authorization (FR-A4): the timeline reads the caller's own session by
 * construction. `scope: 'tree'` adds sibling cut points, and every sibling is
 * admitted with `dsh-tool-session-query`'s rule — same caller cwd, resolved
 * through `ctx.sessionQuery.filterSessions` — before its line is rendered;
 * sessions that fail the check are omitted. Without `ctx.sessionQuery` the
 * scope degrades to `'lineage'`.
 */

import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionTimelineView } from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTreeLabel } from '@modenicheng/dsh-session-tree/types'

import {
  callIdOf,
  renderExpandedEvent,
  renderTimeline,
  type ExpandedEvent,
  type SiblingLine,
} from './render.ts'

export const name = 'tool-session-timeline'

export interface Config {
  /** Upper bound on rendered segments per call. */
  maxSegments: number
  /** Show tool names where the log was read (expand). */
  showToolNames: boolean
  /** Pass-through: the projection row decides whether estimates are on the wire. */
  estimateTokens: boolean
}

export const Config: Schema<Config> = Schema.object({
  maxSegments: Schema.number().min(1).default(80),
  showToolNames: Schema.boolean().default(true),
  estimateTokens: Schema.boolean().default(false),
})

/** The caller agent face the tool needs; `Agent` satisfies it structurally. */
export interface TimelineCaller {
  readonly id: string
  readonly session: Parameters<SessionProjectionsFace['snapshot']>[0]
}

/** The projection read the tool structures itself on. */
export interface SessionProjectionsFace {
  snapshot(
    session: unknown,
    keys?: readonly string[],
  ): { readonly asOfSeq: number; readonly values: Readonly<Record<string, unknown>> }
}

/** The optional tree registry face. */
export interface SessionTreeFace {
  lineage(sessionId: string): readonly string[]
  children(sessionId: string): readonly { readonly sessionId: string; readonly atSeq?: number }[]
  labels(sessionId: string): readonly SessionTreeLabel[]
}

/** The optional query face: authorization, titles and original events. */
export interface SessionQueryFace {
  filterSessions(
    filters: readonly {
      kind: 'id' | 'cwd'
      values: readonly (string | null)[]
    }[],
    signal?: AbortSignal,
  ): Promise<{ readonly header: { readonly id: string; readonly cwd?: string } }[]>
  readTitle(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<{ readonly title: string } | undefined>
  readEvent(
    request: { readonly sessionId: string; readonly seq: number },
    signal?: AbortSignal,
  ): Promise<{ readonly target: ExpandedEvent }>
  observeSession(
    sessionId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly events: readonly ExpandedEvent[] }>
}

/** Narrow the harness services the tool touches; every one degrades when absent. */
export interface TimelineDeps {
  readonly sessionProjections: SessionProjectionsFace
  readonly sessionTree: SessionTreeFace | undefined
  readonly sessionQuery: SessionQueryFace | undefined
  readonly config: Config
}

const TIMELINE_DESCRIPTION =
  'Show the structure of THIS conversation: its turns with prompts and tool-result ' +
  'volume, compaction markers, injected branch summaries, checkpoints, and (with ' +
  'scope "tree") the sibling branches cut from the same lineage. Compacted and ' +
  'pruned originals are still in the log; use expandSeq or expandCallId to read ' +
  'one full original event. This tool reads history; it cannot create branches.'

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** One timeline call's parsed arguments. */
export interface TimelineRequest {
  readonly verbose?: boolean
  readonly expandSeq?: number
  readonly expandCallId?: string
  readonly scope: 'lineage' | 'tree'
  readonly limit?: number
}

/**
 * Register the one tool inside an effect, so the plugin's teardown
 * unregisters exactly this definition.
 */
export function registerTimelineTool(ctx: Context, deps: TimelineDeps): void {
  ctx.effect(() => {
    const definition: ToolDefinition = defineTool({
      name: 'session_timeline',
      description: TIMELINE_DESCRIPTION,
      parameters: {
        verbose: {
          type: 'boolean',
          description: 'Include per-turn pruned seq listings and cut ranges. Off by default.',
        },
        expandSeq: {
          type: 'integer',
          description:
            'Expand exactly one seq to its full original event — the way back into compacted or pruned content.',
        },
        expandCallId: {
          type: 'string',
          description: 'Like expandSeq, but addressing a tool call by its callId.',
        },
        scope: {
          type: 'string',
          enum: ['lineage', 'tree'],
          description:
            '"tree" adds sibling branches\' cut points and titles; "lineage" shows this session only.',
        },
        limit: {
          type: 'integer',
          description: "Max segments to render; defaults to the deployment's maxSegments.",
        },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      execute: (args, exec) => {
        const agent = exec.agent as Agent | undefined
        if (agent === undefined) {
          throw new Error('session_timeline requires an agent-bound caller')
        }
        return runTimeline(
          agent as TimelineCaller,
          deps,
          {
            verbose: args.verbose === true,
            expandSeq: typeof args.expandSeq === 'number' ? args.expandSeq : undefined,
            expandCallId: typeof args.expandCallId === 'string' ? args.expandCallId : undefined,
            scope: args.scope === 'tree' ? 'tree' : 'lineage',
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          },
          exec.signal,
        )
      },
    })
    return ctx.tools.register(definition)
  }, 'tool-session-timeline: session_timeline')
}

/** One session_timeline call, over narrow deps. */
export async function runTimeline(
  caller: TimelineCaller,
  deps: TimelineDeps,
  request: TimelineRequest,
  signal?: AbortSignal,
): Promise<string> {
  const sessionId = caller.id

  if (request.expandSeq !== undefined || request.expandCallId !== undefined) {
    return expand(caller, deps, request, signal)
  }

  const snapshot = deps.sessionProjections.snapshot(caller.session, ['sessionTimeline'])
  const view = snapshot.values.sessionTimeline as SessionTimelineView | undefined
  if (view === undefined) {
    return 'error: the sessionTimeline projection is not registered in this profile; install @modenicheng/dsh-session-tree-projection'
  }

  const labels = collectLabels(deps, sessionId)
  const siblings = request.scope === 'tree' ? await collectSiblings(caller, deps, signal) : []

  return renderTimeline({
    sessionId,
    view,
    labels,
    siblings,
    options: {
      maxSegments: request.limit ?? deps.config.maxSegments,
      showToolNames: deps.config.showToolNames,
      verbose: request.verbose === true,
    },
  })
}

/** Expand one target to the full original event. */
async function expand(
  caller: TimelineCaller,
  deps: TimelineDeps,
  request: TimelineRequest,
  signal?: AbortSignal,
): Promise<string> {
  const query = deps.sessionQuery
  if (query === undefined) {
    return 'error: expanding requires ctx.sessionQuery, which this profile does not provide'
  }
  let seq = request.expandSeq
  if (seq === undefined && request.expandCallId !== undefined) {
    seq = await seqOfCallId(caller.id, request.expandCallId, query, signal)
  }
  if (seq === undefined || !Number.isSafeInteger(seq) || seq < 0) {
    return 'error: expand needs an expandSeq, or an expandCallId that matches a logged tool call'
  }
  try {
    const window = await query.readEvent({ sessionId: caller.id, seq }, signal)
    const toolName = deps.config.showToolNames
      ? await nameOfCallId(caller.id, window.target, query, signal)
      : undefined
    return renderExpandedEvent(window.target, toolName)
  } catch (error: unknown) {
    return `error: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** Resolve a callId to the seq of its `tool/result` by scanning the log. */
async function seqOfCallId(
  sessionId: string,
  callId: string,
  query: SessionQueryFace,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const observed = await query.observeSession(sessionId, { signal })
  for (let index = observed.events.length - 1; index >= 0; index -= 1) {
    const event = observed.events[index]
    if (event !== undefined && callIdOf(event) === callId && event.type === 'tool/result') {
      return event.seq
    }
  }
  // A callId may also name the request side; return the call event's seq so
  // the caller still gets a full original read.
  for (const event of observed.events) {
    if (event !== undefined && callIdOf(event) === callId && event.type === 'tool/call') {
      return event.seq
    }
  }
  return undefined
}

/** The tool name that belongs to an expanded event, when the log pairs one. */
async function nameOfCallId(
  sessionId: string,
  event: ExpandedEvent,
  query: SessionQueryFace,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const callId = callIdOf(event)
  if (callId === undefined || event.type !== 'tool/result') return undefined
  const observed = await query.observeSession(sessionId, { signal })
  for (let index = observed.events.length - 1; index >= 0; index -= 1) {
    const candidate = observed.events[index]
    if (candidate?.type !== 'tool/call') continue
    if (callIdOf(candidate) === callId) {
      return (candidate.data as { name?: unknown } | undefined)?.name as string | undefined
    }
  }
  return undefined
}

/** Labels of the caller's lineage, oldest first. */
function collectLabels(deps: TimelineDeps, sessionId: string): readonly SessionTreeLabel[] {
  const tree = deps.sessionTree
  if (tree === undefined) return []
  const out: SessionTreeLabel[] = []
  for (const ancestor of tree.lineage(sessionId)) {
    out.push(...tree.labels(ancestor))
  }
  return out.sort((a, b) => a.seq - b.seq)
}

/**
 * Sibling branches of the caller's lineage: for each ancestor, the other
 * children cut from it. Every sibling is admitted with the session-query cwd
 * rule (FR-A4) and titled when the query can read one; unauthorized or
 * unreadable siblings are omitted.
 */
async function collectSiblings(
  caller: TimelineCaller,
  deps: TimelineDeps,
  signal?: AbortSignal,
): Promise<readonly SiblingLine[]> {
  const tree = deps.sessionTree
  const query = deps.sessionQuery
  if (tree === undefined) return []
  const lineage = tree.lineage(caller.id)
  const ownPath = new Set(lineage)
  const candidates: { sessionId: string; atSeq?: number }[] = []
  for (const ancestor of lineage) {
    for (const child of tree.children(ancestor)) {
      if (ownPath.has(child.sessionId)) continue
      candidates.push({ sessionId: child.sessionId, atSeq: child.atSeq })
    }
  }
  if (candidates.length === 0) return []
  if (query === undefined) return []

  // dsh-tool-session-query's authorization rule: caller cwd, id-set filter.
  const cwd = (caller.session as unknown as { header?: { cwd?: string } }).header?.cwd
  if (cwd === undefined) return []
  let admitted: ReadonlySet<string>
  try {
    const records = await query.filterSessions(
      [
        { kind: 'id', values: candidates.map((candidate) => candidate.sessionId) },
        { kind: 'cwd', values: [cwd] },
      ],
      signal,
    )
    admitted = new Set(records.map((record) => record.header.id))
  } catch {
    return []
  }

  const lines: SiblingLine[] = []
  for (const candidate of candidates) {
    if (!admitted.has(candidate.sessionId)) continue
    let title: string | undefined
    try {
      title = (await query.readTitle(candidate.sessionId, signal))?.title
    } catch {
      title = undefined
    }
    lines.push({ ...candidate, ...(title === undefined ? {} : { title }) })
  }
  return lines
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolSessionTimeline: ToolSessionTimelineService
  }
}

/**
 * Registers the `session_timeline` tool for the composed profile. Global
 * registration on `ctx.tools`, visible to every agent scope; the projection
 * unit must be registered by `dsh-session-tree-projection` for the tool to
 * answer with content.
 */
export class ToolSessionTimelineService extends Service {
  static inject = ['tools', 'sessionProjections']
  /** Read by the Loader off the default-export class to validate the row's config. */
  static Config = Config

  constructor(
    ctx: Context,
    public readonly config: Config,
  ) {
    super(ctx, 'toolSessionTimeline')
    registerTimelineTool(ctx, {
      // Narrowed port: the tool reads snapshots with one key; the registry's
      // richer `ProjectionKeySelection` is intentionally hidden behind this face.
      sessionProjections: ctx.sessionProjections as unknown as SessionProjectionsFace,
      sessionTree: ctx.get('sessionTree') as SessionTreeFace | undefined,
      sessionQuery: ctx.get('sessionQuery') as SessionQueryFace | undefined,
      config,
    })
  }
}

export default ToolSessionTimelineService
