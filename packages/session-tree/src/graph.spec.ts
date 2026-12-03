import { describe, expect, it } from 'vitest'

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

const edges: EdgeRecord[] = [
  { sessionId: 'b', parentSessionId: 'a', atSeq: 3, reason: 'user-fork', createdAt: 30 },
  { sessionId: 'c', parentSessionId: 'a', atSeq: 1, reason: 'user-rewind', createdAt: 10 },
  { sessionId: 'd', parentSessionId: 'b', atSeq: 5, reason: 'user-fork', createdAt: 40 },
  { sessionId: 'e', parentSessionId: 'missing', atSeq: 2, reason: 'unknown', createdAt: 50 },
]

describe('indexEdges', () => {
  it('keys edges by child and drops self loops', () => {
    const byChild = indexEdges([...edges, { sessionId: 'z', parentSessionId: 'z' }])
    expect([...byChild.keys()].sort()).toEqual(['b', 'c', 'd', 'e'])
  })

  it('lets a later record replace an earlier one', () => {
    const byChild = indexEdges([
      { sessionId: 'b', parentSessionId: 'a', reason: 'unknown' },
      { sessionId: 'b', parentSessionId: 'a', atSeq: 9, reason: 'user-fork' },
    ])
    expect(byChild.get('b')?.reason).toBe('user-fork')
    expect(byChild.get('b')?.atSeq).toBe(9)
  })
})

describe('childrenOf', () => {
  it('orders siblings by creation time', () => {
    const children = childrenOf(indexEdges(edges), 'a')
    expect(children.map((edge) => edge.sessionId)).toEqual(['c', 'b'])
  })

  it('is empty for a leaf', () => {
    expect(childrenOf(indexEdges(edges), 'd')).toEqual([])
  })
})

describe('lineageOf', () => {
  const byChild = indexEdges(edges)

  it('walks root first and always contains the session itself', () => {
    expect(lineageOf('d', byChild)).toEqual(['a', 'b', 'd'])
    expect(lineageOf('a', byChild)).toEqual(['a'])
  })

  it('keeps an orphan as its own root', () => {
    expect(lineageOf('e', byChild)).toEqual(['missing', 'e'])
  })

  it('breaks a cycle instead of looping', () => {
    const cyclic = indexEdges([
      { sessionId: 'x', parentSessionId: 'y', reason: 'user-fork' },
      { sessionId: 'y', parentSessionId: 'x', reason: 'user-fork' },
    ])
    expect(lineageOf('x', cyclic).length).toBeLessThanOrEqual(2)
  })
})

describe('nodeOf', () => {
  it('marks a missing parent as an orphan', () => {
    const node = nodeOf(edges[3]!, { known: new Set(['e']) })
    expect(node.orphan).toBe(true)
    expect(node.parentSessionId).toBe('missing')
  })

  it('treats an edge without a reason or cut as unrecorded', () => {
    const node = nodeOf(
      { sessionId: 'q', parentSessionId: 'a', reason: 'unknown' },
      { known: new Set(['a']) },
    )
    expect(node.sourceRecorded).toBe(false)
  })

  it('falls back to the recorded edge for a missing reason', () => {
    const node = nodeOf(
      { sessionId: 'q', parentSessionId: 'a', atSeq: 4 },
      { known: new Set(['a']) },
    )
    expect(node.reason).toBe('user-fork')
    expect(node.sourceRecorded).toBe(true)
  })
})

describe('subtreeOf', () => {
  const byChild = indexEdges(edges)

  it('visits breadth first so siblings stay adjacent', () => {
    const tree = subtreeOf('a', byChild, { known: new Set(['a', 'b', 'c', 'd', 'e']) })
    expect(tree.root).toBe('a')
    expect(tree.nodes.map((node) => node.sessionId)).toEqual(['c', 'b', 'd'])
    expect(tree.edges).toEqual([
      { parent: 'a', child: 'c', atSeq: 1 },
      { parent: 'a', child: 'b', atSeq: 3 },
      { parent: 'b', child: 'd', atSeq: 5 },
    ])
  })

  it('is a single node for a leaf', () => {
    const tree = subtreeOf('d', byChild, { known: new Set(['a', 'b', 'd']) })
    expect(tree.nodes).toEqual([])
  })
})

describe('rootsOf', () => {
  it('lists known sessions with no recorded parent', () => {
    expect(rootsOf(['a', 'b', 'z'], indexEdges(edges))).toEqual(['a', 'z'])
  })
})

describe('validateLabelName', () => {
  const labels = [{ seq: 4, name: 'auth-done' }]

  it('trims and accepts a fresh name', () => {
    expect(validateLabelName('  retry  ', labels, 9)).toEqual({ ok: true, name: 'retry' })
  })

  it('rejects empty, long and duplicate names', () => {
    expect(validateLabelName('   ', labels, 9)).toEqual({ ok: false, code: 'empty' })
    expect(validateLabelName('x'.repeat(65), labels, 9)).toEqual({ ok: false, code: 'too-long' })
    expect(validateLabelName('auth-done', labels, 9)).toEqual({ ok: false, code: 'duplicate' })
  })

  it('lets a label keep its own name', () => {
    expect(validateLabelName('auth-done', labels, 4)).toEqual({ ok: true, name: 'auth-done' })
  })
})
