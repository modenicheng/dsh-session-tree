/**
 * The `sessionTurn` context-menu target and the actions contributed for it.
 *
 * DSH's context menu (`dsh-client-ui-context-menu`) is a shared popup whose
 * target families live in the merge-extensible `ContextMenuTargetMap`; the
 * conversation header's「更多」and the workspace row menu are both the same
 * `contextMenu.button` factory bound to a target. This module adds one family
 * — a turn of a session, carrying the facts the per-turn trigger already
 * computed — and `contributeTurnMenu` registers the rewind actions for it
 * through `ctx.contextMenus.register`, so the per-turn「⋯」opens the host's
 * own menu instead of a dialog.
 *
 * The trigger (a React component) reads the `sessionTimeline` projection and
 * puts `{ userMessageSeq, block }` INTO the target, so `resolve` is a pure
 * function of the captured target and touches neither React nor a hook.
 * Rewind goes straight to `sessionTree.fork` with the chosen tail policy; a
 * menu item is a decision, not a form, so the summarizer is whatever the Host
 * row's Config pins. The timeline View's row button still opens the full
 * dialog when a per-branch model choice is wanted.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: ctx.contextMenus on the browser root context and the target map.
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { MenuAction } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

import type { RewindBlock } from '../rows.ts'
import type { SessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'
import type { SummarizerSelection } from '@modenicheng/dsh-session-tree/types'

/** The translate bound to this plugin's namespace. */
export type Copy = TranslateNS<'sessionTimeline'>
/** The translate bound to the sibling branch dialog's namespace (for its result copy). */
export type DialogCopy = TranslateNS<'sessionTree'>

declare module '@deepseek-ai/dsh-client-ui-context-menu/client' {
  interface ContextMenuTargetMap {
    /** One turn of a session: the seq the Chat view's own `forkAt` uses, plus
     * the rewind facts the trigger already computed from the projection. */
    sessionTurn: {
      readonly sessionId: SessionId
      readonly seq: number
      readonly turn: number
      /** The turn's `user/message` seq; absent when the turn has no prompt. */
      readonly userMessageSeq?: number
      /** Why the turn cannot be rewound, or `false` when it can. */
      readonly block: RewindBlock
    }
  }
}

/** What the contribution needs from its surroundings; bound once in `apply`. */
export interface TurnMenuDeps {
  readonly treeApi: SessionTreeApi
  readonly openSession: (sessionId: SessionId) => void
  /** The fork row's pinned summarizer, read once from `sessionTree.defaults`. */
  readonly summarizer: Promise<SummarizerSelection>
}

/** Register the rewind actions for the `sessionTurn` family. */
export function contributeTurnMenu(ctx: Context, deps: TurnMenuDeps, t: Copy): () => void {
  return ctx.contextMenus.register({
    id: '@modenicheng/dsh-client-ui-session-timeline/turn',
    target: 'sessionTurn',
    order: 10,
    resolve: (target) => {
      const canRewind = target.block === false && target.userMessageSeq !== undefined
      const reason =
        target.block === 'running'
          ? t('turn.rewindDisabled.running')
          : target.block === 'branched'
            ? t('turn.rewindDisabled.branched')
            : t('turn.rewindDisabled.noPrompt')

      const fork = async (tail: 'summarize' | 'discard'): Promise<void> => {
        if (target.userMessageSeq === undefined) return
        const summarizer = tail === 'summarize' ? await deps.summarizer : undefined
        const result = await deps.treeApi.fork({
          sessionId: target.sessionId,
          boundary: { kind: 'redo-turn', seq: target.userMessageSeq },
          tail,
          ...(summarizer === undefined ? {} : { summarizer }),
        })
        // The wire result carries a plain string; the session id brand is
        // re-applied here because `openSession` insists on it.
        deps.openSession(result.childSessionId as SessionId)
      }

      const actions: MenuAction[] = [
        {
          id: 'rewind-summarize',
          label: t('turn.rewindSummarize'),
          disabled: !canRewind,
          failureLabel: t('toast.labelFailed'),
          run: () => fork('summarize'),
        },
        {
          id: 'rewind-discard',
          label: t('turn.rewindDiscard'),
          disabled: !canRewind,
          failureLabel: t('toast.labelFailed'),
          run: () => fork('discard'),
        },
      ]
      if (!canRewind) {
        actions.unshift({ id: 'rewind-unavailable', label: reason, disabled: true })
      }
      return actions
    },
  })
}
