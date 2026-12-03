/**
 * The「回退到这一轮 / Rewind to this turn」action on a turn's tail.
 *
 * Registered in `conversation.chat.turnTail`, the seat the Chat view renders
 * right under each turn's action row (the `18:21 [copy]` strip) and hands
 * `{ turn, seq, openFile }` — the same `seq` it passes to its own inline
 * `forkAt(seq)`. The user asked for the button on the message, not in the
 * header; an earlier draft put a session-level「回退上一轮」in the title bar,
 * which is the opposite of where someone looking at a message reaches.
 *
 * The turn segment that contains `seq` comes from the `sessionTimeline`
 * projection value (the Client never folds events, FR-L4); the rewind
 * target is that turn's `user/message`, so the dialog opens with a
 * `redo-turn` origin exactly like the timeline rows. The dialog portals to
 * `document.body` because the chat row clips overflow.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: standard props of session-scoped slots.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// The owner props the Chat view hands each turn-tail entry: `{ turn, seq, openFile }`.
import type { TurnTailOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
// Type-only: merges sessionTimeline into SessionProjectionMap for useProjection.
import type {} from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTimelineTurnSegment } from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTree } from '@modenicheng/dsh-session-tree/types'
import { BranchDialog } from '@modenicheng/dsh-client-ui-session-tree/src/client/dialog.tsx'
import type { SessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'
import type { DialogOrigin } from '@modenicheng/dsh-client-ui-session-tree/src/dialog.ts'
// Type-only: the branch dialog's translate namespace ('sessionTree') merge.
import type {} from '@modenicheng/dsh-client-ui-session-tree/src/client/locales.ts'

import { childCuts, rewindBlockOf } from '../rows.ts'
import { NS } from './locales.ts'
import { styles } from './styles.ts'

/** The translate bound to this plugin's namespace. */
type Copy = TranslateNS<typeof NS>
/** The translate bound to the sibling branch dialog's namespace. */
type DialogCopy = TranslateNS<'sessionTree'>

/** Business face injected at registration time. */
export interface TurnRewindInjected {
  readonly treeApi: SessionTreeApi | undefined
  readonly dialogT: DialogCopy
  readonly openSession: (sessionId: SessionId) => void
}

/** Full props of the turn-tail action entry: Chat's owner props, the session's standard props, ours. */
export type TurnRewindProps = PropsRuntime<'conversation.chat.turnTail'> &
  TurnTailOwnerProps &
  TurnRewindInjected & { readonly t: Copy }

/** The turn segment whose `[fromSeq, toSeq]` contains `seq` (`toSeq < 0` = open, through `headSeq`). */
export function turnAtSeq(
  segments: readonly { readonly kind: string }[],
  seq: number,
  headSeq: number,
): SessionTimelineTurnSegment | undefined {
  for (const segment of segments) {
    if (segment.kind !== 'turn') continue
    const turn = segment as SessionTimelineTurnSegment
    const toSeq = turn.toSeq < 0 ? headSeq : turn.toSeq
    if (turn.fromSeq <= seq && seq <= toSeq) return turn
  }
  return undefined
}

/** The「回退到这一轮」button and its portal dialog. */
export function TurnRewindAction(props: TurnRewindProps): ReactNode {
  const { sessionId, seq, useProjection, useSession, t, dialogT, treeApi, openSession } = props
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
  const segment = view === undefined ? undefined : turnAtSeq(view.segments, seq, view.headSeq)
  const block =
    view === undefined || segment === undefined
      ? 'noPrompt'
      : rewindBlockOf(segment, childCuts(tree ?? { nodes: [] }, sessionId), running, view.headSeq)
  const disabled = block !== false
  const reason =
    block === 'running'
      ? t('turn.rewindDisabled.running')
      : block === 'branched'
        ? t('turn.rewindDisabled.branched')
        : t('turn.rewindDisabled.noPrompt')

  return (
    <div style={styles.turnActionRow}>
      <button
        type="button"
        style={disabled ? styles.turnActionButtonDisabled : styles.turnActionButton}
        disabled={disabled}
        aria-label={t('turn.rewind')}
        title={disabled ? reason : t('turn.rewind')}
        onClick={() => {
          if (segment?.userMessageSeq === undefined) return
          setOrigin({ sessionId, messageSeq: segment.userMessageSeq, boundary: 'redo-turn' })
        }}
      >
        {/* A left-hooking arrow: "go back to here". Inline SVG so the plugin
            needs nothing from the browser module table beyond React. */}
        <svg
          style={styles.turnActionGlyph}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6.5 3.5 3 7l3.5 3.5" />
          <path d="M3 7h6a4 4 0 0 1 4 4v1.5" />
        </svg>
        {t('turn.rewind')}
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
    </div>
  )
}
