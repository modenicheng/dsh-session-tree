/**
 * The per-turn「⋯」menu trigger under a turn, opening DSH's own context menu.
 *
 * Registered in `conversation.chat.turnTail`, the seat the Chat view renders
 * right beside each turn's action row and hands `{ turn, seq, openFile }` —
 * the same `seq` it passes to its own inline `forkAt(seq)`. The first draft
 * opened a modal dialog on click; the user asked for the page's own grammar
 * instead, so the entry is the host's `contextMenu.button` factory (the same
 * ellipsis the conversation header's「更多」uses), bound to a `sessionTurn`
 * target that carries the rewind facts computed here from the projection.
 * The actions live in `menu.ts`.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: standard props of session-scoped slots.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// The owner props the Chat view hands each turn-tail entry.
import type { TurnTailOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
// Type-only: merges sessionTimeline into SessionProjectionMap for useProjection.
import type {} from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTimelineTurnSegment } from '@modenicheng/dsh-session-tree-projection/types'
import type { SessionTree } from '@modenicheng/dsh-session-tree/types'
import type { SessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'

import { childCuts, rewindBlockOf } from '../rows.ts'
import type { RewindBlock } from '../rows.ts'
import type { DialogCopy } from './menu.ts'
import { styles } from './styles.ts'

/** The translate bound to this plugin's namespace. */
type Copy = import('@deepseek-ai/dsh-client-ui-slots').TranslateNS<'sessionTimeline'>

/** Business face injected at registration time. */
export interface TurnRewindInjected {
  readonly treeApi: SessionTreeApi | undefined
  readonly dialogT: DialogCopy
  readonly openSession: (sessionId: SessionId) => void
}

/** Full props of the turn-tail entry: Chat's owner props, the session's standard
 * props, the render factories every slot gets, ours. */
export type TurnRewindProps = PropsRuntime<'conversation.chat.turnTail'> &
  PropsRenderFactories &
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

/** Facts the trigger computes and hands to the menu through the target. */
export interface TurnTargetFacts {
  readonly userMessageSeq?: number
  readonly block: RewindBlock
}

/** Derive the target facts from the projection view and the child-cut map. */
export function factsOf(
  view:
    | { readonly segments: readonly { readonly kind: string }[]; readonly headSeq: number }
    | undefined,
  tree: SessionTree | undefined,
  sessionId: string,
  seq: number,
  running: boolean,
): TurnTargetFacts {
  if (view === undefined) return { block: 'noPrompt' }
  const segment = turnAtSeq(view.segments, seq, view.headSeq)
  if (segment === undefined) return { block: 'noPrompt' }
  const block = rewindBlockOf(
    segment,
    childCuts(tree ?? { nodes: [] }, sessionId),
    running,
    view.headSeq,
  )
  return { userMessageSeq: segment.userMessageSeq, block }
}

/** The「⋯」trigger; the menu's actions come from the `sessionTurn` contribution. */
export function TurnRewindAction(props: TurnRewindProps): ReactNode {
  const { sessionId, seq, turn, t, treeApi, useProjection, useSession, renderFactorySlot } = props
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
  if (sessionId === undefined) return null
  const view = useProjection('sessionTimeline')
  const running = useSession?.((snapshot) => snapshot.running) ?? false
  const facts = factsOf(view, tree, sessionId, seq, running)
  return (
    <div style={styles.turnActionRow}>
      {renderFactorySlot('contextMenu.button', {
        target: { kind: 'sessionTurn', value: { sessionId, seq, turn: turn.turn, ...facts } },
        label: t('turn.menu'),
        size: 'sm',
      })}
    </div>
  )
}
