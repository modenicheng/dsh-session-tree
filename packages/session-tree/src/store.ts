/**
 * The `session_tree` storage domain: where the tree's edges and labels live on
 * disk, and nothing else.
 *
 * `SESSION_TREE_DOMAIN` declares two `per-record` tables — `edges` keyed by
 * child session id and `labels` keyed by `sessionId#seq` — validated at the
 * durable boundary by zod. A stored record that fails its schema is backed up
 * and skipped rather than failing the open: the tree is derived data whose
 * lineage facts are re-adopted from session headers (ADR 0001), so one corrupt
 * record must not cost the profile its sessions.
 *
 * `SessionTreeStore` is the typed facade the registry holds. Writes queue on
 * the domain's write chain and resolve after durability; reads are synchronous
 * from the domain's authoritative in-memory state.
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  defineDomain,
  domainTable,
  type Domain,
  type KvTable,
} from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

import type { ForkReason, SessionTreeLabel, SessionTreeSeq, SessionTreeSessionId } from './types.ts'

/** One stored edge: an `EdgeRecord` with the fields storage always carries. */
export interface StoredEdgeRecord {
  readonly sessionId: SessionTreeSessionId
  readonly parentSessionId: SessionTreeSessionId
  readonly atSeq?: SessionTreeSeq
  readonly reason: ForkReason
  readonly createdAt: number
  readonly atTurn?: number
}

/** One stored label; the domain stores `SessionTreeLabel` verbatim. */
export type StoredLabel = SessionTreeLabel

const edgeSchema = z.object({
  sessionId: z.string(),
  parentSessionId: z.string(),
  atSeq: z.number().optional(),
  reason: z.enum(['user-fork', 'user-rewind', 'agent-compact', 'unknown']),
  createdAt: z.number(),
  atTurn: z.number().optional(),
})

const labelSchema = z.object({
  sessionId: z.string(),
  seq: z.number(),
  name: z.string(),
  createdAt: z.number(),
})

/**
 * The domain declaration. `version` is the format generation of these record
 * schemas; a future change that older records cannot satisfy bumps it.
 */
export const SESSION_TREE_DOMAIN = defineDomain({
  name: 'session_tree',
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: {
    edges: domainTable<string, StoredEdgeRecord>(edgeSchema),
    labels: domainTable<string, StoredLabel>(labelSchema),
  },
})

/** Table key of one label: the session id and the seq it bookmarks. */
const labelKey = (sessionId: SessionTreeSessionId, seq: SessionTreeSeq): string =>
  `${sessionId}#${seq}`

/** The open domain, typed by this package's spec. */
type SessionTreeDomain = Domain<typeof SESSION_TREE_DOMAIN>

/**
 * Facade over the two domain tables. Constructed via {@link open}; the caller
 * owns the handle and closes it (the service closes it in `stop()`).
 */
export class SessionTreeStore {
  private readonly domain: SessionTreeDomain
  private readonly edgeTable: KvTable<string, StoredEdgeRecord>
  private readonly labelTable: KvTable<string, StoredLabel>

  private constructor(domain: SessionTreeDomain) {
    this.domain = domain
    this.edgeTable = domain.table('edges')
    this.labelTable = domain.table('labels')
  }

  /**
   * Open the domain over the routed backend. Fails loud on medium errors.
   *
   * The facility is read with `ctx.get`, not `ctx.storageDomain`: a direct
   * property access on a Context throws `cannot get property "storageDomain"
   * without inject` unless the plugin declared it, and this package treats the
   * domain as optional (the registry works in memory without it).
   */
  static async open(ctx: Context): Promise<SessionTreeStore> {
    const facility = ctx.get('storageDomain')
    if (facility === undefined) {
      throw new Error('session-tree: the storageDomain service is not available in this profile')
    }
    return new SessionTreeStore(await facility.open(SESSION_TREE_DOMAIN))
  }

  /** Insert or overwrite one edge, keyed by child session. */
  putEdge(record: StoredEdgeRecord): Promise<void> {
    return this.edgeTable.put(record.sessionId, record)
  }

  /** Delete one edge; `false` when the session had no stored edge. */
  deleteEdge(sessionId: SessionTreeSessionId): Promise<boolean> {
    return this.edgeTable.delete(sessionId)
  }

  /** Insert or overwrite one label, keyed by session and seq. */
  putLabel(label: StoredLabel): Promise<void> {
    return this.labelTable.put(labelKey(label.sessionId, label.seq), label)
  }

  /** Delete one label; `false` when it was already absent. */
  deleteLabel(sessionId: SessionTreeSessionId, seq: SessionTreeSeq): Promise<boolean> {
    return this.labelTable.delete(labelKey(sessionId, seq))
  }

  /** Every stored edge, snapshot from memory. */
  edges(): readonly StoredEdgeRecord[] {
    return [...this.edgeTable.entries()].map(([, record]) => record)
  }

  /** Every stored label, snapshot from memory. */
  labels(): readonly StoredLabel[] {
    return [...this.labelTable.entries()].map(([, record]) => record)
  }

  /** Release the backend unit. Idempotent; queued writes drain first. */
  close(): Promise<void> {
    return this.domain.close()
  }
}
