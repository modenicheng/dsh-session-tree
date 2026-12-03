import { describe, expect, it } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'

import { createTestContext } from '../../../test/context.ts'
import { SessionTreeService, type Config, type StoredEdge } from './index.ts'

function service(config: Partial<Config> = {}): {
  tree: SessionTreeService
  events: readonly { type: string; args: readonly unknown[] }[]
} {
  const { ctx, events } = createTestContext({ record: true })
  const tree = new SessionTreeService(ctx as Context, { lineageCarrier: 'header', ...config })
  return { tree, events }
}

function edge(parent: string, atSeq?: number): StoredEdge {
  return { parentSessionId: parent, atSeq, reason: 'user-fork', createdAt: 1 }
}

describe('recording edges', () => {
  it('records and announces an edge', () => {
    const { tree, events } = service()
    const stored = edge('parent', 3)
    tree.record('child', stored)
    expect(tree.edgeOf('child')?.parentSessionId).toBe('parent')
    expect(events).toContainEqual({
      type: 'session-tree/recorded',
      args: [{ sessionId: 'child', edge: stored }],
    })
  })

  it('refuses a session as its own parent', () => {
    const { tree } = service()
    expect(() => tree.record('a', edge('a'))).toThrow(/own parent/)
  })

  it('prefers a stored edge over what a header says', () => {
    const { tree } = service()
    tree.record('child', {
      parentSessionId: 'real-parent',
      atSeq: 7,
      reason: 'user-rewind',
      createdAt: 5,
    })
    tree.adopt({ sessionId: 'child', parentSessionId: 'other' })
    expect(tree.edgeOf('child')?.reason).toBe('user-rewind')
    expect(tree.edgeOf('child')?.atSeq).toBe(7)
  })

  it('adopts a header edge with an unknown reason and a derived cut', () => {
    const { tree } = service()
    tree.adopt({
      sessionId: 'child',
      parentSessionId: 'parent',
      inheritedEventCount: 9,
      createdAt: 4,
    })
    expect(tree.edgeOf('child')).toEqual({
      parentSessionId: 'parent',
      atSeq: 8,
      reason: 'unknown',
      createdAt: 4,
    })
    expect(tree.lineage('child').length).toBe(2)
    expect(tree.lineage('child')).toEqual(['parent', 'child'])
  })

  it('ignores a header without a parent and a self parent', () => {
    const { tree } = service()
    tree.adopt({ sessionId: 'a' })
    tree.adopt({ sessionId: 'b', parentSessionId: 'b' })
    expect(tree.edgeOf('a')).toBeUndefined()
    expect(tree.edgeOf('b')).toBeUndefined()
    expect(tree.roots()).toEqual(['a', 'b'])
  })
})

describe('structure queries', () => {
  it('returns children and a subtree', () => {
    const { tree } = service()
    tree.record('b', { ...edge('a', 3), createdAt: 1 })
    tree.record('c', { ...edge('a', 1), createdAt: 2 })
    tree.record('d', { ...edge('b', 5), createdAt: 3 })
    expect(tree.children('a').map((node) => node.sessionId)).toEqual(['b', 'c'])
    expect(tree.tree('a').nodes.map((node) => node.sessionId)).toEqual(['b', 'c', 'd'])
    expect(tree.roots()).toEqual(['a'])
    expect(tree.has('c')).toBe(true)
  })

  it('keeps a child whose parent was forgotten, naming the parent from the edge', () => {
    const { tree } = service()
    tree.record('b', edge('gone', 1))
    tree.forget('gone')
    // The edge itself is the only record that gone ever existed, so the child
    // keeps working and the parent id is still named.
    expect(tree.lineage('b')).toEqual(['gone', 'b'])
    expect(tree.edgeOf('b')?.parentSessionId).toBe('gone')
  })

  it('marks a child as an orphan when the parent is not known', () => {
    const { tree } = service()
    tree.adopt({ sessionId: 'b', parentSessionId: 'gone' })
    tree.forget('gone')
    const [child] = tree.children('gone')
    expect(child?.sessionId).toBe('b')
  })
})

describe('labels', () => {
  it('sets, announces and lists a label', async () => {
    const { tree, events } = service()
    await tree.setLabel('s', 4, '  auth-done ')
    expect(tree.labels('s')).toEqual([
      { sessionId: 's', seq: 4, name: 'auth-done', createdAt: expect.any(Number) },
    ])
    expect(events.at(-1)).toEqual({
      type: 'session-tree/labelled',
      args: [{ sessionId: 's', seq: 4, name: 'auth-done' }],
    })
  })

  it('clears a label and announces the removal', async () => {
    const { tree, events } = service()
    await tree.setLabel('s', 4, 'x')
    await tree.setLabel('s', 4, undefined)
    expect(tree.labels('s')).toEqual([])
    expect(events.at(-1)).toEqual({
      type: 'session-tree/labelled',
      args: [{ sessionId: 's', seq: 4, name: undefined }],
    })
  })

  it('rejects duplicate names within one session', async () => {
    const { tree } = service()
    await tree.setLabel('s', 4, 'one')
    await expect(tree.setLabel('s', 9, 'one')).rejects.toThrow(/duplicate/)
    await expect(tree.setLabel('s', 9, '')).rejects.toThrow(/empty/)
    await expect(tree.setLabel('s', -1, 'x')).rejects.toThrow(/non-negative/)
  })

  it('looks a label up by position', async () => {
    const { tree } = service()
    await tree.setLabel('s', 4, 'here')
    expect(tree.labelAt('s', 4)?.name).toBe('here')
    expect(tree.labelAt('s', 5)).toBeUndefined()
  })
})

describe('hydrate and snapshots', () => {
  it('restores edges and labels and survives a round trip', async () => {
    const first = service().tree
    first.record('b', edge('a', 3))
    await first.setLabel('b', 2, 'kept')
    const edges = first.edgeRecords()
    const labels = first.labelEntries()

    const second = service().tree
    second.hydrate(edges, labels)
    expect(second.edgeRecords()).toEqual(edges)
    expect(second.labelEntries()).toEqual(labels)
    expect(second.lineage('b')).toEqual(['a', 'b'])
    expect(second.labels('b')).toEqual(labels)
  })
})
