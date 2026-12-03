import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteResult, TypertRemoteMethodSpec } from '@deepseek-ai/dsh-typert-protocol/types'

import { SESSION_TREE_REMOTE_INFO, SESSION_TREE_REMOTE_SPEC, unwrap } from './remote.ts'

const ENDPOINTS = [
  'sessionTree/defaults',
  'sessionTree/fork',
  'sessionTree/labels',
  'sessionTree/lineage',
  'sessionTree/setLabel',
  'sessionTree/tree',
] as const

/** The spec entry of one endpoint, widened to the declared method shape. */
function methodOf(endpoint: (typeof ENDPOINTS)[number]): TypertRemoteMethodSpec {
  const method = SESSION_TREE_REMOTE_SPEC.methods[endpoint]
  if (method === undefined) throw new Error(`missing endpoint ${endpoint}`)
  return method
}

const forkResult = {
  childSessionId: 'session-child',
  atSeq: 12,
  tail: 'summarize',
  summary: { status: 'injected', seq: 13, chars: 420 },
  summarizer: { mode: 'fixed', provider: 'bifrost', model: 'deepseek-flash' },
  extraHostField: true,
}

const sessionTree = {
  root: 'session-root',
  nodes: [
    {
      sessionId: 'session-root',
      parentSessionId: 'session-root',
      reason: 'user-fork',
      createdAt: 1_700_000_000_000,
      orphan: false,
      sourceRecorded: true,
    },
  ],
  edges: [{ parent: 'session-root', child: 'session-child', atSeq: 12 }],
}

describe('SESSION_TREE_REMOTE_SPEC', () => {
  it('declares exactly the six endpoints of the Host owner', () => {
    expect(Object.keys(SESSION_TREE_REMOTE_SPEC.methods).sort()).toEqual([...ENDPOINTS].sort())
    expect(SESSION_TREE_REMOTE_SPEC.package).toBe('@modenicheng/dsh-client-ui-session-tree')
  })

  it('carries one `request` parameter per method', () => {
    for (const endpoint of ENDPOINTS) {
      const method = methodOf(endpoint)
      expect(method.parameters.map((parameter) => parameter.name)).toEqual(['request'])
      expect(method.parameters.every((parameter) => parameter.source === 'json')).toBe(true)
      expect(method.invocation).toEqual({ kind: 'direct' })
    }
  })

  it('declares the cancellation slot only on fork, as the trailing signal', () => {
    for (const endpoint of ENDPOINTS) {
      const method = methodOf(endpoint)
      if (endpoint === 'sessionTree/fork') {
        expect(method.cancellation).toEqual({ parameter: 'signal' })
      } else {
        expect(method.cancellation).toBeUndefined()
      }
    }
  })

  it('carries a strict result codec with a zod factory on every method', () => {
    for (const endpoint of ENDPOINTS) {
      const result = methodOf(endpoint).result
      expect(result.mode).toBe('strict')
      expect(typeof result.typeSymbol).toBe('string')
      expect(result.create()).toBeInstanceOf(z.ZodType)
    }
  })
})

describe('result schemas', () => {
  it('accepts a valid ForkResult with host-only extra fields and rejects garbage', () => {
    const schema = methodOf('sessionTree/fork').result.create()
    expect(schema.parse(forkResult)).toMatchObject({
      childSessionId: 'session-child',
      tail: 'summarize',
    })
    expect(() => schema.parse({ childSessionId: 1 })).toThrow()
    expect(() => schema.parse('nope')).toThrow()
  })

  it('accepts a valid SessionTree and rejects one with wrong node shapes', () => {
    const schema = methodOf('sessionTree/tree').result.create()
    expect(schema.parse(sessionTree)).toMatchObject({ root: 'session-root' })
    expect(() => schema.parse({ ...sessionTree, nodes: [{ sessionId: 'x' }] })).toThrow()
  })

  it('accepts a lineage of strings and rejects other arrays', () => {
    const schema = methodOf('sessionTree/lineage').result.create()
    expect(schema.parse(['a', 'b'])).toEqual(['a', 'b'])
    expect(() => schema.parse([1])).toThrow()
  })

  it('accepts ForkDefaults with `ask` or a policy and rejects an unknown policy', () => {
    const schema = methodOf('sessionTree/defaults').result.create()
    expect(
      schema.parse({
        tailPolicy: 'ask',
        summarizer: { mode: 'session' },
        candidates: [{ provider: 'bifrost', model: 'deepseek-flash', contextWindow: 1_000_000 }],
      }),
    ).toMatchObject({ tailPolicy: 'ask' })
    expect(() => schema.parse({ tailPolicy: 'sometimes' })).toThrow()
  })
})

describe('request schemas', () => {
  it('validates the fork body and rejects a missing or malformed request', () => {
    const codec = methodOf('sessionTree/fork').parameters[0]?.codec.create()
    expect(
      codec?.parse({ sessionId: 's1', boundary: { kind: 'redo-turn', seq: 12 }, tail: 'discard' }),
    ).toMatchObject({ sessionId: 's1' })
    expect(() => codec?.parse({ boundary: { kind: 'redo-turn', seq: 12 } })).toThrow()
    expect(() => codec?.parse({ sessionId: 's1', boundary: { kind: 'nope', seq: 1 } })).toThrow()
    const strict = methodOf('sessionTree/tree').parameters[0]?.strictCodec.create()
    expect(strict?.parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' })
    expect(() => strict?.parse({})).toThrow()
  })
})

describe('createTypertRemoteInfo', () => {
  it('builds one mounted method per endpoint over the real zod runtime', () => {
    const info = createTypertRemoteInfo(SESSION_TREE_REMOTE_SPEC, z)
    expect(Object.keys(info.methods).sort()).toEqual([...ENDPOINTS].sort())
    expect(info.descriptors).toHaveLength(ENDPOINTS.length)
    for (const descriptor of info.descriptors) {
      expect(descriptor.namespace).toBe('sessionTree')
      expect(descriptor.id.startsWith(`${SESSION_TREE_REMOTE_SPEC.package}#sessionTree/`)).toBe(
        true,
      )
    }
    expect(SESSION_TREE_REMOTE_INFO.descriptors).toHaveLength(ENDPOINTS.length)
  })
})

describe('unwrap', () => {
  it('returns the value of the ok branch', () => {
    expect(unwrap({ ok: true, value: 42 })).toBe(42)
  })

  it('throws an Error carrying the failure code and message', () => {
    const failure: RemoteResult<never> = {
      ok: false,
      error: new RemoteError('gateway/internal', 'boom', {}),
    }
    expect(() => unwrap(failure)).toThrow(/^gateway\/internal: boom$/)
  })
})
