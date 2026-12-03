/**
 * `ctx.sessionTree` — the tree's data model plus its persistence glue.
 *
 * Responsibilities (ADR 0001, ADR 0002):
 * - hold the in-memory edge and label tables, hydrated from the `session_tree`
 *   storage domain on start (`./store.ts`) and maintained from header facts as
 *   sessions appear;
 * - answer structural questions (`tree`, `lineage`, `children`, `labels`);
 * - validate label writes and announce them as events;
 * - adopt lineage from `ctx.sessionPersistence` headers and the Host's
 *   `api-session/added` event, and write recorded edges and labels through to
 *   the storage domain behind the caller (write-behind; a failed write logs a
 *   warning and never breaks the registry).
 *
 * It creates no agents, calls no model, and writes no session log. The fork
 * controller and the Client panel are separate packages that listen to this
 * one.
 */

import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'

import {
  childrenOf,
  indexEdges,
  lineageOf,
  nodeOf,
  rootsOf,
  subtreeOf,
  validateLabelName,
  type EdgeRecord,
} from './graph.ts'
import type {
  ForkReason,
  SessionTree,
  SessionTreeLabel,
  SessionTreeNode,
  SessionTreeSessionId,
  SessionTreeSeq,
} from './types.ts'
import { SessionTreeStore } from './store.ts'

export const name = 'session-tree'

/** Where the parent id is written. See ADR 0001 for the trade-off. */
export type LineageCarrier = 'header' | 'storage'

export interface Config {
  /**
   * `header` (default) writes the parent id into the child session header, so
   * the harness's own readers see the tree. `storage` keeps it in this plugin's
   * storage domain only, and is the fallback if a future harness refuses the
   * header field.
   */
  lineageCarrier: LineageCarrier
}

export const Config: Schema<Config> = Schema.object({
  lineageCarrier: Schema.union(['header', 'storage']).default('header'),
})

/** One stored edge, as the storage provider persists it. */
export interface StoredEdge {
  readonly parentSessionId: SessionTreeSessionId
  readonly atSeq?: SessionTreeSeq
  readonly reason: ForkReason
  readonly createdAt: number
  readonly atTurn?: number
}

/** Facts the definition needs about one session before it can place it in the tree. */
export interface SessionHeaderFacts {
  readonly sessionId: SessionTreeSessionId
  readonly parentSessionId?: SessionTreeSessionId
  readonly createdAt?: number
  /** Whether the session carries a fork-inherited prefix. */
  readonly isSeeded?: boolean
  /** `inheritedEventCount − 1`, when the caller could read it. */
  readonly inheritedEventCount?: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionTree: SessionTreeService
  }
}

/** Service events, dispatched with `ctx.emit`. */
declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Before a branch is created. A listener may cancel it, rewrite the tail
     * policy, or add a label; otherwise it must return `next()`.
     */
    'session-tree/before-fork'(
      this: Context,
      request: {
        sourceSessionId: SessionTreeSessionId
        atSeq: SessionTreeSeq
        tail: 'summarize' | 'discard'
        label?: string
      },
      next: () => Promise<void> | void,
    ): Promise<void> | void
    /** A branch landed. Emitted after the record is in memory. */
    'session-tree/forked'(
      this: Context,
      payload: {
        sourceSessionId: SessionTreeSessionId
        childSessionId: SessionTreeSessionId
        atSeq: SessionTreeSeq
        tail: 'summarize' | 'discard'
        summaryStatus: 'injected' | 'empty' | 'failed' | 'unavailable' | 'skipped'
      },
    ): void
    /** An edge was added to the in-memory table (hydrate, adoption, or fork). */
    'session-tree/recorded'(
      this: Context,
      payload: { sessionId: SessionTreeSessionId; edge: StoredEdge },
    ): void
    /** A label was set or cleared (`name === undefined`). */
    'session-tree/labelled'(
      this: Context,
      payload: { sessionId: SessionTreeSessionId; seq: SessionTreeSeq; name: string | undefined },
    ): void
    /**
     * The Host added a session to its live list. Declared here because the
     * emitter (`@deepseek-ai/dsh-api-session-controller`) is not a dependency
     * of this package; the payload mirrors the two fields of the controller's
     * richer `SessionSummary` this service reads.
     */
    'api-session/added'(
      this: Context,
      summary: {
        readonly sessionId: SessionTreeSessionId
        readonly parentSessionId?: SessionTreeSessionId
      },
    ): void
  }
}

export class SessionTreeService extends Service {
  /** Read by the Loader off the default-export class to validate the row's config. */
  static Config = Config

  private readonly edges = new Map<SessionTreeSessionId, StoredEdge>()
  private readonly labelTable = new Map<
    SessionTreeSessionId,
    Map<SessionTreeSeq, SessionTreeLabel>
  >()
  private readonly known = new Set<SessionTreeSessionId>()
  private readonly createdAt = new Map<SessionTreeSessionId, number>()
  /** The store behind `record()`/`setLabel()` writes; absent without the domain. */
  private store: SessionTreeStore | undefined

  constructor(
    ctx: Context,
    /** The row's validated configuration. */
    public readonly config: Config,
  ) {
    super(ctx, 'sessionTree')
  }

  // --------------------------------------------------------------- lifecycle

  /**
   * Activation: restore from the `session_tree` domain, adopt the facts the
   * stored session headers carry, then keep following the Host. A stored edge
   * always wins over a bare header, so hydrate runs before adoption. Every
   * listener is registered inside `ctx.effect` so unload tears it down.
   *
   * Cordis runs `[Service.init]` after construction and awaits it; there is
   * no `start()` hook (the first release named this method `start`, so it
   * never ran and the store stayed closed until M2 caught it).
   */
  protected async [Service.init](): Promise<void> {
    if (this.ctx.get('storageDomain') !== undefined) {
      this.store = await SessionTreeStore.open(this.ctx)
      this.hydrate(this.store.edges(), this.store.labels())
      const store = this.store
      this.ctx.effect(() => () => void store.close())
    }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence !== undefined) {
      for (const snapshot of await persistence.list()) {
        this.adopt({
          sessionId: snapshot.header.id,
          parentSessionId: snapshot.header.parentSession,
          createdAt: snapshot.header.createdAt,
          isSeeded: snapshot.header.isSeeded,
        })
      }
    }
    this.ctx.effect(() => {
      const disposers = [
        this.ctx.on('api-session/added', (summary) => {
          this.adopt({ sessionId: summary.sessionId, parentSessionId: summary.parentSessionId })
        }),
        this.ctx.on('session-tree/recorded', ({ sessionId, edge }) => {
          this.persist(this.store?.putEdge({ ...edge, sessionId }), `edge ${sessionId}`)
        }),
        this.ctx.on('session-tree/labelled', ({ sessionId, seq, name }) => {
          if (name === undefined) {
            this.persist(this.store?.deleteLabel(sessionId, seq), `label ${sessionId}#${seq}`)
            return
          }
          const createdAt = this.labelAt(sessionId, seq)?.createdAt ?? Date.now()
          this.persist(
            this.store?.putLabel({ sessionId, seq, name, createdAt }),
            `label ${sessionId}#${seq}`,
          )
        }),
      ]
      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  }

  /**
   * Fire-and-forget one store write, behind the caller that already updated
   * memory. A failure logs a warning; the registry keeps working.
   */
  private persist(operation: Promise<unknown> | undefined, what: string): void {
    operation?.catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn('session-tree: failed to persist %s: %s', what, detail)
    })
  }

  // ---------------------------------------------------------------- structure

  /** Record an edge in memory and announce it. Idempotent per child session. */
  record(sessionId: SessionTreeSessionId, edge: StoredEdge): void {
    if (edge.parentSessionId === sessionId) {
      throw new Error(`session ${sessionId} cannot be its own parent`)
    }
    this.known.add(sessionId)
    this.known.add(edge.parentSessionId)
    this.edges.set(sessionId, { ...edge })
    this.ctx.emit('session-tree/recorded', { sessionId, edge })
  }

  /**
   * Adopt the facts a session header carries. Called for every session the
   * profile lists at activation and for each session that appears afterwards.
   * A stored edge always wins over a bare header; the header fills the gap for
   * sessions this plugin never recorded.
   */
  adopt(facts: SessionHeaderFacts): void {
    this.known.add(facts.sessionId)
    if (facts.createdAt !== undefined) this.createdAt.set(facts.sessionId, facts.createdAt)
    if (facts.parentSessionId === undefined || facts.parentSessionId === facts.sessionId) return
    if (this.edges.has(facts.sessionId)) return
    const atSeq =
      facts.inheritedEventCount === undefined ? undefined : facts.inheritedEventCount - 1
    this.edges.set(facts.sessionId, {
      parentSessionId: facts.parentSessionId,
      atSeq: atSeq !== undefined && atSeq >= 0 ? atSeq : undefined,
      reason: 'unknown',
      createdAt: facts.createdAt ?? 0,
    })
    this.known.add(facts.parentSessionId)
  }

  /** Forget a session whose header no longer names a parent (never deletes stored edges). */
  forget(sessionId: SessionTreeSessionId): void {
    this.known.delete(sessionId)
  }

  /** Whether this plugin holds any knowledge of the session. */
  has(sessionId: SessionTreeSessionId): boolean {
    return this.known.has(sessionId) || this.edges.has(sessionId)
  }

  /** The edge for one child session, if any. */
  edgeOf(sessionId: SessionTreeSessionId): StoredEdge | undefined {
    return this.edges.get(sessionId)
  }

  /** Root-first chain of ancestors, including `sessionId` itself. */
  lineage(sessionId: SessionTreeSessionId): readonly SessionTreeSessionId[] {
    return lineageOf(sessionId, this.edgeIndex())
  }

  /** Direct children of one session, oldest first. */
  children(sessionId: SessionTreeSessionId): readonly SessionTreeNode[] {
    return childrenOf(this.edgeIndex(), sessionId).map((edge) =>
      nodeOf(edge, { known: this.known, createdAt: this.createdAtRecord() }),
    )
  }

  /** The subtree rooted at `rootId`. */
  tree(rootId: SessionTreeSessionId): SessionTree {
    return subtreeOf(rootId, this.edgeIndex(), {
      known: this.known,
      createdAt: this.createdAtRecord(),
    })
  }

  /** Sessions with no recorded parent, among those this plugin knows. */
  roots(): readonly SessionTreeSessionId[] {
    return rootsOf(this.known, this.edgeIndex())
  }

  // ------------------------------------------------------------------ labels

  labels(sessionId: SessionTreeSessionId): readonly SessionTreeLabel[] {
    const table = this.labelTable.get(sessionId)
    if (table === undefined) return []
    return [...table.values()].sort((a, b) => a.seq - b.seq)
  }

  labelAt(sessionId: SessionTreeSessionId, seq: SessionTreeSeq): SessionTreeLabel | undefined {
    return this.labelTable.get(sessionId)?.get(seq)
  }

  /**
   * Set (`name` given) or clear (`name` omitted) one label and announce it.
   * Validation happens here, not in the command or the Client, so every caller
   * gets the same rules.
   */
  async setLabel(
    sessionId: SessionTreeSessionId,
    seq: SessionTreeSeq,
    name: string | undefined,
  ): Promise<void> {
    if (!Number.isInteger(seq) || seq < 0) {
      throw new Error(
        `a label position must be a non-negative integer seq, received ${String(seq)}`,
      )
    }
    if (name === undefined) {
      const table = this.labelTable.get(sessionId)
      if (table?.delete(seq) === true && table.size === 0) this.labelTable.delete(sessionId)
      this.ctx.emit('session-tree/labelled', { sessionId, seq, name: undefined })
      return
    }
    const checked = validateLabelName(name, this.labels(sessionId), seq)
    if (!checked.ok) {
      throw new Error(`label rejected (${checked.code}): ${JSON.stringify(name)}`)
    }
    let table = this.labelTable.get(sessionId)
    if (table === undefined) {
      table = new Map()
      this.labelTable.set(sessionId, table)
    }
    table.set(seq, { sessionId, seq, name: checked.name, createdAt: Date.now() })
    this.ctx.emit('session-tree/labelled', { sessionId, seq, name: checked.name })
  }

  /** Replace the in-memory tables from a storage snapshot; used by the store on activation. */
  hydrate(edges: readonly EdgeRecord[], labels: readonly SessionTreeLabel[]): void {
    for (const edge of edges) {
      this.known.add(edge.sessionId)
      this.known.add(edge.parentSessionId)
      this.edges.set(edge.sessionId, toStored(edge))
    }
    for (const label of labels) {
      let table = this.labelTable.get(label.sessionId)
      if (table === undefined) {
        table = new Map()
        this.labelTable.set(label.sessionId, table)
      }
      table.set(label.seq, label)
    }
  }

  /** Current edge snapshot, for persistence and for tests. */
  edgeRecords(): readonly EdgeRecord[] {
    const out: EdgeRecord[] = []
    for (const [sessionId, edge] of this.edges) out.push({ ...edge, sessionId })
    return out
  }

  /** Current label snapshot, for persistence and for tests. */
  labelEntries(): readonly SessionTreeLabel[] {
    return [...this.labelTable.values()].flatMap((table) => [...table.values()])
  }

  /** Edges keyed by child session; rebuilt per query because queries are rare and small. */
  private edgeIndex(): Map<SessionTreeSessionId, EdgeRecord> {
    return indexEdges(this.edgeRecords())
  }

  private createdAtRecord(): Readonly<Record<SessionTreeSessionId, number>> {
    return Object.fromEntries(this.createdAt)
  }
}

/** A hydrated record may omit the reason; storage always has one. */
function toStored(edge: EdgeRecord): StoredEdge {
  return {
    parentSessionId: edge.parentSessionId,
    atSeq: edge.atSeq,
    reason: edge.reason ?? 'unknown',
    createdAt: edge.createdAt ?? 0,
    atTurn: edge.atTurn,
  }
}

export {
  createSessionTreeRemote,
  forkSession,
  planFork,
  prepareSummary,
  ForkError,
} from './fork-flow.ts'
export type { ForkDependencies, ForkErrorCode, ResolvedFork, SummaryPlan } from './fork-flow.ts'
export { SESSION_TREE_DOMAIN, SessionTreeStore } from './store.ts'
export type { StoredEdgeRecord, StoredLabel } from './store.ts'
export * from './boundary.ts'
export * from './graph.ts'
export type * from './types.ts'

export default SessionTreeService
