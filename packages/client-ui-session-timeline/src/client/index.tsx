/**
 * The browser half of the session-timeline Client plugin.
 *
 * The module table calls this file's factory once (`require` bound to the
 * host table), and the Loader materializes it into a Cordis plugin whose
 * `apply` registers everything the plugin owns, each piece inside
 * `ctx.effect` so unloading withdraws it exactly:
 *
 * 1. the dictionaries under this plugin's namespace;
 * 2. the `sessionTimeline` conversation View (the tab beside 对话/轨迹),
 *    wrapped in `ctx.slots.inject` so the registration waits for the seat's
 *    declaration like every other View plugin does;
 * 3. one `conversation.chat.turnTail` entry per turn: the host's「⋯」menu
 *    button rendered under the turn's action row (where the user is looking),
 *    opening DSH's own context menu; its rewind actions are contributed to
 *    `ctx.contextMenus` under the `sessionTurn` target family.
 *
 * The `sessionTree` Remote namespace is mounted by the sibling tree panel
 * plugin (`dsh.client.inject` names it, so its module loads first); this
 * plugin only CALLS it — labels and the child-cut map for the rewind
 * buttons. When the sibling is absent the facade degrades and the timeline
 * renders read-only.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: ctx.remote on the browser root context.
import type {} from '@deepseek-ai/dsh-api-gateway/client'
// Type-only: ctx.locale on the browser root context.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: ctx.slots on the browser root context.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: ctx.uiWorkspace on the browser root context.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

import { sessionTreeApiOf } from '../api.ts'
import { dictionaries, NS } from './locales.ts'
import { SessionTimelineView } from './timeline-view.tsx'
import { TurnRewindAction } from './turn-action.tsx'
import { contributeTurnMenu } from './menu.ts'

/** The conversation View's registry id. */
export const VIEW_ID = 'session-timeline'

/** Render order beside the built-in Views (对话/轨迹 precede). */
export const VIEW_ORDER = 45

/** The per-turn rewind action's registry id and order in the turn-tail list. */
export const TURN_ACTION_ID = 'session-timeline-rewind'
export const TURN_ACTION_ORDER = 15

/** Services required on the browser. The `sessionTree` remote namespace is
 * mounted by the sibling tree plugin (listed first in `dsh.client.inject`, so
 * its apply has run); it is injected in a child scope below, not declared here,
 * because a namespace another plugin mounted is not visible to this plugin's
 * root-level `inject` and the View tab never appeared. */
export const inject = ['remote', 'slots', 'locale', 'uiWorkspace']

/** Register both seats inside a scope that can read the sibling's namespace;
 * the returned disposer tears that scope down. */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const t = ctx.locale.bind(NS)
  ctx.effect(
    () => ctx.locale.register(NS, dictionaries),
    'client-ui-session-timeline: dictionaries',
  )

  // The dialog's own translate: bound to the sibling's namespace, whose
  // dictionaries the tree panel plugin registered when its module loaded.
  const dialogT = ctx.locale.bind('sessionTree') as TranslateNS<'sessionTree'>

  // The sibling mounted `remote.sessionTree` before this apply ran (module
  // order). Read it inside `ctx.inject([...])` — the service key of a Remote
  // namespace is `remote.<name>` — and bind the facade there: a slot body runs
  // in a derived context that cannot read a nested remote namespace itself.
  // `contextMenus` is the host's menu registry the per-turn「⋯」contributes to.
  const ui = ctx.inject(['remote.sessionTree', 'contextMenus'], (inner: Context) => {
    const treeApi = sessionTreeApiOf(inner.remote)
    const openSession = (sessionId: SessionId): void => inner.uiWorkspace.openSession(sessionId)
    const injected = () => ({
      treeApi,
      dialogT,
      openSession,
    })
    // Without the sibling's namespace there is nothing to rewind with; the
    // View alone (registered above its own effect in the no-API path) would
    // be read-only, so this plugin contributes nothing further.
    if (treeApi === undefined) return
    inner.effect(
      () =>
        inner.slots.inject('conversation.view', () =>
          inner.slots.register(
            {
              name: 'conversation.view',
              id: VIEW_ID,
              order: VIEW_ORDER,
              locale: NS,
              label: () => t('view.title'),
              inject: injected,
            },
            SessionTimelineView,
          ),
        ),
      'client-ui-session-timeline: timeline view',
    )
    inner.effect(
      () =>
        inner.slots.inject('conversation.chat.turnTail', () =>
          inner.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: TURN_ACTION_ID,
              order: TURN_ACTION_ORDER,
              locale: NS,
              inject: injected,
            },
            TurnRewindAction,
          ),
        ),
      'client-ui-session-timeline: turn rewind action',
    )
    // The「⋯」menu's actions. The summarizer the fork row pins is read once
    // from `defaults()`; the menu items are decisions, not a model picker.
    const api = treeApi
    inner.effect(
      () =>
        contributeTurnMenu(
          inner,
          {
            treeApi: api,
            openSession,
            summarizer: api.defaults({ sessionId: '' }).then((d) => d.summarizer),
          },
          t,
        ),
      'client-ui-session-timeline: turn menu',
    )
  })
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    throw error
  }
  return async () => {
    await ui.dispose()
  }
}
