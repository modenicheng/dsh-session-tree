/**
 * One verified fork path over a harness session log.
 *
 * The controller in `session-tree-fork` runs exactly this sequence:
 *
 * 1. read the source session's events (`ctx.sessionQuery.observeSession`),
 * 2. resolve the boundary the request asks for (`resolveBoundary`),
 * 3. raise `session-tree/before-fork` so a listener can veto or adjust it,
 * 4. summarize the abandoned tail when asked to, before any child exists,
 * 5. build the fork seed with the harness's own `buildForkSeed`,
 * 6. create the child agent with `meta.parentSession` and the inherited cut,
 * 7. inject the summary inside the child's `setup` step, and
 * 8. report the result so the controller can record the edge and emit
 *    `session-tree/forked`.
 *
 * The steps that need the harness (`buildForkSeed`, `ctx.agents.create`) are
 * injected as dependencies and covered by the integration tests in
 * `packages/session-tree-fork`; everything else is unit-tested here with fakes.
 */

import type { Context } from '@deepseek-ai/cordis'

import { resolveBoundary, type EventLike } from './boundary.ts'
import type {
  ForkRequest,
  ForkResult,
  SessionTreeRemote,
  SessionTreeSessionId,
  SessionTreeSeq,
  SummarizerSelection,
} from './types.ts'

/** Everything a fork needs that only the harness can answer. */
export interface ForkDependencies {
  /** The source session's events in ascending seq order. */
  readEvents(sessionId: SessionTreeSessionId, signal?: AbortSignal): Promise<readonly EventLike[]>
  /**
   * Build the child seed from the parent events at an inclusive cut. The
   * harness helper closes any open tail with `forked` closers; this package
   * never fabricates closers of its own.
   */
  buildSeed(
    sourceSessionId: SessionTreeSessionId,
    events: readonly EventLike[],
    atSeq: SessionTreeSeq,
  ): readonly unknown[]
  /** Create the child agent; `setup` runs before the child is published. */
  createChild(options: {
    readonly parentSessionId: SessionTreeSessionId
    readonly atSeq: SessionTreeSeq
    readonly seed: readonly unknown[]
    readonly setup?: (child: { readonly sessionId: SessionTreeSessionId }) => void | Promise<void>
  }): Promise<{ readonly sessionId: SessionTreeSessionId }>
  /** Optional: compress the abandoned tail. Absent means `summarize` is unavailable. */
  summarize?: (request: {
    readonly sourceSessionId: SessionTreeSessionId
    readonly events: readonly EventLike[]
    readonly atSeq: SessionTreeSeq
    readonly selection?: SummarizerSelection
    readonly instructions?: string
    readonly signal?: AbortSignal
  }) => Promise<{ readonly text: string; readonly summarizer: SummarizerSelection } | undefined>
  /**
   * Append the injected summary to the child inside its setup step. The
   * `source` range is the abandoned parent interval the summary was built
   * from, recorded on the message so later readers can trace it (FR-S3).
   */
  injectSummary(
    child: { readonly sessionId: SessionTreeSessionId },
    text: string,
    source: {
      readonly fromSessionId: SessionTreeSessionId
      readonly fromSeq: SessionTreeSeq
      readonly toSeq: SessionTreeSeq
    },
  ): SessionTreeSeq
  /** Where the parent id is written; see ADR 0001. */
  readonly lineageCarrier: 'header' | 'storage'
}

/** Error codes the Remote and the commands surface to users. */
export type ForkErrorCode =
  | 'session/not-found'
  | 'session/boundary-unavailable'
  | 'session/fork-rejected'
  | 'session/create-failed'

export class ForkError extends Error {
  override readonly name = 'ForkError'

  constructor(
    readonly code: ForkErrorCode,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message)
  }
}

/** Result of reading and resolving one fork request, before anything is created. */
export interface ResolvedFork {
  readonly events: readonly EventLike[]
  readonly atSeq: SessionTreeSeq
  /** Events strictly after the cut; the only input a summary may read. */
  readonly abandoned: readonly EventLike[]
}

/**
 * Resolve the cut for one request: the explicit boundary when given, otherwise
 * the source's current last event. Raises `session-tree/before-fork` so a
 * listener can cancel (by throwing) before anything is created.
 */
export async function planFork(
  ctx: Context,
  deps: Pick<ForkDependencies, 'readEvents'>,
  request: ForkRequest,
): Promise<ResolvedFork> {
  const events = await deps.readEvents(request.sessionId, request.signal)
  let atSeq: SessionTreeSeq
  if (request.boundary === undefined) {
    const last = events.at(-1)
    if (last === undefined) {
      throw new ForkError(
        'session/boundary-unavailable',
        'the source session has no events to branch from',
      )
    }
    atSeq = last.seq
  } else {
    const resolved = resolveBoundary(events, request.boundary)
    if (resolved === undefined) {
      throw new ForkError(
        'session/boundary-unavailable',
        'there is no earlier turn to redo at this position',
      )
    }
    atSeq = resolved
  }
  await ctx.events.waterfall(
    'session-tree/before-fork',
    { sourceSessionId: request.sessionId, atSeq, tail: request.tail, label: request.label },
    async () => undefined,
  )
  return { events, atSeq, abandoned: events.filter((event) => event.seq > atSeq) }
}

/** What a summarize attempt produced before the child exists. */
export type SummaryPlan =
  | { readonly status: 'skipped' }
  | { readonly status: 'empty' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'failed'; readonly message: string }
  | {
      readonly status: 'ready'
      readonly text: string
      readonly summarizer: SummarizerSelection
      readonly fallback: boolean
    }

/**
 * Produce the branch summary text for a resolved fork. Never throws: a
 * summarizer failure degrades the branch to "no injected message" and says why,
 * because losing the summary must not lose the branch (ADR 0003).
 */
export async function prepareSummary(
  deps: Pick<ForkDependencies, 'summarize'>,
  request: ForkRequest,
  resolved: ResolvedFork,
): Promise<SummaryPlan> {
  if (request.tail === 'discard') return { status: 'skipped' }
  if (resolved.abandoned.length === 0) return { status: 'empty' }
  if (deps.summarize === undefined) return { status: 'unavailable' }
  try {
    const produced = await deps.summarize({
      sourceSessionId: request.sessionId,
      events: resolved.events,
      atSeq: resolved.atSeq,
      selection: request.summarizer,
      instructions: request.instructions,
      signal: request.signal,
    })
    if (produced === undefined || produced.text.trim() === '') {
      return { status: 'failed', message: 'the summarizer returned no text' }
    }
    return {
      status: 'ready',
      text: produced.text,
      summarizer: produced.summarizer,
      fallback: produced.summarizer.mode === 'session' && request.summarizer?.mode === 'fixed',
    }
  } catch (error) {
    return { status: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Execute one fork end to end. This is the single place that fixes the order of
 * steps, so the controller, the Remote, and the tests cannot disagree with each
 * other about what a branch does.
 */
export async function forkSession(
  ctx: Context,
  deps: ForkDependencies,
  request: ForkRequest,
): Promise<ForkResult> {
  const resolved = await planFork(ctx, deps, request)
  const plan = await prepareSummary(deps, request, resolved)

  const seed = deps.buildSeed(request.sessionId, resolved.events, resolved.atSeq)
  let injected: { readonly seq: SessionTreeSeq; readonly chars: number } | undefined
  let child: { readonly sessionId: SessionTreeSessionId }
  const first = resolved.abandoned[0]?.seq ?? resolved.atSeq
  const last = resolved.abandoned.at(-1)?.seq ?? resolved.atSeq
  try {
    child = await deps.createChild({
      parentSessionId: request.sessionId,
      atSeq: resolved.atSeq,
      seed,
      setup:
        plan.status === 'ready'
          ? (created) => {
              injected = {
                seq: deps.injectSummary(created, plan.text, {
                  fromSessionId: request.sessionId,
                  fromSeq: first,
                  toSeq: last,
                }),
                chars: plan.text.length,
              }
            }
          : undefined,
    })
  } catch (error) {
    throw new ForkError(
      'session/create-failed',
      `cannot create the branch: ${String(error)}`,
      error,
    )
  }

  const result: ForkResult = {
    childSessionId: child.sessionId,
    atSeq: resolved.atSeq,
    tail: request.tail,
    summary: summarizeOutcome(plan, injected),
    summarizer: plan.status === 'ready' ? plan.summarizer : undefined,
    fallback: plan.status === 'ready' ? plan.fallback : undefined,
  }
  return result
}

function summarizeOutcome(
  plan: SummaryPlan,
  injected: { readonly seq: SessionTreeSeq; readonly chars: number } | undefined,
): ForkResult['summary'] {
  switch (plan.status) {
    case 'skipped':
    case 'unavailable':
      return plan.status === 'skipped' ? { status: 'empty' } : { status: 'unavailable' }
    case 'empty':
      return { status: 'empty' }
    case 'failed':
      switch (plan.message) {
        case '':
          return { status: 'failed', message: 'unknown summarizer failure' }
        default:
          return { status: 'failed', message: plan.message }
      }
    case 'ready':
      return injected === undefined
        ? { status: 'failed', message: 'the summary was not injected' }
        : { status: 'injected', seq: injected.seq, chars: injected.chars }
  }
}

/** Build the Remote implementation the Client calls; see ADR 0004. */
export function createSessionTreeRemote(ctx: Context, deps: ForkDependencies): SessionTreeRemote {
  return {
    async tree(sessionId) {
      return ctx.sessionTree.tree(sessionId)
    },
    async lineage(sessionId) {
      return ctx.sessionTree.lineage(sessionId)
    },
    async labels(sessionId) {
      return ctx.sessionTree.labels(sessionId)
    },
    async setLabel(sessionId, seq, name) {
      await ctx.sessionTree.setLabel(sessionId, seq, name)
    },
    async fork(request) {
      return forkSession(ctx, deps, request)
    },
    async defaults() {
      return { tailPolicy: 'ask', summarizer: { mode: 'session' }, candidates: [] }
    },
  }
}
