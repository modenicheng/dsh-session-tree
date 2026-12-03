/**
 * The browser half of the session-tree Client plugin.
 *
 * Registration shape (see ADR 0005): the module table calls this file's factory
 * once, with `require` bound to the host's module table. The factory must stay
 * free of side effects; everything is registered through `apply`, which the
 * harness owns and disposes as an effect.
 *
 * The concrete slot ids and their props are recorded in ADR 0005 once the
 * installed `dsh-client-ui-sidebar-right` and `dsh-client-ui-conversation`
 * sources are read (`docs/unverified.md` U9). Until then this module registers
 * the pieces it owns and renders nothing into a slot it has not verified.
 */

import { SessionTreePanel } from './panel.tsx'
import type { RemoteClient } from '../remote.ts'

/** What the module table passes to the factory. */
export interface ModuleTable {
  (id: 'react' | 'react-dom' | (string & {})): unknown
}

export interface ClientContext {
  readonly remote: RemoteClient
  /** The harness slot service; a slot renders this plugin's components. */
  readonly slots: {
    inject(owner: string, register: () => () => void): void
    register(
      slot: { readonly name: string; readonly id: string; readonly order?: number },
      component: unknown,
    ): () => void
  }
  readonly locale: {
    t(key: string): string
  }
  effect(fn: () => (() => void) | void): () => void
}

/**
 * Build the plugin module. Exported so tests can call it with a fake table and
 * a fake slot service instead of a real browser.
 */
export interface ClientPlugin {
  readonly inject: readonly string[]
  readonly apply: (ctx: ClientContext) => void
}

export function createPlugin(table: ModuleTable): ClientPlugin {
  const React = table('react') as typeof window.React
  return {
    inject: ['slots', 'remote', 'locale'],
    apply(ctx) {
      ctx.effect(() => {
        const dispose = ctx.slots.register(
          { name: 'sidebar.right.panel', id: 'session-tree', order: 50 },
          () => React.createElement(SessionTreePanel, { ctx }),
        )
        return dispose
      })
    },
  }
}

/** The id this plugin registers its factory under (the package name). */
export const moduleId = '@modenicheng/dsh-client-ui-session-tree'
