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
 * 3. one `conversation.session.header.actions` entry: the「回退上一轮」
 *    button whose dialog portals to `document.body`.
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
import { HeaderRewindAction } from './header-action.tsx'

/** The conversation View's registry id. */
export const VIEW_ID = 'session-timeline'

/** Render order beside the built-in Views (对话/轨迹 precede). */
export const VIEW_ORDER = 45

/** The header action's registry id and order in the actions band. */
export const HEADER_ACTION_ID = 'session-timeline-rewind'
export const HEADER_ACTION_ORDER = 15

/** Services required on the browser. */
export const inject = ['remote', 'slots', 'locale', 'uiWorkspace']

/** Mount the dictionaries and register both seats. */
export async function apply(ctx: Context): Promise<void> {
  const t = ctx.locale.bind(NS)
  ctx.effect(
    () => ctx.locale.register(NS, dictionaries),
    'client-ui-session-timeline: dictionaries',
  )

  // The dialog's own translate: bound to the sibling's namespace, whose
  // dictionaries the tree panel plugin registered when its module loaded.
  const dialogT = ctx.locale.bind('sessionTree') as TranslateNS<'sessionTree'>

  const injected = () => ({
    treeApi: sessionTreeApiOf(ctx.remote),
    dialogT,
    openSession: (target: SessionId) => ctx.uiWorkspace.openSession(target),
  })

  ctx.effect(
    () =>
      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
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
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.session.header.actions', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.actions',
            id: HEADER_ACTION_ID,
            order: HEADER_ACTION_ORDER,
            locale: NS,
            inject: injected,
          },
          HeaderRewindAction,
        ),
      ),
    'client-ui-session-timeline: header rewind action',
  )
}
