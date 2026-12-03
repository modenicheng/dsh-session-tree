/**
 * The「回退上一轮 / Rewind last turn」header action (T10 spec item 2).
 *
 * Registered in the `conversation.session.header.actions` seat, whose owner
 * renders entries as title-adjacent buttons. The seat's own band clips
 * overflow, so the branch dialog this action opens portals to
 * `document.body`. The rewind target is the newest turn that records a
 * `user/message`, read from the `sessionTimeline` projection value through the
 * framework's standard `useProjection` hook; the branch dialog itself is the
 * tree panel's, driven with a `redo-turn` origin exactly like the timeline
 * rows use.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: standard props of session-scoped conversation slots.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: merges sessionTimeline into SessionProjectionMap for useProjection.
import type {} from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTree } from '@modenicheng/dsh-session-tree/types'
import { BranchDialog } from '@modenicheng/dsh-client-ui-session-tree/src/client/dialog.tsx'
import type { SessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'
import type { DialogOrigin } from '@modenicheng/dsh-client-ui-session-tree/src/dialog.ts'
// Type-only: the branch dialog's translate namespace ('sessionTree') merge.
import type {} from '@modenicheng/dsh-client-ui-session-tree/src/client/locales.ts'

import { latestPromptTurn, rewindBlockOf } from '../rows.ts'
import { NS } from './locales.ts'
import { styles } from './styles.ts'

/** The translate bound to this plugin's namespace. */
type Copy = TranslateNS<typeof NS>
/** The translate bound to the sibling branch dialog's namespace. */
type DialogCopy = TranslateNS<'sessionTree'>

/** Business face injected at registration time. */
export interface HeaderRewindInjected {
  readonly treeApi: SessionTreeApi | undefined
  readonly dialogT: DialogCopy
  readonly openSession: (sessionId: SessionId) => void
}

/** Full props of the header action entry. */
export type HeaderRewindProps = PropsRuntime<'conversation.session.header.actions'> &
  HeaderRewindInjected & { readonly t: Copy }

/** The「回退上一轮」button and its portal dialog. */
export function HeaderRewindAction(props: HeaderRewindProps): ReactNode {
  const { sessionId, useProjection, useSession, t, dialogT, treeApi, openSession } = props
  const [origin, setOrigin] = useState<DialogOrigin | undefined>(undefined)
  const [tree, setTree] = useState<SessionTree | undefined>(undefined)
  const loadTree = useCallback(async () => {
    if (sessionId === undefined || treeApi === undefined) return
    try {
      const lineage = await treeApi.lineage({ sessionId })
      setTree(await treeApi.tree({ sessionId: lineage[0] ?? sessionId }))
    } catch {
      setTree(undefined)
    }
  }, [sessionId, treeApi])
  useEffect(() => {
    void loadTree()
  }, [loadTree])
  if (sessionId === undefined || treeApi === undefined) return null
  const view = useProjection('sessionTimeline')
  const running = useSession?.((snapshot) => snapshot.running) ?? false
  const latest = view === undefined ? undefined : latestPromptTurn(view)
  const cuts =
    tree?.nodes
      .filter((node) => node.parentSessionId === sessionId && node.atSeq !== undefined)
      .map((node) => node.atSeq as number) ?? []
  const block =
    view === undefined || latest === undefined
      ? 'noPrompt'
      : rewindBlockOf(latest, cuts, running, view.headSeq)
  const disabled = block !== false
  const reason =
    block === 'running'
      ? t('header.rewindDisabled.running')
      : block === 'branched'
        ? t('header.rewindDisabled.branched')
        : t('header.rewindDisabled.noTurn')

  return (
    <>
      <button
        type="button"
        style={disabled ? styles.buttonDisabled : styles.button}
        disabled={disabled}
        title={disabled ? reason : t('header.rewind')}
        onClick={() => {
          if (latest?.userMessageSeq === undefined) return
          setOrigin({ sessionId, messageSeq: latest.userMessageSeq, boundary: 'redo-turn' })
        }}
      >
        {t('header.rewind')}
      </button>
      {origin === undefined
        ? null
        : createPortal(
            <BranchDialog
              origin={origin}
              api={treeApi}
              t={dialogT}
              openSession={openSession}
              onClose={() => setOrigin(undefined)}
            />,
            document.body,
          )}
    </>
  )
}
