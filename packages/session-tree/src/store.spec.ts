import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { DomainFacility, KvTable } from '@deepseek-ai/dsh-storage-domain'
import {
  SessionPersistenceRevision,
  type SessionPersistence,
  type SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import { SessionId } from '@deepseek-ai/dsh-session'

import { createTestContext } from '../../../test/context.ts'
import { Service } from '@deepseek-ai/cordis'
import { SessionTreeService, type StoredEdge } from './index.ts'
import {
  SESSION_TREE_DOMAIN,
  SessionTreeStore,
  type StoredEdgeRecord,
  type StoredLabel,
} from './store.ts'

/** Drain every pending write-behind promise: one macrotask flushes microtasks. */
const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

/** A `KvTable` over a plain `Map`: the domain runtime contract, minus durability. */
interface MemoryTable<V> extends KvTable<string, V> {
  readonly map: Map<string, V>
}

function memoryTable<V>(): MemoryTable<V> {
  const map = new Map<string, V>()
  return {
    map,
    get: (key) => map.get(key),
    entries: () => map.entries(),
    keys: () => map.keys(),
    get size(): number {
      return map.size
    },
    put: async (key, value) => {
      map.set(key, value)
    },
    delete: async (key) => map.delete(key),
    deleteMany: async (keys) => {
      let removed = 0
      for (const key of keys) if (map.delete(key)) removed += 1
      return removed
    },
    update: async (key, fn) => {
      const current = map.get(key)
      if (current === undefined) throw new Error(`missing-key: ${key}`)
      const next = fn(current)
      map.set(key, next)
      return next
    },
  }
}

/** A `DomainFacility` whose `open` hands back the in-memory tables. */
function memoryFacility(
  edges: MemoryTable<StoredEdgeRecord>,
  labels: MemoryTable<StoredLabel>,
  closes: number[],
): DomainFacility {
  const domain = {
    name: SESSION_TREE_DOMAIN.name,
    table(name: 'edges' | 'labels') {
      return name === 'edges' ? edges : labels
    },
    close: async () => {
      closes.push(1)
    },
  }
  return { open: async () => domain } as unknown as DomainFacility
}

/** A `SessionPersistence` that only lists preloaded snapshots. */
function memoryPersistence(snapshots: readonly SessionPersistenceSnapshot[]): SessionPersistence {
  return { list: async () => snapshots } as unknown as SessionPersistence
}

function snapshot(header: {
  id: string
  parentSession?: string
  isSeeded?: boolean
  createdAt?: number
}): SessionPersistenceSnapshot {
  return {
    header: {
      version: 4,
      id: SessionId(header.id),
      createdAt: header.createdAt ?? 1,
      isSeeded: header.isSeeded ?? false,
      ...(header.parentSession === undefined
        ? {}
        : { parentSession: SessionId(header.parentSession) }),
    },
    revision: SessionPersistenceRevision('rev'),
  }
}

interface Harness {
  ctx: Context
  edges: MemoryTable<StoredEdgeRecord>
  labels: MemoryTable<StoredLabel>
  /** Domain close calls, one entry each. */
  readonly closes: number[]
  /** Every warning the service logged, format and params joined. */
  readonly warnings: string[]
}

function harness(
  options: {
    storage?: boolean
    snapshots?: readonly SessionPersistenceSnapshot[]
    prepare?: (h: Harness) => void
  } = {},
): Harness {
  const { ctx } = createTestContext()
  const edges = memoryTable<StoredEdgeRecord>()
  const labels = memoryTable<StoredLabel>()
  const closes: number[] = []
  const warnings: string[] = []
  const h: Harness = { ctx, edges, labels, closes, warnings }
  if (options.storage !== false) {
    ctx.provide('storageDomain', memoryFacility(edges, labels, closes))
  }
  if (options.snapshots !== undefined) {
    ctx.provide('sessionPersistence', memoryPersistence(options.snapshots))
  }
  const warn = ctx.logger.warn.bind(ctx.logger)
  vi.spyOn(ctx.logger, 'warn').mockImplementation((format, ...params) => {
    warnings.push([format, ...params].map(String).join(' '))
    warn(format, ...params)
  })
  options.prepare?.(h)
  return h
}

/** Build the service over a harness and activate it the way Cordis does. */
async function started(
  options: {
    storage?: boolean
    snapshots?: readonly SessionPersistenceSnapshot[]
    prepare?: (h: Harness) => void
  } = {},
): Promise<{ tree: SessionTreeService } & Harness> {
  const h = harness(options)
  const tree = new SessionTreeService(h.ctx, { lineageCarrier: 'header' })
  // Cordis runs `[Service.init]` after construction; a `start()` method would
  // never be called, which is exactly the defect this test guards against.
  await tree[Service.init]()
  return { tree, ...h }
}

function edge(parent: string, atSeq?: number): StoredEdge {
  return { parentSessionId: parent, atSeq, reason: 'user-fork', createdAt: 1 }
}

describe('storage domain declaration', () => {
  it('declares the session_tree domain with two tables', () => {
    expect(SESSION_TREE_DOMAIN.name).toBe('session_tree')
    expect(SESSION_TREE_DOMAIN.version).toBe(1)
    expect(SESSION_TREE_DOMAIN.layout).toBe('per-record')
    expect(Object.keys(SESSION_TREE_DOMAIN.tables).sort()).toEqual(['edges', 'labels'])
  })

  it('opens the domain and round-trips records', async () => {
    const { ctx, edges, labels, closes } = harness()
    const store = await SessionTreeStore.open(ctx)
    await store.putEdge({
      sessionId: 'child',
      parentSessionId: 'parent',
      atSeq: 3,
      reason: 'user-fork',
      createdAt: 10,
    })
    await store.putLabel({ sessionId: 'child', seq: 2, name: 'here', createdAt: 11 })
    expect(store.edges()).toEqual([
      {
        sessionId: 'child',
        parentSessionId: 'parent',
        atSeq: 3,
        reason: 'user-fork',
        createdAt: 10,
      },
    ])
    expect(store.labels()).toEqual([{ sessionId: 'child', seq: 2, name: 'here', createdAt: 11 }])
    expect(edges.map.size).toBe(1)
    expect(labels.map.size).toBe(1)
    await store.deleteLabel('child', 2)
    expect(store.labels()).toEqual([])
    expect(await store.deleteEdge('child')).toBe(true)
    expect(store.edges()).toEqual([])
    expect(closes).toEqual([])
    await store.close()
    expect(closes.length).toBe(1)
  })
})

describe('start()', () => {
  it('hydrates edges and labels from the domain into the registry', async () => {
    const { tree } = await started({
      prepare: (h) => {
        h.edges.map.set('child', {
          sessionId: 'child',
          parentSessionId: 'parent',
          atSeq: 3,
          reason: 'user-fork',
          createdAt: 10,
        })
        h.labels.map.set('child#2', { sessionId: 'child', seq: 2, name: 'kept', createdAt: 11 })
      },
    })
    expect(tree.edgeOf('child')).toEqual({
      parentSessionId: 'parent',
      atSeq: 3,
      reason: 'user-fork',
      createdAt: 10,
    })
    expect(tree.labels('child')).toEqual([
      { sessionId: 'child', seq: 2, name: 'kept', createdAt: 11 },
    ])
    expect(tree.lineage('child')).toEqual(['parent', 'child'])
  })

  it('adopts the stored headers listed by session persistence', async () => {
    const { tree } = await started({
      snapshots: [
        snapshot({ id: 'child', parentSession: 'parent', isSeeded: true, createdAt: 42 }),
      ],
    })
    expect(tree.edgeOf('child')).toEqual({
      parentSessionId: 'parent',
      atSeq: undefined,
      reason: 'unknown',
      createdAt: 42,
    })
    expect(tree.lineage('child')).toEqual(['parent', 'child'])
  })

  it('keeps a stored edge over what the listed header says', async () => {
    const { tree } = await started({
      snapshots: [snapshot({ id: 'child', parentSession: 'header-parent' })],
      prepare: (h) => {
        h.edges.map.set('child', {
          sessionId: 'child',
          parentSessionId: 'stored-parent',
          reason: 'user-rewind',
          createdAt: 10,
        })
      },
    })
    expect(tree.edgeOf('child')?.parentSessionId).toBe('stored-parent')
    expect(tree.edgeOf('child')?.reason).toBe('user-rewind')
  })

  it('works in memory when the storage domain is absent', async () => {
    const { tree, edges, warnings } = await started({
      storage: false,
      snapshots: [snapshot({ id: 'child', parentSession: 'parent' })],
    })
    expect(tree.edgeOf('child')?.parentSessionId).toBe('parent')
    tree.record('b', edge('a', 1))
    expect(tree.edgeOf('b')?.parentSessionId).toBe('a')
    await settle()
    expect(edges.map.size).toBe(0)
    expect(warnings).toEqual([])
  })

  it('closes the domain when the owning context is disposed', async () => {
    const { ctx, closes } = await started()
    expect(closes).toEqual([])
    await ctx.fiber.dispose()
    expect(closes.length).toBe(1)
  })
})

describe('write-through', () => {
  it('writes a recorded edge to the domain table', async () => {
    const { tree, edges, warnings } = await started()
    tree.record('child', {
      parentSessionId: 'parent',
      atSeq: 3,
      reason: 'user-fork',
      createdAt: 5,
    })
    await settle()
    expect(edges.map.get('child')).toEqual({
      sessionId: 'child',
      parentSessionId: 'parent',
      atSeq: 3,
      reason: 'user-fork',
      createdAt: 5,
    })
    expect(warnings).toEqual([])
  })

  it('writes a label through and deletes it when cleared', async () => {
    const { tree, labels } = await started()
    await tree.setLabel('s', 4, 'here')
    await settle()
    expect([...labels.map.values()]).toEqual([
      { sessionId: 's', seq: 4, name: 'here', createdAt: expect.any(Number) },
    ])
    await tree.setLabel('s', 4, undefined)
    await settle()
    expect([...labels.map.values()]).toEqual([])
    expect(labels.map.size).toBe(0)
  })

  it('warns instead of throwing when a write-through rejects', async () => {
    const { tree, edges, warnings } = await started()
    edges.put = async () => {
      throw new Error('medium offline')
    }
    expect(() => tree.record('child', edge('parent', 1))).not.toThrow()
    await settle()
    expect(warnings.some((line) => line.includes('medium offline'))).toBe(true)
  })
})

describe('api-session/added adoption', () => {
  it('adopts an unknown-reason edge and leaves the cut unknown', async () => {
    const { ctx, tree, edges } = await started()
    ctx.emit('api-session/added', { sessionId: 'child', parentSessionId: 'parent' })
    expect(tree.edgeOf('child')).toEqual({
      parentSessionId: 'parent',
      atSeq: undefined,
      reason: 'unknown',
      createdAt: 0,
    })
    // The summary carries no inherited event count, so `atSeq` stays unknown.
    expect(tree.edgeOf('child')?.atSeq).toBeUndefined()
    // Adoption is memory-only: nothing lands in the domain.
    await settle()
    expect([...edges.map.values()]).toEqual([])
  })

  it('only marks a session known when the event names no parent', async () => {
    const { ctx, tree } = await started()
    ctx.emit('api-session/added', { sessionId: 'root' })
    expect(tree.has('root')).toBe(true)
    expect(tree.edgeOf('root')).toBeUndefined()
    expect(tree.roots()).toContain('root')
  })
})
