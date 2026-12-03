/**
 * Model tools over the session tree: `session_tree`, `session_checkpoint` and
 * `session_compact` (PLUGIN-SPLIT T7, FR-A1–A4).
 *
 * Harness facts this file relies on (read from the installed
 * `@deepseek-ai/dsh-tools@0.2.2-rc.5` sources, not guessed):
 * - `ctx.tools.register(defineTool({...}))` returns the disposer that
 *   unregisters the definition. Registration from a profile-level context is
 *   GLOBAL: every agent scope sees it, exactly how `dsh-tool-session-query`
 *   ships its tools;
 * - `execute(args, exec)` receives the calling agent as `exec.agent` — the
 *   authorization subject. Every tool here reads only the caller's own
 *   session and its lineage (FR-A4): none takes a session-id argument, so
 *   cross-session access is impossible by construction, and the fork target
 *   is pinned to `exec.agent.session.id`;
 * - `Agent.session.seq` is the NEXT event position (the last appended event is
 *   `seq - 1`), and `Agent.followup(message)` queues an ordinary turn and
 *   wakes the driver — the only way `start` may start the child, and only
 *   when the row's `allowStart` config says so.
 *
 * `session_compact` creates the branch through `ctx.sessionTreeFork.fork` with
 * `tail: 'discard'` and then appends the model-written `<branch-summary>`
 * message to the child with `branchSummarySource({..., generatedBy: 'model'})`
 * (FR-S4) — the same message path the fork's own summarizer uses (FR-S3), so
 * every reader (the timeline projection, the UI) sees one vocabulary.
 */

import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEventInput, SessionId } from '@deepseek-ai/dsh-session'
import type {
  ForkResult,
  SessionTreeLabel,
  SessionTreeNode,
} from '@modenicheng/dsh-session-tree/types'
import { branchSummarySource, isForkError } from '@modenicheng/dsh-session-tree-fork'

export const name = 'tool-session-tree'

export interface Config {
  /**
   * Whether `session_compact` may start the child with `start` + `prompt`.
   * Off by default: starting an agent is a deployment-level decision (FR-A5
   * keeps it behind a gate).
   */
  allowStart: boolean
  /** Mutation calls (`session_checkpoint` + `session_compact`) allowed per turn. */
  rateLimitPerTurn: number
}

export const Config: Schema<Config> = Schema.object({
  allowStart: Schema.boolean().default(false),
  rateLimitPerTurn: Schema.number().min(1).default(3),
})

/** The live `Agent` face the tools need; `Agent` satisfies it structurally. */
export interface CallerAgent {
  readonly id: string
  readonly session: {
    /** Next event position; the last appended event is `seq - 1`. */
    readonly seq: number
    snapshotEvents(): readonly {
      readonly seq: number
      readonly type: string
      readonly data?: unknown
    }[]
  }
  /** Queue an ordinary follow-up turn and wake the driver. */
  followup(message: unknown): void
}

/** The tree services the tools act on, narrowed to the members they use. */
export interface ToolDeps {
  readonly sessionTree: {
    lineage(sessionId: string): readonly string[]
    children(sessionId: string): readonly SessionTreeNode[]
    labels(sessionId: string): readonly SessionTreeLabel[]
    setLabel(sessionId: string, seq: number, name: string | undefined): Promise<void>
  }
  readonly sessionTreeFork: {
    fork(
      request: {
        readonly sessionId: string
        readonly boundary: { readonly kind: 'exact'; readonly seq: number }
        readonly tail: 'discard'
        readonly reason?: 'agent-compact'
        readonly label?: string
      },
      signal?: AbortSignal,
    ): Promise<ForkResult>
  }
  readonly agents: {
    /** The live child agent, with the session append the summary rides and the follow-up that may start it. */
    get(sessionId: string):
      | {
          followup(message: unknown): void
          session: { append(events: readonly unknown[]): readonly unknown[] }
        }
      | undefined
  }
}

/** Common tool output: one text block with everything the model reads. */
const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/**
 * The one fact every description repeats (FR-A2/A3): these tools create
 * branch sessions; the agent's own session never switches.
 */
const SESSION_SHAPE =
  'Branching creates a NEW child session; this session stays where it is and ' +
  'you cannot switch the conversation to another session.'

const TREE_DESCRIPTION =
  `Show this conversation's session tree: the ancestor chain from its root, ` +
  `the direct child branches with their cut positions, and the named checkpoints. ` +
  `Use it to see where branches exist before creating another one. ${SESSION_SHAPE}`

const CHECKPOINT_DESCRIPTION =
  `Name one position of THIS conversation (a checkpoint) so a later ` +
  `session_compact can target it by name. The position defaults to the latest ` +
  `tool result or assistant message. ${SESSION_SHAPE}`

const COMPACT_DESCRIPTION =
  `Compact this conversation: cut it at ` +
  '`target` (a checkpoint name, an event seq, or "root" for the first event), ' +
  'create a child branch that inherits the conversation up to the cut, and ' +
  "inject the `summary` you wrote as the child's `<branch-summary>` context. " +
  'The abandoned tail stays readable in the parent. With `start` and `prompt` ' +
  `the child also starts with that prompt, but only when the deployment allows it. ` +
  `${SESSION_SHAPE}`

const TIMELINE_POINTER =
  "Use session_timeline to see this conversation's compacted and pruned regions."

/**
 * Register the three tools inside one effect, so the plugin's teardown
 * unregisters exactly these definitions. Kept as a plain function over narrow
 * ports so tests can drive it without a harness runtime.
 */
export function registerTools(
  ctx: Context,
  deps: ToolDeps,
  options: { allowStart: boolean; rateLimitPerTurn: number },
): void {
  const limits = createRateLimiter(options.rateLimitPerTurn)

  ctx.effect(() => {
    const definitions: ToolDefinition[] = [
      defineTool({
        name: 'session_tree',
        description: TREE_DESCRIPTION,
        parameters: {},
        output: TEXT_OUTPUT,
        isConcurrencySafe: () => true,
        execute: (_args, exec) => runTree(requireCaller(exec), deps),
      }),
      defineTool({
        name: 'session_checkpoint',
        description: CHECKPOINT_DESCRIPTION,
        parameters: {
          name: {
            type: 'string',
            required: true,
            description:
              "Checkpoint name; unique among this conversation's checkpoints, at most 64 characters.",
          },
          seq: {
            type: 'integer',
            description: 'Event seq to mark. Omit for the latest tool result or assistant message.',
          },
        },
        output: TEXT_OUTPUT,
        isConcurrencySafe: () => true,
        execute: (args, exec) => {
          const caller = requireCaller(exec)
          return runCheckpoint(
            caller,
            deps,
            String(args.name),
            typeof args.seq === 'number' ? args.seq : undefined,
          )
        },
      }),
      defineTool({
        name: 'session_compact',
        description: COMPACT_DESCRIPTION,
        parameters: {
          target: {
            type: 'string',
            required: true,
            description:
              'Cut point: a checkpoint name, an event seq written as digits, or "root" for the conversation\'s first event.',
          },
          summary: {
            type: 'string',
            required: true,
            description:
              'The summary text you wrote for the abandoned tail; the child receives it as its branch-summary context.',
          },
          backup_checkpoint: {
            type: 'string',
            description:
              'Name a checkpoint at the cut position in this conversation before branching.',
          },
          tail: {
            type: 'string',
            enum: ['discard'],
            description:
              'Only "discard" is supported: your `summary` replaces the tail\'s generated summary.',
          },
          start: {
            type: 'boolean',
            description:
              "Also start the child with `prompt`. Requires the deployment's allowStart.",
          },
          prompt: {
            type: 'string',
            description: 'First prompt for the child when `start` is true.',
          },
        },
        output: TEXT_OUTPUT,
        execute: (args, exec) => {
          const caller = requireCaller(exec)
          return runCompact(caller, deps, options, limits, exec.signal, {
            target: String(args.target),
            summary: String(args.summary),
            backupCheckpoint:
              typeof args.backup_checkpoint === 'string' ? args.backup_checkpoint : undefined,
            start: args.start === true,
            prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
          })
        },
      }),
    ]
    const disposers = definitions.map((definition) => ctx.tools.register(definition))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'tool-session-tree: session_tree / session_checkpoint / session_compact')
}

/** One compact call's parsed arguments. */
export interface CompactRequest {
  readonly target: string
  readonly summary: string
  readonly backupCheckpoint?: string
  readonly start: boolean
  readonly prompt?: string
}

/** Per-session one-slot rate limiter: the current turn's mutation count. */
export interface RateLimiter {
  /** Consume one slot; returns the denial text when the turn's budget is spent. */
  take(caller: CallerAgent): string | undefined
}

export function createRateLimiter(perTurn: number): RateLimiter {
  const current = new Map<string, { turn: number; count: number }>()
  return {
    take(caller) {
      const turn = currentTurnOf(caller)
      const existing = current.get(caller.id)
      const count = existing !== undefined && existing.turn === turn ? existing.count : 0
      if (count >= perTurn) {
        return `rate limit: at most ${String(perTurn)} session-tree mutation call(s) per turn`
      }
      current.set(caller.id, { turn, count: count + 1 })
      return undefined
    },
  }
}

/** The number of the conversation's open or last turn; 0 before the first. */
export function currentTurnOf(caller: CallerAgent): number {
  const events = caller.session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const record = events[index]
    if (record?.type !== 'turn/start') continue
    const turn = (record.data as { turn?: unknown } | undefined)?.turn
    if (typeof turn === 'number') return turn
  }
  return 0
}

/** FR-L2: the default checkpoint position is the latest tool result or assistant message. */
export function latestResultSeq(
  events: readonly { readonly seq: number; readonly type: string }[],
): number | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const type = events[index]?.type
    if (type === 'tool/result' || type === 'assistant/message') return events[index]?.seq
  }
  return undefined
}

/** `session_tree` — the caller's ancestors, direct children and checkpoints. */
export async function runTree(caller: CallerAgent, deps: ToolDeps): Promise<string> {
  const sessionId = caller.id
  const lineage = deps.sessionTree.lineage(sessionId)
  const children = deps.sessionTree.children(sessionId)
  const turn = currentTurnOf(caller)
  const lines: string[] = [`session tree of ${sessionId} (current turn ${String(turn)})`]

  lines.push('lineage (root → here):')
  for (const [depth, ancestor] of lineage.entries()) {
    const labels = deps.sessionTree.labels(ancestor)
    const label = labels.at(-1)
    lines.push(
      `${'  '.repeat(depth + 1)}- ${ancestor}` +
        (label === undefined ? '' : ` [${label.name} @seq ${String(label.seq)}]`),
    )
  }

  if (children.length === 0) {
    lines.push('children: none')
  } else {
    lines.push('children (oldest first):')
    for (const child of children) {
      lines.push(childLine(child, 1))
    }
  }

  const own = deps.sessionTree.labels(sessionId)
  if (own.length > 0) {
    lines.push('checkpoints:')
    for (const label of own) {
      lines.push(`  ● ${label.name} @seq ${String(label.seq)}`)
    }
  }
  lines.push(TIMELINE_POINTER)
  return lines.join('\n')
}

function childLine(child: SessionTreeNode, depth: number): string {
  const cut = child.atSeq === undefined ? '' : ` cut @seq ${String(child.atSeq)}`
  const flags: string[] = [child.reason]
  if (child.orphan) flags.push('orphan')
  if (!child.sourceRecorded) flags.push('unrecorded')
  return `${'  '.repeat(depth + 1)}- ${child.sessionId} [${flags.join(', ')}]${cut}`
}

/** `session_checkpoint` — name one position of the caller's conversation. */
export async function runCheckpoint(
  caller: CallerAgent,
  deps: ToolDeps,
  name: string,
  seq?: number,
): Promise<string> {
  const position = seq ?? latestResultSeq(caller.session.snapshotEvents()) ?? caller.session.seq - 1
  if (position < 0) return 'error: this conversation has no appended event to mark yet'
  try {
    await deps.sessionTree.setLabel(caller.id, position, name)
  } catch (error: unknown) {
    return `error: ${error instanceof Error ? error.message : String(error)}`
  }
  return `checkpoint ${name} @ seq ${String(position)}`
}

/** `session_compact` — branch at `target`, inject the model-written summary. */
export async function runCompact(
  caller: CallerAgent,
  deps: ToolDeps,
  options: { allowStart: boolean; rateLimitPerTurn: number },
  limits: RateLimiter,
  signal: AbortSignal | undefined,
  request: CompactRequest,
): Promise<string> {
  const callerId = caller.id
  const parentLastSeq = caller.session.seq - 1
  if (parentLastSeq < 0) return 'error: this conversation has no events to compact'

  const denial = limits.take(caller)
  if (denial !== undefined) return `error: ${denial}`

  if (request.start && !options.allowStart) {
    return 'error: starting the child is disabled by the deployment (allowStart=false); the child would be created but not started, so omit `start` and let the user open it'
  }
  if (request.start && (request.prompt === undefined || request.prompt.trim() === '')) {
    return 'error: `start` requires a non-empty `prompt`'
  }

  const resolved = resolveCompactTarget(request.target, deps.sessionTree.labels(callerId))
  if (!resolved.ok) return `error: ${resolved.message}`

  const cut = resolved.seq
  if (cut >= parentLastSeq) {
    return `error: target seq ${String(cut)} is at or after the last event (${String(parentLastSeq)}); there is no tail to compact`
  }

  let outcome: ForkResult
  try {
    outcome = await deps.sessionTreeFork.fork(
      {
        sessionId: callerId,
        boundary: { kind: 'exact', seq: cut },
        tail: 'discard',
        reason: 'agent-compact',
        ...(request.backupCheckpoint === undefined ? {} : { label: request.backupCheckpoint }),
      },
      signal,
    )
  } catch (error: unknown) {
    if (isForkError(error)) return `error: ${error.message}`
    throw error
  }

  // Inject the model-written summary through the fork's own message path
  // (FR-S4): the same `user/message` + `branchSummarySource` vocabulary the
  // LLM summarizer uses, so every reader sees one shape.
  let injected = false
  const child = deps.agents.get(outcome.childSessionId)
  if (child !== undefined) {
    const message = createUserMessage({
      content: [{ type: 'text', text: `<branch-summary>\n${request.summary}\n</branch-summary>` }],
      source: branchSummarySource({
        fromSessionId: callerId,
        fromSeq: cut + 1,
        toSeq: parentLastSeq,
        generatedBy: 'model',
      }),
    })
    child.session.append([
      ['user/message', message, { surfaceOp: 'append' }] satisfies SessionEventInput,
    ])
    injected = true
  }

  const started =
    request.start && child !== undefined
      ? (child.followup(
          createUserMessage({
            content: [{ type: 'text', text: request.prompt ?? '' }],
            source: { kind: 'user' },
          }),
        ),
        true)
      : false

  const abandoned = parentLastSeq - cut
  return [
    `compacted into ${outcome.childSessionId}`,
    `cut at seq ${String(outcome.atSeq)}; abandoned ${String(abandoned)} event(s) replaced by your summary`,
    injected
      ? 'branch-summary injected into the child'
      : 'warning: child was not live; the summary could not be injected',
    started
      ? 'child started with your prompt'
      : 'child is created but not started; the user decides when to open it',
  ].join('\n')
}

/** Resolve `target`: checkpoint name, digit seq, or `root`. */
export function resolveCompactTarget(
  target: string,
  labels: readonly SessionTreeLabel[],
): { ok: true; seq: number } | { ok: false; message: string } {
  const trimmed = target.trim()
  if (trimmed.toLowerCase() === 'root') {
    return { ok: true, seq: 0 }
  }
  if (/^\d+$/.test(trimmed)) {
    const seq = Number.parseInt(trimmed, 10)
    return { ok: true, seq }
  }
  const label = labels.find((candidate) => candidate.name === trimmed)
  if (label !== undefined) return { ok: true, seq: label.seq }
  return {
    ok: false,
    message: `target "${trimmed}" is not a checkpoint name of this conversation, a digit seq, or "root"`,
  }
}

/** The tool authorization subject (FR-A4): `exec.agent`, always required. */
export function requireCaller(exec: { readonly agent?: unknown }): CallerAgent {
  const agent = exec.agent as CallerAgent | undefined
  if (agent === undefined || typeof agent.id !== 'string' || agent.session === undefined) {
    throw new Error('session-tree tools require an agent-bound caller')
  }
  return agent
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolSessionTree: ToolSessionTreeService
  }
}

/**
 * Registers the session-tree model tools for the composed profile. The tools
 * are GLOBAL registrations on `ctx.tools` (the profile context is not an
 * agent scope); the calling agent arrives per call as `exec.agent` and every
 * tool reads only its own session and lineage.
 */
export class ToolSessionTreeService extends Service {
  static inject = ['tools', 'sessionTree', 'sessionTreeFork', 'agents']
  /** Read by the Loader off the default-export class to validate the row's config. */
  static Config = Config

  constructor(
    ctx: Context,
    public readonly config: Config,
  ) {
    super(ctx, 'toolSessionTree')
    registerTools(
      ctx,
      {
        sessionTree: ctx.sessionTree,
        sessionTreeFork: ctx.sessionTreeFork,
        agents: {
          get: (sessionId: string) => {
            const agent: Agent | undefined = ctx.agents.get(sessionId as SessionId)
            if (agent === undefined) return undefined
            return {
              followup: (message: unknown) => agent.followup(message as never),
              session: {
                append: (events: readonly unknown[]) => agent.session.append(events as never),
              },
            }
          },
        },
      },
      config,
    )
  }
}

export default ToolSessionTreeService
