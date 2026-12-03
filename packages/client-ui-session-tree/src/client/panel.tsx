/**
 * The sidebar panel body: the tree rooted at the current session's lineage
 * root, one Refresh control, and per-row actions — click a row to open that
 * session, branch from a node's cut point when its `atSeq` is known.
 *
 * Everything dynamic arrives through framework-injected props: the session
 * id (`sessionId`, a session-scope standard prop), the tab hook
 * (`useTabInfo`) and the plugin's business face (`api`, `openSession`),
 * registered by `apply` in `index.tsx`. Every string goes through `t`.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionTree, SessionTreeNode } from '@modenicheng/dsh-session-tree/types'

import type { SessionTreeApi } from '../remote.ts'
import type { DialogOrigin } from '../dialog.ts'
import { NS } from './locales.ts'
import { panelStyles } from './styles.ts'
import * as React from 'react'
import { BranchDialog } from './dialog.tsx'

/** The namespace-bound translate the framework injects for `locale: NS`. */
type Copy = PropsLocale<typeof NS>['t']

/** The plugin face `apply` injects beside the framework props. */
export interface SessionTreeInjected {
  /** The mounted `sessionTree` facade. */
  readonly api: SessionTreeApi
  /** Open a session in the main column. */
  readonly openSession: (sessionId: SessionId) => void
}

/** Props the keyed `sidebar.right.pane.tab` body receives. */
export type SessionTreePanelProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof NS> &
  SessionTreeInjected

type PanelState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly tree: SessionTree }

/** Depth of every node, walked from the root through the edge list. */
function depthsOf(tree: SessionTree): ReadonlyMap<string, number> {
  const parentOf = new Map<string, string>()
  for (const edge of tree.edges) parentOf.set(edge.child, edge.parent)
  const depths = new Map<string, number>([[tree.root, 0]])
  let changed = true
  while (changed) {
    changed = false
    for (const [child, parent] of parentOf) {
      const known = depths.get(parent)
      if (known === undefined || depths.get(child) !== undefined) continue
      depths.set(child, known + 1)
      changed = true
    }
  }
  return depths
}

/** Draw the tree in registration order, one branch row per recorded node. */
export function SessionTreePanel(props: SessionTreePanelProps): ReactNode {
  const { t, sessionId, api, openSession } = props
  const [state, setState] = useState<PanelState>({ kind: 'loading' })
  const [nonce, setNonce] = useState(0)
  const [origin, setOrigin] = useState<DialogOrigin | undefined>(undefined)

  const load = useCallback(async () => {
    try {
      const lineage = await api.lineage({ sessionId })
      const root = lineage[0] ?? sessionId
      setState({ kind: 'ready', tree: await api.tree({ sessionId: root }) })
    } catch (error) {
      setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }, [api, sessionId])

  useEffect(() => {
    setState({ kind: 'loading' })
    void load()
  }, [load, nonce])

  const title = t('panel.title')
  const depths = state.kind === 'ready' ? depthsOf(state.tree) : undefined
  return (
    <div className="stree-panel" role="region" aria-label={title}>
      {panelStyles(React)}
      <div className="stree-panel__toolbar">
        <h2 className="stree-panel__title">{title}</h2>
        <button
          type="button"
          className="stree-button"
          onClick={() => setNonce((value) => value + 1)}
        >
          {t('panel.refresh')}
        </button>
      </div>
      {state.kind === 'loading' ? (
        <p className="stree-panel__hint">{t('panel.loading')}</p>
      ) : undefined}
      {state.kind === 'error' ? (
        <p className="stree-panel__error" role="alert">
          {state.message}
        </p>
      ) : undefined}
      {state.kind === 'ready' && state.tree.nodes.length === 0 ? (
        <p className="stree-panel__hint">{t('panel.empty')}</p>
      ) : undefined}
      {state.kind === 'ready' && state.tree.nodes.length > 0 ? (
        <ul className="stree-list">
          {state.tree.nodes.map((node: SessionTreeNode) => (
            <li key={node.sessionId} className="stree-list__item">
              <Row
                node={node}
                depth={depths?.get(node.sessionId) ?? 0}
                current={node.sessionId === sessionId}
                t={t}
                onOpen={() => openSession(node.sessionId as SessionId)}
                onBranch={
                  node.atSeq === undefined
                    ? undefined
                    : () =>
                        setOrigin({
                          sessionId: node.parentSessionId,
                          messageSeq: node.atSeq as number,
                          boundary: 'continue-at',
                        })
                }
              />
            </li>
          ))}
        </ul>
      ) : undefined}
      {origin === undefined ? undefined : (
        <BranchDialog
          origin={origin}
          api={api}
          t={t}
          openSession={openSession}
          onClose={() => setOrigin(undefined)}
        />
      )}
    </div>
  )
}

/** One branch row: open the session, or start a branch from its cut point. */
function Row(props: {
  node: SessionTreeNode
  depth: number
  current: boolean
  t: Copy
  onOpen: () => void
  onBranch: (() => void) | undefined
}): ReactNode {
  const { node, depth, current, t, onOpen, onBranch } = props
  const reason = t(`panel.reason.${node.reason}`)
  const meta = [
    reason,
    node.atSeq === undefined ? '' : ` @ ${node.atSeq}`,
    node.orphan ? ` · ${t('panel.orphan')}` : '',
  ].join('')
  return (
    <div
      className="stree-row"
      data-current={current ? 'true' : 'false'}
      style={{ paddingLeft: 6 + depth * 12 }}
    >
      <button type="button" className="stree-row__main" onClick={onOpen}>
        <span className="stree-row__id">{node.sessionId}</span>
        <span className="stree-row__meta">{meta}</span>
      </button>
      {onBranch === undefined ? undefined : (
        <button
          type="button"
          className="stree-button"
          onClick={onBranch}
          aria-label={t('dialog.title')}
        >
          {t('dialog.title')}
        </button>
      )}
    </div>
  )
}
