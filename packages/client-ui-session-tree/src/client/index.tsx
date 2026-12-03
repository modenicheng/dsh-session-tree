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
import type { SessionId } from '@deepseek-ai/dsh-session'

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

/** Mount the contribution, then register the tab type and its body; the
 * returned disposer tears the injected scope and the namespace down. */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'client-ui-session-tree: dictionaries')

  ctx.effect(
    () => ctx.sidebarRightTabs.register(sessionTreeTabDefinition(t)),
    'client-ui-session-tree: tab type',
  )

  // The pattern every shipped client that owns a Remote namespace follows
  // (dsh-client-ui-action-cards): mount, then open a child scope that injects
  // the namespace by its service key `remote.<name>` and register the slots
  // from inside it. Two reasons. The mounting plugin cannot list its own
  // namespace in `inject` (it would wait on itself). And a slot body runs in a
  // derived context where reading `ctx.remote.sessionTree` throws
  // `cannot get property "remote.sessionTree" without inject`, so the facade is
  // bound inside the injected scope and handed down to the body.
  const disposeRemote = await ctx.remote.$mount(SESSION_TREE_REMOTE_INFO)
  const ui = ctx.inject(['remote.sessionTree'], (inner: Context) => {
    const api = sessionTreeApi(inner.remote)
    const openSession = (sessionId: SessionId): void => inner.uiWorkspace.openSession(sessionId)
    const injected = (): SessionTreeInjected => ({ api, openSession })
    inner.effect(
      () =>
        inner.slots.inject('sidebar.right.pane.tab', () =>
          inner.slots.register(
            { name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS, inject: injected },
            SessionTreePanel,
          ),
        ),
      'client-ui-session-tree: panel body',
    )
  })
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await disposeRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await disposeRemote()
  }
}
