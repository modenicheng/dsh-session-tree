import type { SessionTree, SessionTreeNode } from '@modenicheng/dsh-session-tree/types'
import type { ReactNode } from 'react'

import { sessionTreeApi, type RemoteClient } from '../remote.ts'
import { panelStyles } from './styles.ts'

// React reaches the browser through the host's module table, not through a
// package import: bundling it would load a second React into the page. The
// hooks are read from the page's module table at module-evaluation time, which
// is after the table has installed `window.React`.
const { useCallback, useEffect, useState } = window.React

/** Props a slot passes. */
export interface PanelProps {
  readonly ctx: {
    readonly remote: RemoteClient
    readonly locale: { t(key: string): string }
  }
  /** The session the host shows; the panel draws that session's whole tree. */
  readonly sessionId?: string
}

type PanelState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly tree: SessionTree }

/**
 * The sidebar panel: the tree rooted at the active session's root.
 *
 * Styling uses only theme tokens; class names are prefixed with `stree-` so
 * they cannot collide with host styles. Every string goes through the locale
 * service.
 */
export function SessionTreePanel({ ctx, sessionId }: PanelProps): ReactNode {
  const [state, setState] = useState<PanelState>({ kind: 'loading' })

  const load = useCallback(async () => {
    if (sessionId === undefined) {
      setState({ kind: 'ready', tree: { root: '', nodes: [], edges: [] } })
      return
    }
    try {
      const api = sessionTreeApi(ctx.remote)
      const lineage = await api.lineage(sessionId)
      const root = lineage[0] ?? sessionId
      setState({ kind: 'ready', tree: await api.tree(root) })
    } catch (error) {
      setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }, [ctx, sessionId])

  useEffect(() => {
    void load()
  }, [load])

  const title = ctx.locale.t('panel.title')
  return (
    <div className="stree-panel" role="region" aria-label={title}>
      {panelStyles()}
      <h2 className="stree-panel__title">{title}</h2>
      <Body state={state} ctx={ctx} />
    </div>
  )
}

function Body({ state, ctx }: { state: PanelState; ctx: PanelProps['ctx'] }): ReactNode {
  if (state.kind === 'loading') {
    return <p className="stree-panel__hint">{ctx.locale.t('panel.loading')}</p>
  }
  if (state.kind === 'error') {
    return (
      <p className="stree-panel__error" role="alert">
        {state.message}
      </p>
    )
  }
  if (state.tree.nodes.length === 0) {
    return <p className="stree-panel__hint">{ctx.locale.t('panel.empty')}</p>
  }
  return (
    <ul className="stree-list">
      {state.tree.nodes.map((node: SessionTreeNode) => (
        <li key={node.sessionId} className="stree-list__item">
          <Row node={node} ctx={ctx} />
        </li>
      ))}
    </ul>
  )
}

function Row({ node, ctx }: { node: SessionTreeNode; ctx: PanelProps['ctx'] }): ReactNode {
  return (
    <div className="stree-row" data-orphan={node.orphan ? 'true' : 'false'}>
      <span className="stree-row__id">{node.sessionId}</span>
      <span className="stree-row__meta">
        {ctx.locale.t(`panel.reason.${node.reason}`)}
        {node.atSeq === undefined ? '' : ` @ ${node.atSeq}`}
        {node.orphan ? ` · ${ctx.locale.t('panel.orphan')}` : ''}
      </span>
    </div>
  )
}
