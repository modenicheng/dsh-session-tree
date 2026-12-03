/**
 * `ctx.sessionTreeFork` — the one place a branch is created.
 *
 * The command line, the Client dialog and (from M2) the model tools all call
 * this service, so they share one implementation of the boundary rules, the
 * tail policy, and the lineage it records. The harness-facing steps are injected
 * as seams: reading a session's events, building the seed, creating the child
 * agent, and summarizing the abandoned tail.
 *
 * See ADR 0001 (lineage in the header), ADR 0003 (tail policy) and
 * `docs/unverified.md` U6/U7 for the harness behaviours this depends on.
 */

import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'
import {
  forkSession,
  type EventLike,
  type ForkDependencies,
  type ForkError,
  type SessionTreeService,
} from '@modenicheng/dsh-session-tree'
import type {
  ForkRequest,
  ForkResult,
  SummarizerSelection,
  TailPolicy,
} from '@modenicheng/dsh-session-tree/types'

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

/** The harness-facing half of a fork. */
export interface ForkSeams {
  /** Events of a session in ascending seq order. */
  readEvents(sessionId: string, signal?: AbortSignal): Promise<readonly EventLike[]>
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
  injectSummary(child: { readonly sessionId: string }, text: string): number
  /** Available summarizers for the dialog, with their windows. */
  summarize?: (request: {
    readonly sourceSessionId: string
    readonly events: readonly EventLike[]
    readonly atSeq: number
    readonly selection?: SummarizerSelection
    readonly instructions?: string
    readonly signal?: AbortSignal
  }) => Promise<{ readonly text: string; readonly summarizer: SummarizerSelection } | undefined>
  /** The summarizers a user may pick. */
  candidates(): Promise<
    readonly {
      readonly provider: string
      readonly model: string
      readonly label?: string
      readonly contextWindow?: number
    }[]
  >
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

export class SessionTreeForkService extends Service {
  private readonly seams: ForkSeams
  private readonly tree: Pick<SessionTreeService, 'record'>

  constructor(
    ctx: Context,
    public readonly config: Config,
    seams: ForkSeams,
    tree: Pick<SessionTreeService, 'record'> = ctx.get('sessionTree') as SessionTreeService,
  ) {
    super(ctx, 'sessionTreeFork')
    this.seams = seams
    this.tree = tree
  }

  /** Create one branch. The request carries everything the dialog asked for. */
  async fork(
    request: Omit<ForkRequest, 'tail' | 'summarizer'> & {
      readonly tail?: TailPolicy
      readonly summarizer?: SummarizerSelection
    },
  ): Promise<ForkResult> {
    const tail = request.tail ?? this.pinnedTailPolicy()
    const summarizer = request.summarizer ?? this.config.summarizer
    const deps: ForkDependencies = {
      lineageCarrier: 'header',
      readEvents: (sessionId, signal) => this.seams.readEvents(sessionId, signal),
      buildSeed: (sessionId, events, atSeq) => this.seams.buildSeed(sessionId, events, atSeq),
      createChild: (options) =>
        this.seams.createChild({
          parentSessionId: options.parentSessionId,
          atSeq: options.atSeq,
          seed: options.seed,
          lineageCarrier: 'header',
          setup: options.setup,
        }),
      injectSummary: (child, text) => this.seams.injectSummary(child, text),
      summarize: this.seams.summarize,
    }
    // `ask` only reaches here from a Client that already answered; without an
    // answer, discarding is the safe default that spends nothing.
    const result = await forkSession(this.ctx, deps, { ...request, tail, summarizer })
    this.tree.record(result.childSessionId, {
      parentSessionId: request.sessionId,
      atSeq: result.atSeq,
      reason: request.reason ?? this.config.defaultReason,
      createdAt: Date.now(),
    })
    this.ctx.emit('session-tree/forked', {
      sourceSessionId: request.sessionId,
      childSessionId: result.childSessionId,
      atSeq: result.atSeq,
      tail,
      summaryStatus: result.summary?.status ?? 'empty',
    })
    return result
  }

  /** What the dialog opens with. */
  async defaults(): Promise<{
    readonly tailPolicy: TailPolicy | 'ask'
    readonly summarizer: SummarizerSelection
    readonly candidates: Awaited<ReturnType<ForkSeams['candidates']>>
  }> {
    return {
      tailPolicy: this.config.tailPolicy,
      summarizer: this.config.summarizer,
      candidates: await this.seams.candidates(),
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

export default SessionTreeForkService
