/**
 * The browser half of the session-tree Client plugin.
 *
 * The module table calls this file's factory once (`require` bound to the
 * host table), and the Loader materializes it into a Cordis plugin whose
 * `apply` registers everything the plugin owns, each piece inside
 * `ctx.effect` so unloading withdraws it exactly:
 *
 * 1. the `sessionTree` Remote contribution (ADR 0006), mounted with
 *    `ctx.remote.$mount` — after this resolves, `ctx.remote.sessionTree.*`
 *    is live and typed through the merge in `src/remote.ts`;
 * 2. the dictionaries under this plugin's namespace;
 * 3. the tab type in `ctx.sidebarRightTabs` (page kind `session-tree`, one
 *    guide entry box);
 * 4. the body keyed under the definition `id` in the
 *    `sidebar.right.pane.tab` seat, wrapped in `ctx.slots.inject` so the
 *    registration waits for the seat's declaration like every other tab
 *    plugin does.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

import { SESSION_TREE_REMOTE_INFO, sessionTreeApi } from '../remote.ts'
import { dictionaries, NS } from './locales.ts'
import { SessionTreePanel, type SessionTreeInjected } from './panel.tsx'

/** This implementation's identity in the tab system, and the body's key. */
export const TAB_ID = '@modenicheng/dsh-client-ui-session-tree'

/** Page kind the tab opens by; `ctx.sidebarRight.openTab(TAB_KIND)`. */
export const TAB_KIND = 'session-tree'

/** Services required on the browser. */
export const inject = [
  'remote',
  'sidebarRightTabs',
  'sidebarRight',
  'slots',
  'locale',
  'uiWorkspace',
]

/** The tab type's registry definition; thunked copy re-reads on every use. */
export function sessionTreeTabDefinition(t: TranslateNS<typeof NS>): SidebarRightTabDefinition {
  return {
    id: TAB_ID,
    kind: TAB_KIND,
    title: () => t('panel.title'),
    guide: [
      {
        id: 'session-tree',
        order: 90,
        title: () => t('panel.title'),
        description: () => t('panel.empty'),
      },
    ],
  }
}

/** Mount the contribution, then register the tab type and its body. */
export async function apply(ctx: Context): Promise<void> {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'client-ui-session-tree: dictionaries')

  const disposeRemote = await ctx.remote.$mount(SESSION_TREE_REMOTE_INFO)
  ctx.effect(
    () => () => {
      void disposeRemote()
    },
    'client-ui-session-tree: sessionTree remote contribution',
  )

  const injected = (): SessionTreeInjected => ({
    api: sessionTreeApi(ctx.remote),
    openSession: (target) => ctx.uiWorkspace.openSession(target),
  })

  ctx.effect(
    () => ctx.sidebarRightTabs.register(sessionTreeTabDefinition(t)),
    'client-ui-session-tree: tab type',
  )
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS, inject: injected },
          SessionTreePanel,
        ),
      ),
    'client-ui-session-tree: panel body',
  )
}
