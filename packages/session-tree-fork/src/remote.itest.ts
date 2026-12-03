/**
 * The Remote contract, checked against the harness runtime.
 *
 * `@Remote` cannot be used as decorator syntax in this repository (see
 * `./remote-mark.ts`), so the Controller marks its methods imperatively. This
 * test proves the Gateway's own discovery (`remoteMethods`) reads exactly the
 * six endpoints, with the parameter names the source-mode parser will turn
 * into wire fields — the one fact a rename would silently break.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'

import { SessionTreeService } from '@modenicheng/dsh-session-tree'
import SessionTreeForkService, { type Config } from './index.ts'

const config: Config = {
  tailPolicy: 'ask',
  summarizer: { mode: 'session' },
  defaultReason: 'user-fork',
}

// The default export is the class after `remoteMarked(...)`, which TypeScript
// sees as a value; its instances are typed through the named class export.
type ForkService = InstanceType<typeof SessionTreeForkService>

function live(): ForkService {
  const ctx = new Context()
  new SessionTreeService(ctx, { lineageCarrier: 'header' })
  ctx.provide('sessionQuery', {
    observeSession: async () => ({ header: {}, events: [], projections: undefined }),
  })
  ctx.provide('agents', { get: () => undefined, create: async () => ({}) })
  return new SessionTreeForkService(ctx, config)
}

describe('SessionTreeForkService as a Remote owner', () => {
  it('binds the sessionTree namespace the Gateway reads through typertRemote', () => {
    const binding = live().typertRemote
    expect(binding.namespace).toBe('sessionTree')
    expect(binding.serviceKey).toBe('sessionTreeFork')
  })

  it('exposes exactly the six endpoints the Client contribution mounts', () => {
    const methods = remoteMethods(live())
      .map((marker) => marker.exportName ?? marker.method)
      .sort()
    expect(methods).toEqual(['defaults', 'fork', 'labels', 'lineage', 'setLabel', 'tree'])
  })

  it('declares every marker as a direct invocation (no Context receiver)', () => {
    for (const marker of remoteMethods(live())) {
      expect(marker.invocation).toEqual({ kind: 'direct' })
      expect(marker.mode).toBeUndefined()
    }
  })

  it('keeps `signal` as the trailing parameter of fork so the Gateway fills its cancellation slot', () => {
    expect(SessionTreeForkService.prototype.fork.length).toBe(2)
    const prototype = SessionTreeForkService.prototype as unknown as Record<string, unknown>
    for (const name of ['tree', 'lineage', 'labels', 'setLabel'] as const) {
      expect(prototype[name]).toBeTypeOf('function')
    }
  })

  it('names every wire parameter `request`, which is the wire field the Client schema mirrors', () => {
    // The Gateway's source-mode parser reads parameter NAMES off
    // `Function.prototype.toString` and matches the wire args against that set
    // exactly. A `_request` here once made the Client send a field the
    // descriptor rejected ("args do not match the descriptor's field set").
    const parameterNames = (method: unknown): readonly string[] => {
      const source = Function.prototype.toString.call(method)
      const open = source.indexOf('(')
      const close = source.indexOf(')', open)
      return source
        .slice(open + 1, close)
        .split(',')
        .map((part) => part.trim().split(/[:?=]/)[0]?.trim() ?? '')
        .filter((part) => part !== '')
    }
    const prototype = SessionTreeForkService.prototype as unknown as Record<string, unknown>
    for (const name of ['fork', 'tree', 'lineage', 'labels', 'setLabel', 'defaults'] as const) {
      const names = parameterNames(prototype[name])
      expect(names[0], name).toBe('request')
      expect(names.slice(1), name).toEqual(name === 'fork' ? ['signal'] : [])
    }
  })
})
