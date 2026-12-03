/**
 * `ctx.sessionTreeFork` — the one place a branch is created.
 *
 * The command line, the Client dialog and (from M2) the model tools all call
 * this service, so they share one implementation of the boundary rules, the
 * tail policy, and the lineage it records.
 *
 * Two layers live here:
 *
 * - `harnessSeams(ctx)` builds the `ForkSeams` from the real harness services:
 *   `ctx.sessionQuery.observeSession` for a cold or hot source, the harness's
 *   own `buildForkSeed`, `ctx.agents.create` with `meta.parentSession`, the
 *   `setup` step for the summary injection, and `ctx.workspaceRegistry` for
 *   attaching the child to its parent's Workspace. It mirrors
 *   `dsh-api-session-controller`'s `commands.fork` (0.2.2-rc.5) and adds only
 *   the lineage field and the injection — see ADR 0001.
 * - `SessionTreeForkService` is the Remote owner. Its six public methods are
 *   marked as Remote endpoints by `remoteMarked` (see `./remote-mark.ts` for
 *   why this is imperative rather than the `@Remote` decorator), and the
 *   Gateway discovers them without a generator (ADR 0006). Each takes one
 *   `request` object so the source parameter name is the wire field, and
 *   `fork` takes a trailing `signal` the Gateway maps to the cancellation slot.
 */

import Schema from '@deepseek-ai/schemastery'
import { type Context } from '@deepseek-ai/cordis'
import { createUserMessage, type MessageSource } from '@deepseek-ai/dsh-llm'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'
import {
  SessionLogOffset,
  type SessionEvent,
  type SessionEventInput,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import type { Agent, AgentOptions, AgentSetup } from '@deepseek-ai/dsh-agent'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import {
  ForkError,
  forkSession,
  type EventLike,
  type ForkDependencies,
  type SessionTree,
  type SessionTreeLabel,
  type SessionTreeService,
} from '@modenicheng/dsh-session-tree'
import type {
  ForkRequest,
  ForkResult,
  SummarizerCandidate,
  SummarizerSelection,
  TailPolicy,
} from '@modenicheng/dsh-session-tree/types'
import { remoteMarked, runRemoteInitializers } from './remote-mark.ts'

export const name = 'session-tree-fork'

export interface Config {
  /** `ask` opens the dialog on every branch; the other values answer without asking. */
  tailPolicy: TailPolicy | 'ask'
  /** Default summarizer when the request does not name one. */
  summarizer: SummarizerSelection
  /** Reason recorded for branches the UI does not classify. */
  defaultReason: 'user-fork' | 'user-rewind'
}

export const Config: Schema<Config> = Schema.object({
  tailPolicy: Schema.union(['ask', 'summarize', 'discard']).default('ask'),
  summarizer: Schema.object({
    mode: Schema.union(['session', 'fixed']).default('session'),
    provider: Schema.string(),
    model: Schema.string(),
  }).default({ mode: 'session' }),
  defaultReason: Schema.union(['user-fork', 'user-rewind']).default('user-fork'),
})

/** A provider/model route, as the latest `request/context` event records it. */
export interface SessionRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** The harness-facing half of a fork. Built from a Context by `harnessSeams`. */
export interface ForkSeams {
  /** Events of a session in ascending seq order. */
  readEvents(sessionId: string, signal?: AbortSignal): Promise<readonly EventLike[]>
  /** The source session's latest request route, for the `session` summarizer mode. */
  sessionRoute(sessionId: string, signal?: AbortSignal): Promise<SessionRoute | undefined>
  /** The harness's `buildForkSeed`, which closes an open tail with `forked` closers. */
  buildSeed(sessionId: string, events: readonly EventLike[], atSeq: number): readonly unknown[]
  /**
   * Create the child agent. `meta.parentSession` is written only when the
   * carrier is `header`; the cut is always passed as `inheritedEventCount`.
   */
  createChild(options: {
    readonly parentSessionId: string
    readonly atSeq: number
    readonly seed: readonly unknown[]
    readonly lineageCarrier: 'header' | 'storage'
    readonly setup?: (child: { readonly sessionId: string }) => void | Promise<void>
  }): Promise<{ readonly sessionId: string }>
  /** Append the injected summary inside the child's setup. */
  injectSummary(
    child: { readonly sessionId: string },
    text: string,
    source: { readonly fromSessionId: string; readonly fromSeq: number; readonly toSeq: number },
  ): number
  /** Compress the abandoned tail; absent means `summarize` is unavailable. */
  summarize?: (request: {
    readonly sourceSessionId: string
    readonly events: readonly EventLike[]
    readonly atSeq: number
    readonly selection?: SummarizerSelection
    readonly instructions?: string
    readonly sessionRoute?: SessionRoute
    readonly signal?: AbortSignal
  }) => Promise<{ readonly text: string; readonly summarizer: SummarizerSelection } | undefined>
  /** The summarizers a user may pick. */
  candidates(): Promise<readonly SummarizerCandidate[]>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionTreeFork: SessionTreeForkService
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** A branch landed; the panel refreshes on this. */
    'session-tree/forked'(
      this: Context,
      payload: {
        sourceSessionId: string
        childSessionId: string
        atSeq: number
        tail: TailPolicy
        summaryStatus: 'injected' | 'empty' | 'failed' | 'unavailable'
      },
    ): void
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** A branch summary injected into a child session (FR-S3). */
    'branch-summary': BranchSummarySource
  }
}

/** Typed source of an injected branch summary; safe to read on Client and wire. */
export interface BranchSummarySource {
  readonly kind: 'branch-summary'
  readonly fromSessionId: string
  /** First abandoned parent event seq that fed the summary. */
  readonly fromSeq: number
  /** Last abandoned parent event seq that fed the summary. */
  readonly toSeq: number
  /** `llm` for a generated summary; `model` for one the model wrote itself (FR-S4, M2). */
  readonly generatedBy: 'llm' | 'model'
}

/** Build the typed source of an injected branch summary. */
export function branchSummarySource(input: Omit<BranchSummarySource, 'kind'>): BranchSummarySource {
  return { kind: 'branch-summary', ...input }
}

/** Whether a persisted message source is a branch summary. */
export function isBranchSummarySource(source: MessageSource): source is BranchSummarySource {
  return (
    typeof source === 'object' &&
    source !== null &&
    (source as { kind?: unknown }).kind === 'branch-summary'
  )
}

/** Wire body of `sessionTree/fork`; `signal` travels beside it, not inside it. */
export type ForkWireRequest = Omit<ForkRequest, 'signal' | 'tail'> & {
  /** Default when omitted: the row's `tailPolicy`; `ask` resolves to `discard`. */
  readonly tail?: TailPolicy
}

/** Wire body of `sessionTree/setLabel`; `name` omitted clears the label. */
export interface SetLabelWireRequest {
  readonly sessionId: string
  readonly seq: number
  readonly name?: string
}

/** Wire body of `sessionTree/lineage`, `sessionTree/labels`, `sessionTree/tree` and `sessionTree/defaults`. */
export interface SessionWireRequest {
  readonly sessionId: string
}

/** What the dialog opens with. */
export interface ForkDefaults {
  readonly tailPolicy: TailPolicy | 'ask'
  readonly summarizer: SummarizerSelection
  readonly candidates: readonly SummarizerCandidate[]
}

// ------------------------------------------------------------------ events

/** Text projected from a log event for the summarizer prompt. */
function textOf(event: SessionEvent): string | undefined {
  switch (event.type) {
    case 'user/message':
    case 'assistant/message':
    case 'system/message':
    case 'tool/result': {
      const message = event.data as { content?: readonly { type?: string; text?: string }[] }
      const text = (message.content ?? [])
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
      return text === '' ? undefined : text
    }
    default:
      return undefined
  }
}

/** Narrow a harness event to the shape the pure fork flow reads. */
function toEventLike(event: SessionEvent): EventLike {
  return { seq: event.seq, type: event.type, data: event.data, text: textOf(event) } as EventLike
}

/** The latest `request/context` route in a log, if any. */
function latestRoute(events: readonly SessionEvent[]): SessionRoute | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'request/context') continue
    const context = event.data as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
    if (typeof context.provider !== 'string' || typeof context.model !== 'string') continue
    return {
      provider: context.provider,
      model: context.model,
      ...(typeof context.reasoningEffort === 'string'
        ? { reasoningEffort: context.reasoningEffort }
        : {}),
    }
  }
  return undefined
}

/** The preset recorded on the source, read from its projection snapshot. */
function presetOf(observed: SessionObservation): string | undefined {
  if (observed.projections === undefined) return undefined
  return (observed.projections.values as { agentPreset?: unknown }).agentPreset as
    | string
    | undefined
}

/** Mirror of `ApiSessionAgentController.agentOptions()`: a session without its own route follows the default. */
function defaultModelOptions(ctx: Context): AgentOptions {
  const defaults = ctx.get('agentDefaultModel')
  return {
    get provider() {
      return defaults?.currentSelection().provider ?? ''
    },
    get model() {
      return defaults?.currentSelection().model ?? ''
    },
    get reasoningEffort() {
      return defaults?.currentSelection().reasoningEffort
    },
  }
}

/**
 * Mirror of `ApiSessionAgentController.composeAgent`: resolve the preset and
 * its setup. Without a preset registry the setup is a no-op — the agent
 * follows `agentOptions`, which already carries the default selection.
 */
async function composeAgent(
  ctx: Context,
  presetId: string | undefined,
): Promise<{ agentPreset?: string; setup: AgentSetup }> {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) return { setup: () => {} }
  const resolved = await presets.resolve(presetId)
  return {
    agentPreset: resolved.id,
    setup: async (agentCtx) => {
      await presets.mount(agentCtx, resolved.id)
    },
  }
}

/** The child's Workspace: the one holding the source, else the nearest ancestor's. */
async function forkWorkspace(
  ctx: Context,
  source: SessionObservation,
): Promise<WorkspaceLike | undefined> {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return undefined
  const workspaces = registry.list() as readonly WorkspaceLike[]
  const direct = workspaces.find((workspace) => workspace.sessionIds.includes(source.header.id))
  if (direct !== undefined || source.header.origin !== 'subagent') return direct
  const lineage = await ctx.sessionQuery.traceSession(source.header.id)
  for (const ancestor of lineage.ancestors) {
    const workspace = workspaces.find((candidate) =>
      candidate.sessionIds.includes(ancestor.header.id),
    )
    if (workspace !== undefined) return workspace
  }
  return undefined
}

interface WorkspaceLike {
  readonly id: string
  readonly sessionIds: readonly string[]
  attachSession(sessionId: string): Promise<void>
}

/**
 * Build the seams from a live Context. Every optional service is read with
 * `ctx.get` so a profile without it degrades instead of failing to load.
 */
export function harnessSeams(ctx: Context): ForkSeams {
  const observe = async (sessionId: string, signal?: AbortSignal): Promise<SessionObservation> =>
    ctx.sessionQuery.observeSession(sessionId as SessionId, signal === undefined ? {} : { signal })

  return {
    async readEvents(sessionId, signal) {
      using observed = await observe(sessionId, signal)
      return observed.events.map(toEventLike)
    },
    async sessionRoute(sessionId, signal) {
      using observed = await observe(sessionId, signal)
      return latestRoute(observed.events)
    },
    buildSeed(_sessionId, events, atSeq) {
      const harnessEvents = events as readonly SessionEvent[]
      const boundary = harnessEvents[atSeq]
      if (boundary === undefined || boundary.seq !== atSeq) {
        throw new ForkError(
          'session/boundary-unavailable',
          `event ${String(atSeq)} does not exist in the source session`,
        )
      }
      return buildForkSeed(harnessEvents, boundary.seq) as readonly unknown[]
    },
    async createChild(options) {
      using observed = await observe(options.parentSessionId)
      const composition = await composeAgent(ctx, presetOf(observed))
      const childId = `session-${crypto.randomUUID()}`
      await ctx.agents.create({
        sessionId: childId as SessionId,
        seed: options.seed as readonly SessionEvent[],
        inheritedEventCount: SessionLogOffset(options.atSeq + 1),
        meta: {
          ...(observed.header.cwd === undefined ? {} : { cwd: observed.header.cwd }),
          isSeeded: true,
          ...(composition.agentPreset === undefined
            ? {}
            : { agentPreset: composition.agentPreset }),
          ...(options.lineageCarrier === 'header'
            ? { parentSession: options.parentSessionId as SessionId }
            : {}),
        },
        agentOptions: defaultModelOptions(ctx),
        setup: async (agentCtx, agent) => {
          await composition.setup(agentCtx, agent)
          await options.setup?.({ sessionId: agent.id })
        },
      })
      const workspace = await forkWorkspace(ctx, observed)
      if (workspace !== undefined) await workspace.attachSession(childId)
      return { sessionId: childId }
    },
    injectSummary(child, text, source) {
      const agent: Agent | undefined = ctx.agents.get(child.sessionId as SessionId)
      if (agent === undefined) {
        throw new ForkError(
          'session/create-failed',
          `child session "${child.sessionId}" is not live`,
        )
      }
      const message = createUserMessage({
        content: [{ type: 'text', text: `<branch-summary>\n${text}\n</branch-summary>` }],
        source: branchSummarySource({ ...source, generatedBy: 'llm' }),
      })
      const appended = agent.session.append([
        ['user/message', message, { surfaceOp: 'append' }] satisfies SessionEventInput,
      ])
      return appended.at(-1)?.seq ?? agent.session.seq - 1
    },
    async candidates() {
      const summary = ctx.get('branchSummary')
      if (
        summary === undefined ||
        !('candidates' in summary) ||
        typeof summary.candidates !== 'function'
      ) {
        return []
      }
      return [...(await summary.candidates())]
    },
  }
}

/** The `branchSummary` provider, narrowed to what the fork flow calls. */
interface SummaryProvider {
  summarize(input: {
    readonly sourceSessionId: string
    readonly abandoned: readonly {
      readonly seq: number
      readonly type: string
      readonly text?: string
    }[]
    readonly selection?: SummarizerSelection
    readonly instructions?: string
    readonly signal?: AbortSignal
    readonly sessionRoute?: SessionRoute
  }): Promise<{ readonly text: string; readonly summarizer: SummarizerSelection } | undefined>
  candidates?(): Promise<readonly SummarizerCandidate[]>
}

/**
 * The Remote owner. Marked methods are discovered by the Gateway's source
 * fallback; parameter names are the wire field names (ADR 0006).
 */
export class SessionTreeForkService extends TypertRemoteService {
  static inject = ['sessionTree', 'sessionQuery', 'agents']
  /** Read by the Loader off the default-export class to validate the row's config. */
  static Config = Config

  private readonly seams: ForkSeams
  private readonly registry: Pick<
    SessionTreeService,
    'record' | 'lineage' | 'tree' | 'labels' | 'setLabel'
  >

  constructor(
    ctx: Context,
    public readonly config: Config,
    seams: ForkSeams = harnessSeams(ctx),
    registry: Pick<
      SessionTreeService,
      'record' | 'lineage' | 'tree' | 'labels' | 'setLabel'
    > = ctx.get('sessionTree') as SessionTreeService,
  ) {
    super(ctx, 'sessionTreeFork', { namespace: 'sessionTree' })
    runRemoteInitializers(this)
    this.seams = seams
    this.registry = registry
  }

  /**
   * Create one branch. The request carries everything the dialog asked for;
   * the trailing `signal` is the Gateway's cancellation slot.
   */
  async fork(request: ForkWireRequest, signal?: AbortSignal): Promise<ForkResult> {
    const tail = request.tail ?? this.pinnedTailPolicy()
    const summarizer = request.summarizer ?? this.config.summarizer
    const summary = this.ctx.get('branchSummary') as SummaryProvider | undefined
    const deps: ForkDependencies = {
      lineageCarrier: 'header',
      readEvents: (sessionId, s) => this.seams.readEvents(sessionId, s),
      buildSeed: (sessionId, events, atSeq) => this.seams.buildSeed(sessionId, events, atSeq),
      createChild: (options) =>
        this.seams.createChild({
          parentSessionId: options.parentSessionId,
          atSeq: options.atSeq,
          seed: options.seed,
          lineageCarrier: 'header',
          setup: options.setup,
        }),
      injectSummary: (child, text, source) => this.seams.injectSummary(child, text, source),
      summarize:
        summary === undefined
          ? this.seams.summarize
          : async (ask) => {
              const route = await this.seams.sessionRoute(ask.sourceSessionId, ask.signal)
              const produced = await summary.summarize({
                sourceSessionId: ask.sourceSessionId,
                abandoned: ask.events
                  .filter((event) => event.seq > ask.atSeq)
                  .map((event) => ({ seq: event.seq, type: event.type, text: event.text })),
                selection: ask.selection ?? summarizer,
                instructions: ask.instructions,
                sessionRoute: route,
                signal: ask.signal,
              })
              return produced === undefined
                ? undefined
                : { text: produced.text, summarizer: produced.summarizer }
            },
    }
    const result = await forkSession(this.ctx, deps, { ...request, tail, summarizer, signal })
    this.registry.record(result.childSessionId, {
      parentSessionId: request.sessionId,
      atSeq: result.atSeq,
      reason: request.reason ?? this.config.defaultReason,
      createdAt: Date.now(),
    })
    if (request.label !== undefined) {
      await this.registry
        .setLabel(request.sessionId, result.atSeq, request.label)
        .catch((error: unknown) => {
          this.ctx.logger.warn(`session-tree-fork: label after fork was rejected: ${String(error)}`)
        })
    }
    this.ctx.emit('session-tree/forked', {
      sourceSessionId: request.sessionId,
      childSessionId: result.childSessionId,
      atSeq: result.atSeq,
      tail,
      summaryStatus: result.summary?.status ?? 'empty',
    })
    return result
  }

  /** The subtree rooted at the lineage root of `request.sessionId` (or at it, when it is a root). */
  async tree(request: SessionWireRequest): Promise<SessionTree> {
    const [root] = this.registry.lineage(request.sessionId)
    return this.registry.tree(root ?? request.sessionId)
  }

  /** Root-first chain of ancestors, including the session itself. */
  async lineage(request: SessionWireRequest): Promise<readonly string[]> {
    return [...this.registry.lineage(request.sessionId)]
  }
  async labels(request: SessionWireRequest): Promise<readonly SessionTreeLabel[]> {
    return [...this.registry.labels(request.sessionId)]
  }
  async setLabel(request: SetLabelWireRequest): Promise<void> {
    await this.registry.setLabel(request.sessionId, request.seq, request.name)
  }

  /** What the dialog opens with. The parameter is named `request` like every
   * other endpoint: the Gateway's source-mode parser uses the parameter NAME
   * as the wire field, so `_request` would have made the Client send a field
   * the descriptor rejects ("args do not match the descriptor's field set"). */
  async defaults(request: SessionWireRequest): Promise<ForkDefaults> {
    void request
    const summary = this.ctx.get('branchSummary') as SummaryProvider | undefined
    const candidates =
      summary?.candidates === undefined
        ? await this.seams.candidates()
        : [...(await summary.candidates())]
    return {
      tailPolicy: this.config.tailPolicy,
      summarizer: this.config.summarizer,
      candidates,
    }
  }

  private pinnedTailPolicy(): TailPolicy {
    return this.config.tailPolicy === 'ask' ? 'discard' : this.config.tailPolicy
  }
}

/** Narrow an unknown failure into the controller's typed error, for callers that care. */
export function isForkError(error: unknown): error is ForkError {
  return error instanceof Error && error.name === 'ForkError'
}

/** The marked class; the Gateway discovers these six endpoints. */
export default remoteMarked(
  SessionTreeForkService,
  'fork',
  'tree',
  'lineage',
  'labels',
  'setLabel',
  'defaults',
)
