/**
 * Tree structure over a flat list of edges.
 *
 * The registry, the storage domain, and the Client panel all need the same
 * questions answered — who is the root of this session, which children hang off
 * it, in what order — so they share these pure functions. Every function is
 * total over possibly inconsistent input: an edge whose parent is unknown makes
 * its child an orphan, and a cycle is broken at the first repeated node instead
 * of recursing forever.
 */

import type {
  ForkReason,
  SessionTree,
  SessionTreeNode,
  SessionTreeSessionId,
  SessionTreeSeq,
} from './types.ts'

/** What the store knows about one child session. */
export interface EdgeRecord {
  readonly sessionId: SessionTreeSessionId
  readonly parentSessionId: SessionTreeSessionId
  readonly atSeq?: SessionTreeSeq
  readonly reason?: ForkReason
  readonly createdAt?: number
  readonly atTurn?: number
}

/** What the registry knows about every session, including roots. */
export interface NodeFacts {
  /** Session ids that exist (live or in the header list). */
  readonly known: ReadonlySet<SessionTreeSessionId>
  /** Creation time per session id, when known. */
  readonly createdAt?: Readonly<Record<SessionTreeSessionId, number>>
}

const MAX_DEPTH = 512

/** Index edges by session id. Later entries win, which lets a caller overlay storage on headers. */
export function indexEdges(edges: readonly EdgeRecord[]): Map<SessionTreeSessionId, EdgeRecord> {
  const byChild = new Map<SessionTreeSessionId, EdgeRecord>()
  for (const edge of edges) {
    if (edge.sessionId === edge.parentSessionId) continue
    byChild.set(edge.sessionId, edge)
  }
  return byChild
}

/** Children of one session in creation order (oldest first, which is the order users expect). */
export function childrenOf(
  byChild: ReadonlyMap<SessionTreeSessionId, EdgeRecord>,
  parent: SessionTreeSessionId,
): readonly EdgeRecord[] {
  const out: EdgeRecord[] = []
  for (const edge of byChild.values()) {
    if (edge.parentSessionId === parent) out.push(edge)
  }
  out.sort(
    (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.sessionId.localeCompare(b.sessionId),
  )
  return out
}

/**
 * Walk from `sessionId` to its root, returning the chain root-first.
 *
 * A session with no recorded parent is its own root, so the lineage of any
 * session always contains at least itself. A cycle stops at the repeated id.
 */
export function lineageOf(
  sessionId: SessionTreeSessionId,
  byChild: ReadonlyMap<SessionTreeSessionId, EdgeRecord>,
): readonly SessionTreeSessionId[] {
  const chain: SessionTreeSessionId[] = [sessionId]
  const seen = new Set<SessionTreeSessionId>([sessionId])
  let current = sessionId
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const edge = byChild.get(current)
    if (edge === undefined) break
    if (seen.has(edge.parentSessionId)) break
    chain.unshift(edge.parentSessionId)
    seen.add(edge.parentSessionId)
    current = edge.parentSessionId
  }
  return chain
}

/** The node record for one child session, derived from its edge. */
export function nodeOf(edge: EdgeRecord, facts: NodeFacts): SessionTreeNode {
  const sourceRecorded = edge.reason !== 'unknown' || edge.atSeq !== undefined
  return {
    sessionId: edge.sessionId,
    parentSessionId: edge.parentSessionId,
    atSeq: edge.atSeq,
    reason: edge.reason ?? (sourceRecorded ? 'user-fork' : 'unknown'),
    createdAt: edge.createdAt ?? facts.createdAt?.[edge.sessionId] ?? 0,
    orphan: !facts.known.has(edge.parentSessionId),
    sourceRecorded,
    atTurn: edge.atTurn,
  }
}

/**
 * Build the subtree under `rootId`, breadth-first so siblings stay adjacent in
 * the output. Sessions in `known` with no edge are roots and are included only
 * when they are `rootId` itself.
 */
export function subtreeOf(
  rootId: SessionTreeSessionId,
  byChild: ReadonlyMap<SessionTreeSessionId, EdgeRecord>,
  facts: NodeFacts,
): SessionTree {
  const nodes: SessionTreeNode[] = []
  const edges: {
    parent: SessionTreeSessionId
    child: SessionTreeSessionId
    atSeq?: SessionTreeSeq
  }[] = []
  const seen = new Set<SessionTreeSessionId>([rootId])
  let frontier: SessionTreeSessionId[] = [rootId]
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
    const next: SessionTreeSessionId[] = []
    for (const parent of frontier) {
      for (const edge of childrenOf(byChild, parent)) {
        if (seen.has(edge.sessionId)) continue
        seen.add(edge.sessionId)
        nodes.push(nodeOf(edge, facts))
        edges.push({ parent: edge.parentSessionId, child: edge.sessionId, atSeq: edge.atSeq })
        next.push(edge.sessionId)
      }
    }
    frontier = next
  }
  return { root: rootId, nodes, edges }
}

/** All roots among `known`: sessions that are known and have no recorded parent. */
export function rootsOf(
  known: Iterable<SessionTreeSessionId>,
  byChild: ReadonlyMap<SessionTreeSessionId, EdgeRecord>,
): readonly SessionTreeSessionId[] {
  const roots: SessionTreeSessionId[] = []
  for (const id of known) {
    if (!byChild.has(id)) roots.push(id)
  }
  return roots.sort((a, b) => a.localeCompare(b))
}

/**
 * Validate a label before it is stored: trimmed, non-empty, at most 64
 * characters, and unique among the session's labels except for its own seq.
 */
export function validateLabelName(
  name: string,
  sessionLabels: readonly { readonly seq: SessionTreeSeq; readonly name: string }[],
  ownSeq: SessionTreeSeq,
): { ok: true; name: string } | { ok: false; code: 'empty' | 'too-long' | 'duplicate' } {
  const trimmed = name.trim()
  if (trimmed === '') return { ok: false, code: 'empty' }
  if (trimmed.length > 64) return { ok: false, code: 'too-long' }
  const clash = sessionLabels.some((label) => label.seq !== ownSeq && label.name === trimmed)
  if (clash) return { ok: false, code: 'duplicate' }
  return { ok: true, name: trimmed }
}
